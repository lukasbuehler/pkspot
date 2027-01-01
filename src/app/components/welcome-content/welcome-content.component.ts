import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  PLATFORM_ID,
  afterNextRender,
  inject,
  input,
  output,
  signal,
  viewChild,
} from "@angular/core";
import { isPlatformBrowser } from "@angular/common";
import { MatButtonModule } from "@angular/material/button";
import { MatDialogModule } from "@angular/material/dialog";
import { MatIcon } from "@angular/material/icon";
import { watchSeenInView } from "../../shared/seen-in-view";
import {
  WELCOME_DIALOG_VERSION, welcomeSizeClass,
  type WelcomeChoice, type WelcomeEvent, type WelcomeEventProperties, type WelcomeLink,
} from "../../startup/welcome-events";
import { canChooseAnalytics } from "../../startup/analytics-choice";

export interface WelcomeLinkRequest {
  event: MouseEvent;
  path: string;
}

const TRACKED_LINKS: Record<string, WelcomeLink> = {
  "/terms-of-service": "terms",
  "/privacy-policy": "privacy",
  "/about": "about",
};

/** Shared presentation for the early browser entry and the normal app dialog. */
@Component({
  selector: "app-welcome-dialog",
  imports: [MatButtonModule, MatDialogModule, MatIcon],
  templateUrl: "./welcome-content.component.html",
  styleUrl: "./welcome-content.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class WelcomeContentComponent {
  readonly pending = input(false);
  readonly failed = input(false);
  readonly accepted = output<WelcomeChoice>();
  readonly linkRequested = output<WelcomeLinkRequest>();
  readonly tracked = output<WelcomeEvent>();

  private readonly scroller = viewChild.required<ElementRef<HTMLElement>>("scroller");
  private readonly legal = viewChild.required<ElementRef<HTMLElement>>("legal");
  private readonly legalEnd = viewChild.required<ElementRef<HTMLElement>>("legalEnd");
  /**
   * True on screens too small to keep the terms note fixed above the button,
   * until the note has been fully on screen. Until then the main button
   * scrolls to it instead of agreeing, so nobody agrees to a note that is
   * still cut off. The server render assumes the usual case, where it fits.
   */
  readonly mustRead = signal(false);
  /**
   * Without running analytics (Global Privacy Control, or switched off before)
   * there is nothing to choose, so one button remains. The server cannot know
   * and shows the usual case.
   */
  readonly offersChoice = !isPlatformBrowser(inject(PLATFORM_ID)) || canChooseAnalytics();
  /** The button that was chosen, for its progress indicator. */
  readonly choseAnalytics = signal(true);
  private properties?: WelcomeEventProperties;

  constructor() {
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const scroller = this.scroller().nativeElement;
      const points = scroller.firstElementChild;
      const noteCutOff = isCutOff(scroller);
      this.properties = {
        dialog_version: WELCOME_DIALOG_VERSION,
        size_class: welcomeSizeClass(window.innerWidth, window.innerHeight),
        overflowed: noteCutOff || (!!points && isCutOff(points)),
      };
      this.track("welcome_dialog_shown");
      if (!noteCutOff) return;
      this.mustRead.set(true);
      destroyRef.onDestroy(
        watchSeenInView(this.legalEnd().nativeElement, () => this.mustRead.set(false)),
      );
    });
  }

  private track(name: WelcomeEvent["name"], link?: WelcomeLink): void {
    if (!this.properties) return;
    this.tracked.emit({
      name,
      properties: link ? { ...this.properties, link } : this.properties,
      timestamp: new Date(),
    });
  }

  /** Scrolls the terms note into view; agreeing becomes possible once it shows. */
  showLegal(): void {
    this.track("welcome_dialog_read_on");
    const legal = this.legal().nativeElement;
    // The button goes away once the note shows, so keep the focus in the dialog.
    legal.focus({ preventScroll: true });
    legal.scrollIntoView({ behavior: "smooth", block: "end" });
  }

  accept(analytics: boolean): void {
    if (this.pending()) return;
    this.choseAnalytics.set(analytics);
    this.accepted.emit({
      analytics,
      properties: {
        dialog_version: WELCOME_DIALOG_VERSION,
        size_class: welcomeSizeClass(window.innerWidth, window.innerHeight),
      },
    });
  }

  requestLink(event: MouseEvent, path: string): void {
    const link = TRACKED_LINKS[path];
    if (link) this.track("welcome_dialog_link_opened", link);
    this.linkRequested.emit({ event, path });
  }
}

/** Whether an element has more content than it shows. One pixel is rounding. */
function isCutOff(element: Element): boolean {
  return element.scrollHeight - element.clientHeight > 1;
}
