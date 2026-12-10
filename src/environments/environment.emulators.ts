import { environment as development } from "./environment.development";

/**
 * Local development against the Firebase emulators (`npm run age-lab`). The
 * app talks to the demo project on 127.0.0.1, never to production, and the
 * dev server forwards `/api/geo-token` to the age lab's fake IP region.
 */
export const environment = {
  ...development,
  name: "Emulators",
  firebaseEmulators: true,
};
