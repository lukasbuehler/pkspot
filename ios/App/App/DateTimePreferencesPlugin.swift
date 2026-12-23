import Capacitor
import Foundation

@objc(DateTimePreferencesPlugin)
public class DateTimePreferencesPlugin: CAPPlugin, CAPBridgedPlugin {
    static let preferredLocaleDefaultsKey = "pkspot_preferred_ui_locale"
    static let supportedLocales: Set<String> = ["en", "de", "it", "fr", "es", "nl"]

    public let identifier = "DateTimePreferencesPlugin"
    public let jsName = "DateTimePreferences"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getPreferences", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setPreferredLocale", returnType: CAPPluginReturnPromise)
    ]

    @objc func getPreferences(_ call: CAPPluginCall) {
        let locale = Locale.current
        let timePattern = DateFormatter.dateFormat(
            fromTemplate: "j",
            options: 0,
            locale: locale
        ) ?? "HH"
        call.resolve([
            "locale": locale.identifier.replacingOccurrences(of: "_", with: "-"),
            "hourCycle": timePattern.contains("a") ? "h12" : "h23"
        ])
    }

    @objc func setPreferredLocale(_ call: CAPPluginCall) {
        let raw = (call.getString("locale") ?? "").lowercased()
        let base = raw.split(whereSeparator: { $0 == "-" || $0 == "_" }).first.map(String.init) ?? ""
        if Self.supportedLocales.contains(base) {
            UserDefaults.standard.set(base, forKey: Self.preferredLocaleDefaultsKey)
        }
        call.resolve()
    }
}
