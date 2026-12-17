import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  DestroyRef,
  afterNextRender,
  inject,
  signal,
  viewChild,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatIcon } from "@angular/material/icon";
import { AppUpdateService } from "../../services/app-update.service";
import { NativeTabBarService } from "../../services/native-tab-bar.service";

/**
 * Covers the app when the installed build is below `minimum_build` and the
 * store has the update. The rest of the app is inert behind it.
 */
@Component({
  selector: "app-app-update-required",
  imports: [MatButtonModule, MatIcon],
  templateUrl: "./app-update-required.component.html",
  styleUrl: "./app-update-required.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    role: "alertdialog",
    "aria-modal": "true",
    "aria-labelledby": "app-update-required-title",
    "aria-describedby": "app-update-required-body",
  },
})
export class AppUpdateRequiredComponent {
  private readonly appUpdate = inject(AppUpdateService);
  readonly updating = signal(false);
  private readonly updateButton = viewChild<ElementRef<HTMLButtonElement>>("updateButton");

  constructor() {
    // The iOS tab bar is drawn natively, above anything in the web view.
    const showTabBar = inject(NativeTabBarService).requestHidden();
    inject(DestroyRef).onDestroy(showTabBar);
    // Everything behind is inert, so focus starts on the only action.
    afterNextRender(() => this.updateButton()?.nativeElement.focus());
  }

  async update(): Promise<void> {
    this.updating.set(true);
    try {
      await this.appUpdate.update();
    } finally {
      this.updating.set(false);
    }
  }
}
