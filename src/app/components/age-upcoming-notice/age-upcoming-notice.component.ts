import { formatDate } from "@angular/common";
import {
  ChangeDetectionStrategy,
  Component,
  LOCALE_ID,
  computed,
  inject,
  input,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatIcon } from "@angular/material/icon";
import { RouterLink } from "@angular/router";
import { AgeEligibilityService } from "../../services/age-eligibility.service";
import { upcomingVerificationText } from "../age-band-dialog/age-band-copy";

/**
 * Advance notice that the person's app store country will require a
 * verified age for 18+ features soon. Shown in Settings and where a new 18+
 * action starts, only to someone who relies on a self-declared age. Renders
 * nothing otherwise.
 */
@Component({
  selector: "app-age-upcoming-notice",
  imports: [MatButtonModule, MatIcon, RouterLink],
  templateUrl: "./age-upcoming-notice.component.html",
  styleUrl: "./age-upcoming-notice.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AgeUpcomingNoticeComponent {
  private readonly eligibility = inject(AgeEligibilityService);
  private readonly locale = inject(LOCALE_ID);

  /** Off where a verify action is already next to the notice. */
  readonly showVerifyLink = input(true);

  readonly text = computed(() => {
    const fromMs = this.eligibility.upcomingVerificationMs();
    return fromMs === undefined
      ? undefined
      : upcomingVerificationText(formatDate(fromMs, "longDate", this.locale));
  });
}
