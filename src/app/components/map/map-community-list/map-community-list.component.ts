import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
  LOCALE_ID,
  output,
} from "@angular/core";
import { MatIconModule } from "@angular/material/icon";
import { countries } from "../../../../scripts/Countries";
import { CommunitySearchPreview } from "../../../services/search.service";
import { AppHrefPipe } from "../../../pipes/app-href.pipe";

export type CommunityListItem = CommunitySearchPreview & {
  /** From the place that the list is about. */
  distanceKm?: number;
};

@Component({
  selector: "app-map-community-list",
  imports: [AppHrefPipe, MatIconModule],
  templateUrl: "./map-community-list.component.html",
  styleUrl: "./map-community-list.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MapCommunityListComponent {
  private readonly locale = inject(LOCALE_ID);

  communities = input<readonly CommunityListItem[]>([]);
  /** Lays the rows out side by side when the container has room. */
  wrap = input(false);
  selectCommunity = output<CommunitySearchPreview>();

  onSelect(event: MouseEvent, community: CommunitySearchPreview): void {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
      return;
    }

    event.preventDefault();
    this.selectCommunity.emit(community);
  }

  distance(km: number): string {
    return new Intl.NumberFormat(this.locale, {
      style: "unit",
      unit: "kilometer",
      maximumFractionDigits: 0,
    }).format(Math.max(1, km));
  }

  subtitle(community: CommunitySearchPreview): string {
    const parts: string[] = [];

    if (community.scope === "locality") {
      if (community.regionName) parts.push(community.regionName);
      if (community.countryName) parts.push(community.countryName);
    } else if (community.scope === "region") {
      if (community.countryName) parts.push(community.countryName);
    }

    return parts.join(", ");
  }

  flagEmoji(community: CommunitySearchPreview): string {
    return community.scope === "country"
      ? this.countryFlagEmoji(community)
      : "";
  }

  countryFlagEmoji(community: CommunitySearchPreview): string {
    const countryCode = String(community.countryCode ?? "")
      .trim()
      .toUpperCase();
    return countryCode ? (countries[countryCode]?.emoji ?? "") : "";
  }

  fallbackIcon(community: CommunitySearchPreview): string {
    switch (community.scope) {
      case "country":
        return "public";
      case "region":
        return "map";
      case "locality":
        return "location_city";
      default:
        return "groups";
    }
  }
}
