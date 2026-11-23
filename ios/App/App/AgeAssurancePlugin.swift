import Capacitor
import Foundation
import UIKit
import CryptoKit
import DeviceCheck
import StoreKit

#if canImport(DeclaredAgeRange)
import DeclaredAgeRange
#endif

@objc(AgeAssurancePlugin)
public class AgeAssurancePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "AgeAssurancePlugin"
    public let jsName = "AgeAssurance"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "openVerificationBrowser", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getAgeSignal", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getAppleAttestKey", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getBoundAppleAgeSignal", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getRegionSignals", returnType: CAPPluginReturnPromise)
    ]

    @objc func openVerificationBrowser(_ call: CAPPluginCall) {
        guard let raw = call.getString("url"), let url = URL(string: raw),
              url.scheme == "https", url.user == nil, url.password == nil,
              ["controller.myoneid.co.uk", "controller.sandbox.myoneid.co.uk"].contains(url.host ?? "") else {
            call.reject("Invalid verification URL", "invalid-argument")
            return
        }
        DispatchQueue.main.async {
            // OneID requires the default browser, not SFSafariViewController.
            UIApplication.shared.open(url, options: [:]) { opened in
                if opened { call.resolve() }
                else { call.reject("Could not open verification browser", "unavailable") }
            }
        }
    }

    private var boundRequestRunning = false

    @objc func getAgeSignal(_ call: CAPPluginCall) {
        Task { @MainActor in call.resolve(await readAgeSignal()) }
    }

    private func keyStorageName(_ uid: String) -> String {
        let digest = SHA256.hash(data: Data(uid.utf8)).map { String(format: "%02x", $0) }.joined()
        return "pkspot.appleAge.key.\(digest)"
    }

    @objc func getAppleAttestKey(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard let uid = call.getString("uid"), !uid.isEmpty,
                  DCAppAttestService.shared.isSupported else {
                call.reject("App Attest is unavailable", "APPLE_ATTEST_UNAVAILABLE")
                return
            }
            do {
                let storage = keyStorageName(uid)
                let key = UserDefaults.standard.string(forKey: storage) ?? ""
                if !key.isEmpty { call.resolve(["keyId": key]); return }
                let generated = try await DCAppAttestService.shared.generateKey()
                UserDefaults.standard.set(generated, forKey: storage)
                call.resolve(["keyId": generated])
            } catch { call.reject("Could not prepare Apple verification", "APPLE_ATTEST_KEY_FAILED") }
        }
    }

    @objc func getBoundAppleAgeSignal(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard !boundRequestRunning, let uid = call.getString("uid"),
                  let challengeId = call.getString("challengeId"),
                  let nonce = call.getString("challengeNonce"),
                  let key = UserDefaults.standard.string(forKey: keyStorageName(uid)),
                  DCAppAttestService.shared.isSupported else {
                call.reject("Apple verification is unavailable or already running", "APPLE_ATTEST_UNAVAILABLE")
                return
            }
            boundRequestRunning = true
            defer { boundRequestRunning = false }
            let registered = call.getBool("keyRegistered") ?? false
            do {
                // Never sign age values provided by JavaScript: obtain them here.
                let signal = await readAgeSignal()
                let body: [String: Any] = ["purpose": "pkspot.apple-age.v1", "uid": uid,
                    "challengeId": challengeId, "nonce": nonce, "signal": signal]
                let payload = try JSONSerialization.data(withJSONObject: body, options: [.sortedKeys])
                let digest = Data(SHA256.hash(data: payload))
                let proof: Data
                if registered {
                    proof = try await DCAppAttestService.shared.generateAssertion(key, clientDataHash: digest)
                } else {
                    proof = try await DCAppAttestService.shared.attestKey(key, clientDataHash: digest)
                }
                call.resolve(["signal": signal, "keyId": key,
                    "payload": String(decoding: payload, as: UTF8.self), "proof": proof.base64EncodedString()])
            } catch {
                // An attestation can only be requested once per key. A failed first
                // registration retries with a fresh key; existing asserted keys persist.
                if !registered { UserDefaults.standard.removeObject(forKey: keyStorageName(uid)) }
                call.reject("Apple verification could not be signed", "APPLE_ATTEST_PROOF_FAILED")
            }
        }
    }

    /// Region evidence for age eligibility, read without prompting: the App
    /// Store storefront country, Apple's age-law flags and a signed IP-region
    /// token. Every field is optional; a missing one means the source could
    /// not answer. The storefront is used for the decision only and never
    /// stored, as Apple requires.
    @objc func getRegionSignals(_ call: CAPPluginCall) {
        let tokenUrl = Self.allowedGeoTokenUrl(call.getString("geoTokenUrl"))
        Task { @MainActor in
            async let storefront = Self.storefrontCountry()
            async let token = Self.fetchGeoToken(tokenUrl)
            async let features = Self.ageFeatureFlags()
            var result: [String: Any] = ["platform": "ios"]
            if let country = await storefront { result["storeCountry"] = country }
            if let ipToken = await token { result["ipToken"] = ipToken }
            result.merge(await features) { _, new in new }
            call.resolve(result)
        }
    }

    /// Only the production and staging front Workers may be asked.
    static func allowedGeoTokenUrl(_ raw: String?) -> URL? {
        guard let raw, let components = URLComponents(string: raw),
              components.scheme == "https", components.user == nil,
              components.password == nil, components.port == nil,
              components.path == "/api/geo-token", components.query == nil,
              components.fragment == nil,
              ["pkspot.app", "test.pkspot.app"].contains(components.host ?? "") else {
            return nil
        }
        return components.url
    }

    private static func storefrontCountry() async -> String? {
        await Storefront.current?.countryCode
    }

    /// The web view cannot fetch this itself: Capacitor serves the app's own
    /// hostname from local files, so the request is made natively.
    private static func fetchGeoToken(_ url: URL?) async -> String? {
        guard let url else { return nil }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 5)
        request.httpMethod = "GET"
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200, data.count <= 4096,
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let token = json["token"] as? String, !token.isEmpty else {
            return nil
        }
        return token
    }

    private static func ageFeatureFlags() async -> [String: Any] {
        #if canImport(DeclaredAgeRange)
        if #available(iOS 26.0, *) {
            return (try? await Self.resolveAgeFeatureSignal(AgeRangeService.shared)) ?? [:]
        }
        #endif
        return [:]
    }

    @MainActor
    private func readAgeSignal() async -> [String: Any] {
        #if canImport(DeclaredAgeRange)
        if #available(iOS 26.0, *) { return await readDeclaredAgeRange() }
        #endif
        return ["platform": "ios", "source": "ios_declared_age_range", "available": false, "response": "unavailable"]
    }

    #if canImport(DeclaredAgeRange)
    @MainActor
    @available(iOS 26.0, *)
    private func readDeclaredAgeRange() async -> [String: Any] {
        let base: [String: Any] = ["platform": "ios", "source": "ios_declared_age_range"]
        do {
            let service = AgeRangeService.shared
            let features = try await Self.resolveAgeFeatureSignal(service)
            guard let viewController = bridge?.viewController else {
                return base.merging(["available": false, "response": "unavailable"]) { _, new in new }
            }
            let response = try await service.requestAgeRange(ageGates: 13, 16, 18, in: viewController)
            var result = base.merging(features) { _, new in new }
            switch response {
            case .sharing(let range):
                result["available"] = true
                result["response"] = "shared"
                if let lower = range.lowerBound { result["ageLower"] = lower }
                if let upper = range.upperBound { result["ageUpper"] = upper }
                if let declaration = range.ageRangeDeclaration { result["ageRangeDeclaration"] = String(describing: declaration) }
            case .declinedSharing:
                result["available"] = true
                result["response"] = "declined"
            @unknown default:
                result["available"] = false
                result["response"] = "unavailable"
            }
            return result
        } catch {
            return base.merging(["available": false, "response": "unavailable"]) { _, new in new }
        }
    }

    @available(iOS 26.0, *)
    private static func resolveAgeFeatureSignal(_ service: AgeRangeService) async throws -> [String: Any] {
        var signal: [String: Any] = [:]

        if #available(iOS 26.2, *) {
            signal["isEligibleForAgeFeatures"] = try await service.isEligibleForAgeFeatures
        }

        if #available(iOS 26.4, *) {
            signal["requiredRegulatoryFeatures"] = try await service.requiredRegulatoryFeatures.map { String(describing: $0) }
        }

        return signal
    }
    #endif
}
