import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  LOCALE_ID,
  output,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatExpansionModule } from "@angular/material/expansion";
import { MatIconModule } from "@angular/material/icon";
import type {
  CommunityDirectorySpotSchema,
  CommunitySpotDirectorySchema,
} from "../../../db/schemas/CommunityPageSchema";
import {
  parseSpotType,
  SpotTypes,
  SpotTypesIcons,
  SpotTypesNames,
} from "../../../db/schemas/SpotTypeAndAccess";
import {
  COMMUNITY_DIRECTORY_PAGE_SIZE,
  communityDirectoryPath,
  directoryLetter,
} from "../../../scripts/CommunityDirectoryHelpers";
import { buildSpotCanonicalPath } from "../../../scripts/SpotRouteHelpers";
import { AppHrefPipe } from "../../pipes/app-href.pipe";
import { SpotRatingComponent } from "../spot-rating/spot-rating.component";

/** Short lists are open from the start. */
const OPEN_UP_TO = 20;

/**
 * All Spots of a community from A to Z, one page at a time. Every Spot and
 * every page is a plain link in the server-rendered HTML, also while the panel
 * is closed, so that search engines reach all of them.
 */
@Component({
  selector: "app-community-spot-directory",
  imports: [
    AppHrefPipe,
    MatButtonModule,
    MatExpansionModule,
    MatIconModule,
    SpotRatingComponent,
  ],
  templateUrl: "./community-spot-directory.component.html",
  styleUrl: "./community-spot-directory.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CommunitySpotDirectoryComponent {
  private readonly locale = inject(LOCALE_ID);

  readonly directory = input.required<CommunitySpotDirectorySchema>();
  readonly heading = input.required<string>();
  /** The path of the community page, which is the first page of the list. */
  readonly communityPath = input.required<string>();

  readonly selectSpot = output<CommunityDirectorySpotSchema>();
  readonly openPage = output<string>();

  readonly openAtFirst = computed(
    () => this.directory().page > 1 || this.directory().total <= OPEN_UP_TO,
  );

  readonly rows = computed(() => {
    let previous = "";
    return this.directory().spots.map((spot) => {
      const letter = directoryLetter(spot.name);
      const isFirst = letter !== previous;
      previous = letter;
      const type = spot.type ? parseSpotType(spot.type) : SpotTypes.Other;
      const isKnown = type !== SpotTypes.Other;
      return {
        spot,
        letter: isFirst ? letter : "",
        path: buildSpotCanonicalPath(spot.slug || spot.id),
        typeName: isKnown ? SpotTypesNames[type] : "",
        typeIcon: isKnown ? SpotTypesIcons[type] : "",
      };
    });
  });

  readonly total = computed(() => this.format(this.directory().total));

  readonly pages = computed(() => {
    const { page, page_count: pageCount } = this.directory();
    if (pageCount <= 1) return null;
    const link = (number: number) => ({
      number,
      path: communityDirectoryPath(this.communityPath(), number),
    });
    return {
      current: page,
      previous: page > 1 ? link(page - 1) : null,
      next: page < pageCount ? link(page + 1) : null,
      all: Array.from({ length: pageCount }, (_, index) => link(index + 1)),
    };
  });

  readonly range = computed(() => {
    const { page, spots } = this.directory();
    const start = (page - 1) * COMMUNITY_DIRECTORY_PAGE_SIZE;
    const from = this.format(start + 1);
    const to = this.format(start + spots.length);
    const total = this.total();
    return $localize`:@@community.directory.range:${from}:FROM:–${to}:TO: of ${total}:TOTAL:`;
  });

  private format(count: number): string {
    return new Intl.NumberFormat(this.locale).format(count);
  }

  onSpotClick(event: MouseEvent, spot: CommunityDirectorySpotSchema): void {
    if (this.staysInApp(event)) this.selectSpot.emit(spot);
  }

  onPageClick(event: MouseEvent, path: string): void {
    if (this.staysInApp(event)) this.openPage.emit(path);
  }

  /** Plain clicks keep the map in place. Everything else is a normal link. */
  private staysInApp(event: MouseEvent): boolean {
    if (event.button > 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
      return false;
    }
    event.preventDefault();
    return true;
  }
}
