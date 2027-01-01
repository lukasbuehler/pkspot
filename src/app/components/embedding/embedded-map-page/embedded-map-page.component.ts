import { ActivatedRoute } from "@angular/router";
import { toSignal } from "@angular/core/rxjs-interop";
import { Component, ChangeDetectionStrategy, inject, computed, LOCALE_ID, resource } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import type { LocaleCode } from "../../../../db/models/Interfaces";
import type { SpotPreviewData } from "../../../../db/schemas/SpotPreviewData";
import { LandingPagesService } from "../../../services/firebase/firestore/landing-pages.service";
import { OrganizationsService } from "../../../services/firebase/firestore/organizations.service";
import {
  boundsAroundCircle,
  boundsAroundPoints,
  mapEmbedRestriction,
  type MapEmbedBounds,
  noMapPadding,
  parseMapEmbedArea,
  spotMarkerPadding,
} from "../../../shared/map-embed";
import { SpotMapComponent } from "../../spot-map/spot-map.component";
import { EMBEDDED_SPOT_CARD_OFFSET_Y, EmbeddedSpotCardComponent } from "../embedded-spot-card/embedded-spot-card.component";
import type { CommunityAreaOverlay } from "../../spot-map/spot-map.component";

interface EmbeddedMapView {
  bounds: MapEmbedBounds;
  /** Only these Spots; null shows every Spot. */
  spots: SpotPreviewData[] | null;
  communityArea: CommunityAreaOverlay | null;
  /** Without it Google leaves the same margin on every side. */
  fitPadding?: () => google.maps.Padding;
}

/**
 * The map for other websites. The address chooses what it shows: `community`,
 * `organization` (only the Spots it verifies) or `area`; without any of them it
 * is the normal map.
 */
@Component({
  selector: "app-embedded-map-page",
  imports: [EmbeddedSpotCardComponent, MatButtonModule, SpotMapComponent],
  templateUrl: "./embedded-map-page.component.html",
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: "./embedded-map-page.component.scss",
})
export class EmbeddedMapPageComponent {
  private readonly route = inject(ActivatedRoute);
  private readonly communities = inject(LandingPagesService);
  private readonly organizations = inject(OrganizationsService);
  private readonly locale = inject<LocaleCode>(LOCALE_ID);
  private readonly params = toSignal(this.route.queryParamMap, { initialValue: this.route.snapshot.queryParamMap });
  readonly showSatelliteToggle = computed(() => this.params().get("showSatelliteToggle") === "true");
  readonly showGeolocation = computed(() => this.params().get("showGeolocation") === "true");

  private readonly community = computed(() => this.params().get("community")?.trim() ?? "");
  private readonly organization = computed(() => this.params().get("organization")?.trim() ?? "");
  private readonly area = computed(() => this.params().get("area"));
  readonly isWholeMap = computed(() => !this.community() && !this.organization() && !this.area());

  readonly content = resource({
    params: () =>
      this.isWholeMap()
        ? undefined
        : { community: this.community(), organization: this.organization(), area: this.area() },
    loader: ({ params }): Promise<EmbeddedMapView | null> => {
      if (params.community) return this.loadCommunity(params.community);
      if (params.organization) return this.loadOrganization(params.organization);
      const bounds = parseMapEmbedArea(params.area);
      return Promise.resolve(bounds && { bounds, spots: null, communityArea: null, fitPadding: noMapPadding });
    },
  });
  readonly loadedView = computed(() => (this.content.hasValue() ? this.content.value() : null));
  readonly restriction = computed(() => {
    const view = this.loadedView();
    return view && mapEmbedRestriction(view.bounds);
  });

  readonly spotCardOffsetY = EMBEDDED_SPOT_CARD_OFFSET_Y;

  private async loadCommunity(slug: string): Promise<EmbeddedMapView | null> {
    const page = await this.communities.getCommunityPage(slug, null);
    const [lat, lng] = page?.boundsCenter ?? [];
    const radiusM = page?.boundsRadiusM;
    if (!page || page.notFound || lat === undefined || lng === undefined || !radiusM) return null;
    const center = { lat, lng };
    return {
      bounds: boundsAroundCircle(center, radiusM),
      spots: null,
      // The circle of a whole country says nothing, as on the map page.
      communityArea: page.scope === "country" ? null : { center, radiusM },
    };
  }

  private async loadOrganization(slugOrId: string): Promise<EmbeddedMapView | null> {
    const organization = await this.organizations.getOrganizationBySlugOrId(slugOrId);
    if (!organization) return null;
    const spots = await this.organizations.getSpotsVerifiedBy(organization.id, this.locale);
    const bounds = boundsAroundPoints(spots.map((spot) => spot.location()));
    return bounds && {
      bounds,
      spots: spots.map((spot) => spot.makePreviewData()),
      communityArea: null,
      fitPadding: spotMarkerPadding,
    };
  }
}
