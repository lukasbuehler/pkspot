import { TestBed } from "@angular/core/testing";
import { MatSnackBar } from "@angular/material/snack-bar";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OrganizationsService } from "../../services/firebase/firestore/organizations.service";
import { SpotEditsService } from "../../services/firebase/firestore/spot-edits.service";
import { SpotsService } from "../../services/firebase/firestore/spots.service";
import { OrganizationReviewInboxComponent } from "./organization-review-inbox.component";

describe("OrganizationReviewInboxComponent", () => {
  const request = (id: string) => ({
    spotId: "spot-1",
    edit: { id, type: "UPDATE", user: { uid: "author" }, data: {} },
  });
  const spotEdits = {
    getPendingOrganizationReviewEdits: vi.fn(),
    reviewVerifiedSpotEdit: vi.fn(),
  };
  const snackBar = { open: vi.fn() };

  async function open() {
    const component = TestBed.createComponent(OrganizationReviewInboxComponent).componentInstance;
    await vi.waitFor(() => expect(component.loading()).toBe(false));
    return component;
  }

  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    TestBed.configureTestingModule({
      imports: [OrganizationReviewInboxComponent],
      providers: [
        { provide: SpotEditsService, useValue: spotEdits },
        { provide: MatSnackBar, useValue: snackBar },
        { provide: SpotsService, useValue: { getSpotById: () => Promise.reject(new Error("no")) } },
        {
          provide: OrganizationsService,
          useValue: {
            getReviewerOrganizations: () =>
              Promise.resolve([
                { id: "first", name: "First" },
                { id: "second", name: "Second" },
                { id: "broken", name: "Broken" },
              ]),
          },
        },
      ],
    });
    spotEdits.getPendingOrganizationReviewEdits.mockImplementation((id: string) =>
      id === "broken"
        ? Promise.reject(new Error("offline"))
        : Promise.resolve(id === "first" ? [request("shared")] : [request("shared"), request("own")]),
    );
  });

  it("shows each request once, also when one organization cannot be loaded", async () => {
    const component = await open();
    expect(component.items().map(({ edit }) => edit.id)).toEqual(["shared", "own"]);
    expect(snackBar.open).toHaveBeenCalledWith(
      "Could not load all review requests.",
      "Dismiss",
      expect.anything(),
    );
  });

  it("drops a decided request even if the list cannot be loaded again", async () => {
    spotEdits.reviewVerifiedSpotEdit.mockResolvedValue(undefined);
    const component = await open();
    const reload = vi.spyOn(component, "reload").mockResolvedValue(undefined);
    await component.decide(component.items()[0], "approve");
    expect(component.items().map(({ edit }) => edit.id)).toEqual(["own"]);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("says why an outdated edit was refused, and keeps it in the list", async () => {
    spotEdits.reviewVerifiedSpotEdit.mockRejectedValue({ code: "functions/aborted" });
    const component = await open();
    await component.decide(component.items()[0], "approve");
    expect(snackBar.open).toHaveBeenCalledWith(
      expect.stringContaining("The Spot changed after this edit was written"),
      "Dismiss",
      expect.anything(),
    );
    expect(component.items()).toHaveLength(2);
    expect(component.actionInFlight()).toBeNull();
  });
});
