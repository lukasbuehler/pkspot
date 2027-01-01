import {
  ApplicationRef, ChangeDetectionStrategy, Component, DestroyRef,
  afterNextRender, inject, signal,
} from "@angular/core";
import { DOCUMENT } from "@angular/common";
import { WelcomeContentComponent } from "../../components/welcome-content/welcome-content.component";
import { WelcomeFrameComponent } from "../../components/welcome-frame/welcome-frame.component";
import { CURRENT_TERMS_VERSION } from "../../services/consent-version";
import { recordWelcomeAcceptance } from "../../services/whats-new";
import { rememberAnalyticsOff } from "../analytics-choice";
import { loadApplication } from "../application-loader";
import type { WelcomeApplication } from "../welcome-acceptance";
import type { WelcomeChoice, WelcomeEvent } from "../welcome-events";

/** Owns only the first-visit agreement; the existing SSR app remains untouched. */
@Component({
  selector: "app-welcome-startup",
  imports: [WelcomeContentComponent, WelcomeFrameComponent],
  templateUrl: "./welcome-startup.component.html",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class WelcomeStartupComponent {
  private readonly app = inject(ApplicationRef);
  private readonly destroyRef = inject(DestroyRef);
  private readonly document = inject(DOCUMENT);
  private accepting = false;
  private application: Promise<WelcomeApplication> | undefined;
  private readonly events: WelcomeEvent[] = [];
  private running: WelcomeApplication | undefined;
  readonly pending = signal(false);
  readonly failed = signal(false);

  private startApplication(): Promise<WelcomeApplication> {
    return this.application ??= (async () => {
      let ready!: (application: WelcomeApplication) => void;
      const running = new Promise<WelcomeApplication>((resolve) => { ready = resolve; });
      const { bootstrap } = await loadApplication();
      await bootstrap({ ready });
      this.running = await running;
      this.events.splice(0).forEach((event) => this.running?.track(event));
      return this.running;
    })();
  }

  /** The analytics service lives in the main app, so events wait for it. */
  track(event: WelcomeEvent): void {
    if (this.running) this.running.track(event);
    else this.events.push(event);
  }

  constructor() {
    const root = this.document.documentElement;
    const page = this.document.querySelector("app-root");
    const overflow = root.style.overflow;
    // Like a modal MatDialog: block the page behind the agreement.
    page?.setAttribute("inert", "");
    root.style.overflow = "hidden";
    this.destroyRef.onDestroy(() => {
      page?.removeAttribute("inert");
      root.style.overflow = overflow;
      root.classList.remove("pk-early-welcome");
    });

    // Paint the agreement first, then hydrate behind it so pre-consent pageviews
    // retain their existing behavior. Protected data still waits for consent.
    afterNextRender(() => {
      // This copy has the same layout, so swapping keeps the server paint as LCP.
      this.document.querySelector("app-welcome-prerender")?.setAttribute("hidden", "");
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (!this.destroyRef.destroyed) void this.startApplication().catch(() => {});
      }));
    });
  }

  async continue(choice: WelcomeChoice): Promise<void> {
    if (this.accepting) return;
    if (this.failed()) {
      location.reload();
      return;
    }
    // Nothing but the choice itself is sent after "Agree without analytics".
    // Saved at once, because the page can close before the main app has loaded.
    if (!choice.analytics) {
      this.events.length = 0;
      rememberAnalyticsOff(true);
    }
    const early = !this.running;
    this.accepting = true;
    this.pending.set(true);
    try {
      const application = await this.startApplication();
      recordWelcomeAcceptance(localStorage, CURRENT_TERMS_VERSION);
      application.accept({ ...choice, early });
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      });
      this.app.destroy();
    } catch (error) {
      console.error("Application startup failed after welcome", error);
      this.failed.set(true);
      this.accepting = false;
      this.pending.set(false);
    }
  }
}
