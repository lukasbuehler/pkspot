import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  DOCUMENT,
  inject,
  signal,
  ViewEncapsulation,
} from "@angular/core";
import { MatIconButton } from "@angular/material/button";
import { MatIcon } from "@angular/material/icon";
import { environment } from "../../../environments/environment.default";
import { getFirebaseEmulatorSettings } from "../../services/firebase/firebase-emulator.config";
import { buildBanner } from "./build-banner";

const BODY_CLASS = "has-build-banner";

/**
 * The red bar on staging and development builds. Closing it lasts until the
 * next load, so that nobody forgets for long which website is open. Only the
 * team sees it, so its text is not translated.
 */
@Component({
  selector: "app-build-banner",
  templateUrl: "./build-banner.component.html",
  styleUrl: "./build-banner.component.scss",
  // It also moves the page down, see the styles.
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIcon, MatIconButton],
})
export class BuildBannerComponent {
  private readonly _body = inject(DOCUMENT).body;
  readonly banner = signal(
    buildBanner(environment.name, !!getFirebaseEmulatorSettings()),
  );

  constructor() {
    if (this.banner()) this._body.classList.add(BODY_CLASS);
    inject(DestroyRef).onDestroy(() => this._body.classList.remove(BODY_CLASS));
  }

  close(): void {
    this.banner.set(null);
    this._body.classList.remove(BODY_CLASS);
  }
}
