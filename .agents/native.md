# Native apps guide (iOS, Android, Capacitor)

Read this when working in `ios/`, `android/`, on Capacitor plugins, or on
routes that the apps open.

## Deep links

- A new first-level route that should open in the Android app needs a matching
  App Link path rule in `android/app/src/main/AndroidManifest.xml`. App Links
  are path-scoped on purpose, so browser-first URLs such as `/qr/*` stay in the
  browser.

## iOS Capacitor plugins

- App-local plugins are not visible to JavaScript just because the Swift file
  is in the target. Register them in `ios/App/App/AppViewController.swift` with
  `bridge?.registerPluginInstance(...)`.
- Do not register plugins in `ios/App/App/capacitor.config.json`; Capacitor
  sync regenerates it.
- If a plugin method seems to do nothing, look for
  `To Native -> PluginName methodName` in the iOS console. If it is missing,
  suspect registration first.
- Add new Swift files to every Xcode project file that still exists
  (`ios/App/App.xcodeproj`, and `ios/App/PK Spot.xcodeproj` if present).
- A Swift Package imported by app-target files must be added to the app
  target's package dependencies and Frameworks phase. A dependency in
  `CapApp-SPM/Package.swift` alone is not importable there.
- `ios/App/CapApp-SPM/Package.swift` belongs to the Capacitor CLI and is
  rewritten by `cap sync`. Avoid durable manual edits.

## Launch screen

- iOS refuses launch pictures over 25 MB in memory (width x height x 4 bytes)
  and shows black instead. Keep the `Splash.imageset` files at 2400 x 2400 px
  or smaller. The reason stands in the device log of `splashboardd`.
- The pictures come in a light and a dark version on both platforms. They follow
  the device, because the app's Appearance setting is not known yet.

## Store-only flows and platform values

- Some flows work only in builds installed from a store: the App Store app
  transaction, parental approval through the stores, and Play Integrity's
  `PLAY_RECOGNIZED`. Xcode and sideloaded builds cannot test them. Plan a
  TestFlight device and the Play internal testing track before the feature
  freeze.
- Take enum values, field names and payload formats from the SDK headers or
  the official docs, and cite the source in a comment. Capture test fixtures
  from a real device; hand-built fixtures share the code's assumptions.
- Every rejection path in a platform check logs a reason code that contains no
  personal data, from the first commit.

## Google Places on iOS

- Maps JS photo URLs can return WebP that iOS WebKit cannot decode. Native
  workarounds use the Google Places SDK, return displayable image data and show
  the required Google and photo attribution.
- App Check from the Capacitor plugin does not cover the native Places SDK. If
  Places returns HTTP 403 with a valid key, wire
  `GMSPlacesClient.setAppCheckTokenProvider(...)` and configure debug App Check
  on simulators.
- Native Places calls use the separate `PLACES_API_KEY` in
  `ios/App/App/GoogleService-Info.plist`, restricted to the bundle ID. The
  website-restricted web `API_KEY` does not authorize native SDK calls.

## Mobile data compatibility

Some Capacitor Firestore versions mishandle `GeoPoint`. See the coordinate rule
in [backend.md](backend.md#coordinates).
