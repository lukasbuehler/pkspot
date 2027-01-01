import { ageVerificationProviders } from "./age-verification";
export const environment = {
  name: "CI",
  production: false,
  baseUrl: "https://pkspot.app",
  mapId: "e2926e5bfb22860c",
  // Town borders and town lookups. Off: CI must not call the live address.
  geo: { url: "" },
  features: {
    finances: false,
    ageVerification: { ...ageVerificationProviders },
    shareCards: false,
    // Training is live in the shipped environments. Keep it enabled in CI so
    // route builds and visual coverage exercise the same route table.
    plannedSessions: false,
    // Event publishing by members (non-admins); off for 1.3.0. Functions
    // check MEMBER_EVENT_PUBLISHING_ENABLED, this only hides the entry points.
    memberEventPublishing: false,
    training: true,
    googlePlacePhotoInGallery: true,
    checkIns: false,
    supportShop: false,
    continuousEventCalendar: true,
    mapPerformanceProfiling: false,
    streetView: {
      preview: false,
      detail: true,
      previewMinZoom: 13,
    },
  },
  appCheck: {
    enabled: false,
    recaptchaEnterpriseSiteKey: "",
    debugToken: false,
  },
  webPush: {
    vapidKey:
      "BLaMDzAC7VOiAKMfNmcEPXvAl7FOaANMFQhEHp9hPFQSvPw7yVTJvzDIY3hXfbVjodP-WMeqAgE4FD_u3etY1FQ",
  },
  keys: {
    firebaseConfig: {
      projectId: "parkour-base-project",
      appId: "1:294969617102:web:f9a2fcf843e8b288313e9f",
      databaseURL: "https://parkour-base-project.firebaseio.com",
      storageBucket: "parkour-base-project.appspot.com",
      locationId: "us-central1",
      authDomain: "parkour-base-project.firebaseapp.com",
      messagingSenderId: "294969617102",
      measurementId: "G-K7E4HFP8NM",
      apiKey: "set by CI/CD runner in prepare-ci-environment.mjs",
    },
    typesense: {
      host: "search.pkspot.app",
      apiKey: "7yxCDDLoGisH1vDtl2ZBfIglrr3OXsVk",
    },
    posthog: {
      apiKey: "",
      host: "",
    },
  },
};
