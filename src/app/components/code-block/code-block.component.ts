import { Component, inject, input, ChangeDetectionStrategy } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatIconModule } from "@angular/material/icon";
import { MatSnackBar } from "@angular/material/snack-bar";
import { AnalyticsService } from "../../services/analytics.service";

@Component({
  selector: "app-code-block",
  templateUrl: "./code-block.component.html",
  styleUrl: "./code-block.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule, MatIconModule],
})
export class CodeBlockComponent {
  readonly code = input("");
  /** Plain text to copy instead of code. */
  readonly isText = input(false);
  readonly analyticsEventName = input<string | null>(null);
  readonly analyticsProperties = input<Record<string, unknown>>({});

  _snackBar = inject(MatSnackBar);
  private _analytics = inject(AnalyticsService);

  async copy(): Promise<void> {
    const code = this.code();
    const analyticsEventName = this.analyticsEventName();
    let message = $localize`:@@code_block.copied:Copied`;

    try {
      await navigator.clipboard.writeText(code);
      if (analyticsEventName) {
        this._analytics.trackEvent(analyticsEventName, {
          ...this.analyticsProperties(),
          code_length: code.length,
        });
      }
    } catch {
      message = $localize`:@@code_block.copy_failed:Could not copy. Select the text and copy it yourself.`;
    }

    this._snackBar.open(message, "", {
      duration: 3000,
      horizontalPosition: "center",
      verticalPosition: "top",
    });
  }
}
