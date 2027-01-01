import { BundledAssetPipe } from "../../pipes/bundled-asset.pipe";
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  LOCALE_ID,
  output,
} from "@angular/core";
import { NgTemplateOutlet } from "@angular/common";
import { MatButtonModule } from "@angular/material/button";
import { MatIconModule } from "@angular/material/icon";
import { MatMenuModule } from "@angular/material/menu";
import { MatTooltipModule } from "@angular/material/tooltip";
import { RouterLink } from "@angular/router";
import type { OrganizationReferenceSchema } from "../../../db/schemas/OrganizationSchema";

export interface SpotBadgeOrganization {
  organization_id: string;
  organization: OrganizationReferenceSchema;
}

/** Logos drawn on top of each other; further organizations become "+N". */
const MAX_LOGOS = 3;

/**
 * One shield beside a Spot's name with the logos of the organizations behind
 * it. A single organization links to its page; several open a list.
 */
@Component({
  selector: "app-spot-verification-badge",
  imports: [
    BundledAssetPipe,
    MatButtonModule,
    MatIconModule,
    MatMenuModule,
    MatTooltipModule,
    NgTemplateOutlet,
    RouterLink,
  ],
  templateUrl: "./spot-verification-badge.component.html",
  styleUrl: "./spot-verification-badge.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SpotVerificationBadgeComponent {
  private readonly _locale = inject(LOCALE_ID);

  /** In display order; the first logo is on top. */
  readonly organizations = input.required<readonly SpotBadgeOrganization[]>();
  /** The organization manages the Spot, instead of only verifying it. */
  readonly managed = input(false);

  /** The page of this organization is being opened. */
  readonly organizationOpened = output<SpotBadgeOrganization>();

  readonly names = computed(() =>
    new Intl.ListFormat(this._locale, { type: "conjunction" }).format(
      this.organizations().map((entry) => entry.organization.name),
    ),
  );
  readonly label = computed(() =>
    this.managed()
      ? $localize`:@@spot.managed.tooltip:Managed by ${this.names()}:INTERPOLATION:`
      : $localize`:@@spot.verified.tooltip:Verified by ${this.names()}:INTERPOLATION:`,
  );
  readonly logos = computed(() =>
    this.organizations()
      .filter((entry) => entry.organization.logo_url)
      .slice(0, MAX_LOGOS),
  );
  /** Organizations that no logo stands for; the shield alone stands for one. */
  readonly hiddenCount = computed(
    () => this.organizations().length - Math.max(1, this.logos().length),
  );

  route(entry: SpotBadgeOrganization): string[] {
    return ["/organizations", entry.organization.slug || entry.organization_id];
  }
}
