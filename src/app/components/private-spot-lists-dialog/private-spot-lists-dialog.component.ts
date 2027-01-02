import {
  ChangeDetectionStrategy,
  Component,
  LOCALE_ID,
  computed,
  inject,
  signal,
} from "@angular/core";
import { MatButton, MatIconButton } from "@angular/material/button";
import { MatButtonToggleModule } from "@angular/material/button-toggle";
import {
  MAT_DIALOG_DATA,
  MatDialogClose,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
} from "@angular/material/dialog";
import { MatIcon } from "@angular/material/icon";
import { MatProgressSpinner } from "@angular/material/progress-spinner";
import { RouterLink } from "@angular/router";
import type { LocaleCode } from "../../../db/models/Interfaces";
import type { Spot } from "../../../db/models/Spot";
import type { SpotId } from "../../../db/schemas/SpotSchema";
import { SpotsService } from "../../services/firebase/firestore/spots.service";
import { SpotPreviewCardComponent } from "../spot-preview-card/spot-preview-card.component";

type PrivateSpotListType = "saved" | "visited";

export interface PrivateSpotListsDialogData {
  savedSpotIds: string[];
  visitedSpotIds: string[];
  initialTab?: PrivateSpotListType;
}

const PAGE_SIZE = 12;

/** One of the two lists. It loads its Spots page by page. */
class PrivateSpotList {
  /** Newest first. The profile adds new ones at the end. */
  readonly ids: readonly SpotId[];
  readonly spots = signal<Spot[]>([]);
  readonly requested = signal(0);
  readonly loading = signal(false);
  readonly hasMore = computed(() => this.requested() < this.ids.length);

  constructor(ids: readonly string[] | undefined) {
    this.ids = [
      ...new Set([...(ids ?? [])].reverse().filter((id) => !!id)),
    ] as SpotId[];
  }
}

@Component({
  selector: "app-private-spot-lists-dialog",
  templateUrl: "./private-spot-lists-dialog.component.html",
  styleUrl: "./private-spot-lists-dialog.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatButton,
    MatButtonToggleModule,
    MatDialogClose,
    MatDialogContent,
    MatDialogTitle,
    MatIcon,
    MatIconButton,
    MatProgressSpinner,
    RouterLink,
    SpotPreviewCardComponent,
  ],
})
export class PrivateSpotListsDialogComponent {
  private readonly _data = inject<PrivateSpotListsDialogData>(MAT_DIALOG_DATA);
  protected readonly dialogRef = inject(
    MatDialogRef<PrivateSpotListsDialogComponent>,
  );
  private readonly _locale = inject<LocaleCode>(LOCALE_ID);
  private readonly _spotsService = inject(SpotsService);

  readonly lists: Record<PrivateSpotListType, PrivateSpotList> = {
    saved: new PrivateSpotList(this._data.savedSpotIds),
    visited: new PrivateSpotList(this._data.visitedSpotIds),
  };
  readonly selectedTab = signal<PrivateSpotListType>("saved");
  readonly list = computed(() => this.lists[this.selectedTab()]);

  constructor() {
    this.selectTab(this._data.initialTab ?? "saved");
  }

  selectTab(tab: PrivateSpotListType): void {
    this.selectedTab.set(tab);
    const list = this.lists[tab];
    if (list.requested() === 0) void this.loadMore(list);
  }

  async loadMore(list: PrivateSpotList): Promise<void> {
    if (list.loading() || !list.hasMore()) return;
    const start = list.requested();
    const page = list.ids.slice(start, start + PAGE_SIZE);
    list.requested.set(start + page.length);
    list.loading.set(true);
    // A Spot that was deleted in the meantime is left out.
    const loaded = await Promise.allSettled(
      page.map((id) => this._spotsService.getSpotById(id, this._locale)),
    );
    list.spots.update((spots) => [
      ...spots,
      ...loaded.flatMap((result) =>
        result.status === "fulfilled" ? [result.value] : [],
      ),
    ]);
    list.loading.set(false);
  }
}
