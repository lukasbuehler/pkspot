/// <reference types="@capacitor-firebase/app-check" />
/// <reference types="@capacitor-firebase/authentication" />
/// <reference types="@capacitor-firebase/messaging" />

import type { CapacitorConfig } from "@capacitor/cli";
import { KeyboardResize } from "@capacitor/keyboard";

const config: CapacitorConfig = {
  appId: "com.pkspot.app",
  appName: "PK Spot",
  webDir: "dist/pkspot/browser",
  ios: {
    loggingBehavior: "debug", // Logs JS console to Xcode console
    // Long-pressing a Spot card must not open a WebKit link preview whose
    // "Open" action loads the link inside the app's web view.
    allowsLinkPreview: false,
  },
  experimental: {
    ios: {
      spm: {
        packageOptions: {
          "@capacitor-firebase/app-check": {
            symlink: true,
          },
        },
      },
    },
  },
  server: {
    hostname: "pkspot.app",
    androidScheme: "https",
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 3000,
      launchAutoHide: false,
      launchFadeOutDuration: 150,
      backgroundColor: "#1f1f23",
      androidSplashResourceName: "splash",
      androidScaleType: "CENTER_CROP",
      showSpinner: false,
    },
    FirebaseAuthentication: {
      skipNativeAuth: false,
      providers: ["google.com", "apple.com"],
    },
    FirebaseMessaging: {
      presentationOptions: ["alert", "badge", "sound"],
    },
    Keyboard: {
      resize: KeyboardResize.None,
      resizeOnFullScreen: false,
    },
    SystemBars: {
      insetsHandling: "disable",
      // Until the page sets the style of its theme, follow the device like the
      // splash screen does.
      style: "DEFAULT",
      hidden: false,
    },
  },
};

export default config;
