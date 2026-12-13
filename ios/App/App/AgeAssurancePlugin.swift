import Capacitor
import Foundation
import UIKit
import CryptoKit
import DeviceCheck
import StoreKit

#if canImport(DeclaredAgeRange)
import DeclaredAgeRange
#endif

#if canImport(PermissionKit)
import PermissionKit
#endif

/// Where the answer to Apple's significant-change question is kept. Only the
/// current update's id and its status ("pending", "approved", "declined"),
/// so the age signal can report it.
private enum SignificantChangeStore {
    static let updateId = "pkspot.significantChange.updateId"
    static let status = "pkspot.significantChange.status"
    static let acknowledged = "pkspot.significantChange.acknowledged"
    static let parentalConsentFeature = "significantAppChangeRequiresParentalConsent"
}

@objc(AgeAssurancePlugin)
public class AgeAssurancePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "AgeAssurancePlugin"
    public let jsName = "AgeAssurance"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "openVerificationBrowser", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getAgeSignal", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getAppleAttestKey", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getBoundAppleAgeSignal", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getRegionSignals", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestSignificantChangeApproval", returnType: CAPPluginReturnPromise)
    ]

    override public func load() {
        #if canImport(PermissionKit)
        if #available(iOS 26.2, *) { listenForSignificantChangeResponses() }
        #endif
    }

    /// Asks for what Apple requires for a significant app update (Texas Bus. &
    /// Com. Code s. 121.053): a parent's approval for a supervised child, or a
    /// one-time notice for an adult. Asks once per `updateId`, unless
    /// `askAgain` is true (a tap on "Ask a parent again" after a declined or
    /// unanswered request): then the stored answer is dropped first. Resolves
    /// `status`: "not_required", "acknowledged", "pending", "approved",
    /// "declined" or "unavailable".
    @objc func requestSignificantChangeApproval(_ call: CAPPluginCall) {
        guard let updateId = call.getString("updateId"), !updateId.isEmpty,
              let description = call.getString("description"), !description.isEmpty else {
            call.reject("An update id and description are required", "invalid-argument")
            return
        }
        Task { @MainActor in
            let defaults = UserDefaults.standard
            if defaults.string(forKey: SignificantChangeStore.updateId) != updateId {
                defaults.set(updateId, forKey: SignificantChangeStore.updateId)
                defaults.removeObject(forKey: SignificantChangeStore.status)
                defaults.removeObject(forKey: SignificantChangeStore.acknowledged)
            }
            if call.getBool("askAgain") ?? false,
               defaults.string(forKey: SignificantChangeStore.status) != "approved" {
                defaults.removeObject(forKey: SignificantChangeStore.status)
            }
            call.resolve(["status": await significantChangeStatus(description: description)])
        }
    }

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
                var result: [String: Any] = ["signal": signal, "keyId": key,
                    "payload": String(decoding: payload, as: UTF8.self), "proof": proof.base64EncodedString()]
                if let appTransaction = await appTransactionForMinor(signal) {
                    result["appTransaction"] = appTransaction
                }
                call.resolve(result)
            } catch {
                // An attestation can only be requested once per key. A failed first
                // registration retries with a fresh key; existing asserted keys persist.
                if !registered { UserDefaults.standard.removeObject(forKey: keyStorageName(uid)) }
                call.reject("Apple verification could not be signed", "APPLE_ATTEST_PROOF_FAILED")
            }
        }
    }

    /// StoreKit's signed app transaction, only when Apple reports an age range
    /// under 18 in a region where an age law applies (Apple lists a required
    /// regulatory feature). Only there can a parent withdraw approval for the
    /// app. Apple then names this transaction to the server (App Store Server
    /// Notification `RESCIND_CONSENT`), so the server needs it to find the
    /// account. For everyone else nothing is sent. It is signed by Apple and
    /// verified on the server. `shared` reads the cached transaction and does
    /// not ask the user to sign in; any failure only means the link is
    /// missing, never that the age check fails.
    private func appTransactionForMinor(_ signal: [String: Any]) async -> String? {
        guard signal["response"] as? String == "shared" else { return nil }
        let bounds = [signal["ageLower"], signal["ageUpper"]].compactMap { ($0 as? NSNumber)?.intValue }
        guard bounds.contains(where: { $0 < 18 }) else { return nil }
        guard let features = signal["requiredRegulatoryFeatures"] as? [String], !features.isEmpty else { return nil }
        do {
            return try await AppTransaction.shared.jwsRepresentation
        } catch {
            return nil
        }
    }

    /// Region evidence for age eligibility, read without prompting: the App
    /// Store storefront country, Apple's age-law flags and a signed IP-region
    /// token. Every field is optional; a missing one means the source could
    /// not answer. The storefront is read at each app open and used only for
    /// that decision (it tells residents of a restricted country from
    /// travellers); it is never stored, as Apple requires.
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
                if Self.legacyParentalConsentRequired(range) {
                    var features = result["requiredRegulatoryFeatures"] as? [String] ?? []
                    features.append(SignificantChangeStore.parentalConsentFeature)
                    result["requiredRegulatoryFeatures"] = features
                }
            case .declinedSharing:
                result["available"] = true
                result["response"] = "declined"
            @unknown default:
                result["available"] = false
                result["response"] = "unavailable"
            }
            // Reported the same way as Play's significantChangeStatus: until a
            // parent approved the current update, it counts as pending.
            if let features = result["requiredRegulatoryFeatures"] as? [String],
               features.contains(SignificantChangeStore.parentalConsentFeature) {
                result["significantChangeStatus"] =
                    UserDefaults.standard.string(forKey: SignificantChangeStore.status) ?? "pending"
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

    /// iOS 26.2 and 26.3 report the parental consent need on the shared range;
    /// later versions list it in `requiredRegulatoryFeatures` instead.
    @available(iOS 26.0, *)
    private static func legacyParentalConsentRequired(_ range: AgeRangeService.AgeRange) -> Bool {
        if #available(iOS 26.4, *) { return false }
        if #available(iOS 26.2, *) {
            return range.activeParentalControls.contains(.significantAppChangeApprovalRequired)
        }
        return false
    }
    #endif

    private enum SignificantChangeRequirement { case none, adultNotice, parentalConsent }

    @MainActor
    private func significantChangeStatus(description: String) async -> String {
        #if canImport(PermissionKit) && canImport(DeclaredAgeRange)
        guard #available(iOS 26.2, *) else { return "not_required" }
        let defaults = UserDefaults.standard
        switch await Self.significantChangeRequirement() {
        case .none:
            return "not_required"
        case .adultNotice:
            guard #available(iOS 26.4, *) else { return "not_required" }
            if defaults.bool(forKey: SignificantChangeStore.acknowledged) { return "acknowledged" }
            guard let scene = bridge?.viewController?.view.window?.windowScene else { return "unavailable" }
            do {
                try await AgeRangeService.shared.showSignificantUpdateAcknowledgment(
                    in: scene, updateDescription: description)
                defaults.set(true, forKey: SignificantChangeStore.acknowledged)
                return "acknowledged"
            } catch {
                return "unavailable"
            }
        case .parentalConsent:
            // Asked once per update: the parent's answer arrives later through
            // `responses(for:)`, possibly on another launch.
            if let status = defaults.string(forKey: SignificantChangeStore.status) { return status }
            guard let viewController = bridge?.viewController else { return "unavailable" }
            do {
                let question = PermissionQuestion(
                    significantAppUpdateTopic: SignificantAppUpdateTopic(description: description))
                try await AskCenter.shared.ask(question, in: viewController)
                defaults.set("pending", forKey: SignificantChangeStore.status)
                return "pending"
            } catch {
                return "unavailable"
            }
        }
        #else
        return "not_required"
        #endif
    }

    #if canImport(PermissionKit) && canImport(DeclaredAgeRange)
    @available(iOS 26.2, *)
    private static func significantChangeRequirement() async -> SignificantChangeRequirement {
        let service = AgeRangeService.shared
        if #available(iOS 26.4, *) {
            guard let features = try? await service.requiredRegulatoryFeatures else { return .none }
            if features.contains(.significantAppChangeRequiresParentalConsent) { return .parentalConsent }
            if features.contains(.significantAppChangeRequiresAdultNotification) { return .adultNotice }
            return .none
        }
        // 26.2 and 26.3 only say whether age features apply. Apple rejects the
        // question for an account that needs no consent, which reads as
        // "unavailable" and is asked again on a later launch.
        return (try? await service.isEligibleForAgeFeatures) == true ? .parentalConsent : .none
    }

    /// Stores each parent's answer for the current update. The next age signal
    /// (sent at the next launch) carries it to the server; re-sending at once
    /// would show Apple's age sheet unprompted.
    @available(iOS 26.2, *)
    private func listenForSignificantChangeResponses() {
        Task {
            for await response in AskCenter.shared.responses(for: SignificantAppUpdateTopic.self) {
                let status = response.choice.answer == .approval ? "approved" : "declined"
                UserDefaults.standard.set(status, forKey: SignificantChangeStore.status)
            }
        }
    }
    #endif
}
