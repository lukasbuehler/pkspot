import { InjectionToken } from "@angular/core";
import type { WelcomeChoice, WelcomeEvent } from "./welcome-events";

/** What the hydrated app offers the early view once it is ready. */
export interface WelcomeApplication {
  accept(choice: WelcomeChoice): void;
  track(event: WelcomeEvent): void;
}

/** The early view owns the dialog while the hydrated app owns consent/analytics. */
export interface EarlyWelcomeContext {
  ready(application: WelcomeApplication): void;
}
export const EARLY_WELCOME_CONTEXT = new InjectionToken<EarlyWelcomeContext>("Early welcome context");
