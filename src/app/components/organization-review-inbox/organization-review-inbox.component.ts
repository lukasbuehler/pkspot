import {
  ChangeDetectionStrategy,
  Component,
  inject,
  signal,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatCardModule } from "@angular/material/card";
import { MatIconModule } from "@angular/material/icon";
import { SpotEditSummaryComponent } from "../spot-edit-summary/spot-edit-summary.component";
import { MatSnackBar } from "@angular/material/snack-bar";
import {
  isOutdatedSpotEditError,
  outdatedSpotEditMessage,
  SpotEditsService,
} from "../../services/firebase/firestore/spot-edits.service";
import { OrganizationsService } from "../../services/firebase/firestore/organizations.service";
import { SpotsService } from "../../services/firebase/firestore/spots.service";
import { Spot } from "../../../db/models/Spot";
import { SpotEditSchema } from "../../../db/schemas/SpotEditSchema";
import { OrganizationSchema } from "../../../db/schemas/OrganizationSchema";
import { LOCALE_ID } from "@angular/core";
import { LocaleCode } from "../../../db/models/Interfaces";
import { SpotId } from "../../../db/schemas/SpotSchema";

type OrganizationDocument = OrganizationSchema & { id: string };
type ReviewItem = {
  edit: SpotEditSchema & { id: string };
  spotId: string;
  spot: Spot | null;
  organization: OrganizationDocument;
};

@Component({
  selector: "app-organization-review-inbox",
  imports: [MatButtonModule, MatCardModule, MatIconModule, SpotEditSummaryComponent],
  templateUrl: "./organization-review-inbox.component.html",
  styleUrl: "./organization-review-inbox.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OrganizationReviewInboxComponent {
  private _spotEditsService = inject(SpotEditsService);
  private _organizationsService = inject(OrganizationsService);
  private _spotsService = inject(SpotsService);
  private _locale = inject(LOCALE_ID) as LocaleCode;
  private readonly _snackBar = inject(MatSnackBar);

  readonly unknownEditor = $localize`:An editor whose profile is not public@@spotEdit.privateAuthor:PK Spot member`;
  readonly items = signal<ReviewItem[]>([]);
  readonly loading = signal(true);
  readonly actionInFlight = signal<string | null>(null);

  constructor() {
    void this.reload();
  }

  async reload(): Promise<void> {
    this.loading.set(true);
    try {
      const organizations =
        await this._organizationsService.getReviewerOrganizations();
      const grouped = await Promise.allSettled(
        organizations.map(async (organization) => {
          const edits =
            await this._spotEditsService.getPendingOrganizationReviewEdits(
              organization.id
            );
          return Promise.all(
            edits.map(async ({ edit, spotId }) => ({
              edit,
              spotId,
              organization,
              spot: await this._spotsService
                .getSpotById(spotId as SpotId, this._locale)
                .catch(() => null),
            }))
          );
        })
      );
      const items = new Map<string, ReviewItem>();
      const failed = grouped.find((group) => group.status === "rejected");
      if (failed) this._showLoadError(failed.reason);
      for (const group of grouped) {
        if (group.status === "rejected") continue;
        // Several of the reader's organizations may verify the same Spot.
        for (const item of group.value) {
          const key = `${item.spotId}/${item.edit.id}`;
          if (!items.has(key)) items.set(key, item);
        }
      }
      this.items.set([...items.values()]);
    } catch (error) {
      this._showLoadError(error);
    } finally {
      this.loading.set(false);
    }
  }

  private _showLoadError(error: unknown): void {
    console.error("Failed to load review requests", error);
    this._snackBar.open(
      $localize`:@@organization_review.load_failed:Could not load all review requests.`,
      $localize`Dismiss`,
      { duration: 10_000 },
    );
  }

  async decide(item: ReviewItem, decision: "approve" | "reject"): Promise<void> {
    const key = `${item.spotId}/${item.edit.id}`;
    this.actionInFlight.set(key);
    try {
      await this._spotEditsService.reviewVerifiedSpotEdit(
        item.spotId,
        item.edit.id,
        decision
      );
    } catch (error) {
      console.error("Failed to review organization edit", error);
      this._snackBar.open(
        isOutdatedSpotEditError(error)
          ? outdatedSpotEditMessage()
          : $localize`Failed to submit organization review`,
        $localize`Dismiss`,
        { duration: 10_000 },
      );
      return;
    } finally {
      this.actionInFlight.set(null);
    }
    this.items.update((items) => items.filter((other) => other !== item));
    await this.reload();
  }
}
