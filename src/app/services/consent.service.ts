import {
  Injectable,
  signal,
  WritableSignal,
  PLATFORM_ID,
  inject,
} from "@angular/core";
import { BehaviorSubject, Observable } from "rxjs";
import { isPlatformBrowser, isPlatformServer } from "@angular/common";
import { CURRENT_TERMS_VERSION } from "./consent-version";
import {
  clearEmbedConsent,
  embeddingSiteOrigin,
  frameStorage,
  hasEmbedConsent,
  isEmbeddedContext,
  storeEmbedConsent,
} from "../shared/embed-consent";

@Injectable({
  providedIn: "root",
})
export class ConsentService {
  private _hasConsent: WritableSignal<boolean> = signal(false);
  private _consentGranted$ = new BehaviorSubject<boolean>(false);
  private _platformId = inject(PLATFORM_ID);
  private _isEmbedded = false;
  private _termsAccepted = false;

  readonly CURRENT_TERMS_VERSION = CURRENT_TERMS_VERSION;

  constructor() {
    // Check consent status on initialization
    this.checkConsentStatus();
  }

  /**
   * Signal indicating whether user has granted consent
   */
  get hasConsent() {
    return this._hasConsent.asReadonly();
  }

  /**
   * Observable for consent status changes
   */
  get consentGranted$(): Observable<boolean> {
    return this._consentGranted$.asObservable();
  }

  /**
   * Check current consent status from localStorage
   */
  private checkConsentStatus(): void {
    if (isPlatformBrowser(this._platformId)) {
      // Embedded pages ask before they load anything: see embed-consent.ts.
      this._isEmbedded = isEmbeddedContext(window);
      let acceptedVersion: string | null = null;
      try {
        acceptedVersion = localStorage.getItem("acceptedVersion");
      } catch {
        // Storage can be blocked in third-party frames.
      }
      const termsAccepted = acceptedVersion === this.CURRENT_TERMS_VERSION;
      this._termsAccepted = termsAccepted;
      const hasConsent = this._isEmbedded
        ? hasEmbedConsent(window, frameStorage(window), termsAccepted, Date.now())
        : termsAccepted;

      console.debug("ConsentService: Checking consent status", {
        acceptedVersion,
        CURRENT_TERMS_VERSION: this.CURRENT_TERMS_VERSION,
        hasConsent,
        isEmbedded: this._isEmbedded,
        platform: "browser",
      });

      this._hasConsent.set(hasConsent);
      this._consentGranted$.next(hasConsent);
    } else if (isPlatformServer(this._platformId)) {
      console.log(
        "ConsentService: Server-side rendering - granting consent for pre-rendering"
      );
      // During SSR, grant consent to allow proper pre-rendering for social media cards
      // This doesn't affect client-side GDPR compliance since no actual external requests
      // are made during SSR - it's just for generating the HTML content
      this._hasConsent.set(true);
      this._consentGranted$.next(true);
    } else {
      console.log(
        "ConsentService: Unknown platform - defaulting to no consent"
      );
      this._hasConsent.set(false);
      this._consentGranted$.next(false);
    }
  }

  /**
   * True in the browser on an `/embedded/` page or inside any frame. These
   * pages never use the visitor's terms acceptance from pkspot.app, except in
   * a frame on PK Spot's own site.
   */
  get isEmbedded(): boolean {
    return this._isEmbedded;
  }

  /** Whether the visitor accepted PK Spot's current terms in this browser. */
  get termsAccepted(): boolean {
    return this._termsAccepted;
  }

  /** The visitor chose "Load" in the embed dialog; remembered for this website only. */
  grantEmbedConsent(): void {
    if (isPlatformBrowser(this._platformId)) {
      storeEmbedConsent(frameStorage(window), embeddingSiteOrigin(window), Date.now());
    }
    this.grantConsent();
  }

  /** Forgets the embed choice for this website. The caller reloads the frame. */
  withdrawEmbedConsent(): void {
    if (isPlatformBrowser(this._platformId)) {
      clearEmbedConsent(frameStorage(window), embeddingSiteOrigin(window));
    }
    this.revokeConsent();
  }

  /**
   * Grant consent (called when user accepts terms)
   */
  grantConsent(): void {
    this._hasConsent.set(true);
    this._consentGranted$.next(true);
  }

  /**
   * Revoke consent
   */
  revokeConsent(): void {
    this._hasConsent.set(false);
    this._consentGranted$.next(false);
  }

  /**
   * Wait for consent to be granted
   * @returns Promise that resolves when consent is granted
   */
  waitForConsent(): Promise<void> {
    return new Promise((resolve) => {
      if (this._hasConsent()) {
        resolve();
        return;
      }

      const subscription = this.consentGranted$.subscribe((hasConsent) => {
        if (hasConsent) {
          subscription.unsubscribe();
          resolve();
        }
      });
    });
  }

  /**
   * Execute a function only if consent has been granted
   * @param fn Function to execute
   * @returns Promise that resolves with the function result or rejects if no consent
   */
  executeWithConsent<T>(fn: () => T | Promise<T>): Promise<T> {
    if (this._hasConsent()) {
      return Promise.resolve(fn());
    }

    return Promise.reject(new Error("User consent required"));
  }

  /**
   * Execute a function when consent is granted (waits if necessary)
   * @param fn Function to execute
   * @returns Promise that resolves with the function result
   */
  executeWhenConsent<T>(fn: () => T | Promise<T>): Promise<T> {
    return this.waitForConsent().then(() => fn());
  }

  /**
   * Check if we're running in SSR (Server-Side Rendering)
   */
  isSSR(): boolean {
    return isPlatformServer(this._platformId);
  }

  /**
   * Check if we're running in the browser
   */
  isBrowser(): boolean {
    return isPlatformBrowser(this._platformId);
  }
}
