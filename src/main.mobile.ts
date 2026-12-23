/// <reference types="@angular/localize" />

import { lockNativePageZoom } from "./app/startup/lock-native-page-zoom";
import { bootstrap } from "./main.bootstrap";

// Native Capacitor builds never show the web first-visit early-welcome entry
// (`shouldShowEarlyWelcome` is always false on native). Importing `bootstrap`
// statically removes an async module-discovery hop and lets Angular emit
// `<link rel="modulepreload">` hints for every startup chunk.
lockNativePageZoom();
void bootstrap().catch(console.error);
