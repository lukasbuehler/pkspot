import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  inject,
  input,
  output,
  signal,
  viewChild,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatDialogModule } from "@angular/material/dialog";
import { MatIcon } from "@angular/material/icon";
import { watchSeenInView } from "../../shared/seen-in-view";

export interface WelcomeLinkRequest {
  event: MouseEvent;
  path: string;
}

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
  readonly accepted = output<void>();
  readonly linkRequested = output<WelcomeLinkRequest>();

  private readonly legal = viewChild<ElementRef<HTMLElement>>("legal");
  /**
   * Whether the terms note at the end of the scroll area has been fully on
   * screen. Until then the main button scrolls to it instead of agreeing, so
   * nobody agrees to a note that is still cut off.
   */
  readonly legalSeen = signal(false);

  constructor() {
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const legal = this.legal()?.nativeElement;
      if (!legal) {
        this.legalSeen.set(true);
        return;
      }
      destroyRef.onDestroy(watchSeenInView(legal, () => this.legalSeen.set(true)));
    });
  }

  /** Scrolls the terms note into view; agreeing becomes possible once it shows. */
  showLegal(): void {
    this.legal()?.nativeElement.scrollIntoView({ behavior: "smooth", block: "end" });
  }

  accept(): void {
    if (!this.pending()) this.accepted.emit();
  }

  requestLink(event: MouseEvent, path: string): void {
    this.linkRequested.emit({ event, path });
  }
}
