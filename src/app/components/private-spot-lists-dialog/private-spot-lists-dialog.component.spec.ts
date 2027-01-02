import { Component, input } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { MAT_DIALOG_DATA, MatDialogRef } from "@angular/material/dialog";
import { provideRouter } from "@angular/router";
import { describe, expect, it, vi } from "vitest";
import { SpotsService } from "../../services/firebase/firestore/spots.service";
import { SpotPreviewCardComponent } from "../spot-preview-card/spot-preview-card.component";
import {
  PrivateSpotListsDialogComponent,
  type PrivateSpotListsDialogData,
} from "./private-spot-lists-dialog.component";

@Component({ selector: "app-spot-preview-card", template: "{{ spotData()?.id }}" })
class CardStubComponent {
  readonly spotData = input<{ id: string } | null>(null);
  readonly layout = input("card");
  readonly clickable = input(false);
}

const ids = (count: number, prefix = "s") =>
  Array.from({ length: count }, (_, index) => `${prefix}${index + 1}`);

async function render(data: PrivateSpotListsDialogData) {
  const getSpotById = vi.fn((id: string) =>
    id === "gone" ? Promise.reject(new Error("gone")) : Promise.resolve({ id }),
  );
  TestBed.configureTestingModule({
    imports: [PrivateSpotListsDialogComponent],
    providers: [
      provideRouter([]),
      { provide: MAT_DIALOG_DATA, useValue: data },
      { provide: MatDialogRef, useValue: { close: vi.fn() } },
      { provide: SpotsService, useValue: { getSpotById } },
    ],
  }).overrideComponent(PrivateSpotListsDialogComponent, {
    remove: { imports: [SpotPreviewCardComponent] },
    add: { imports: [CardStubComponent] },
  });
  const fixture = TestBed.createComponent(PrivateSpotListsDialogComponent);
  const element = fixture.nativeElement as HTMLElement;
  const settle = async () => {
    await fixture.whenStable();
    fixture.detectChanges();
  };
  await settle();
  return {
    settle,
    getSpotById,
    element,
    shown: () =>
      [...element.querySelectorAll("app-spot-preview-card")].map((card) => card.textContent!.trim()),
    more: () => element.querySelector<HTMLButtonElement>("button.more"),
    component: fixture.componentInstance,
  };
}

describe("PrivateSpotListsDialogComponent", () => {
  it("lists the newest Spots first, once each, and adds the next page below", async () => {
    const view = await render({ savedSpotIds: [...ids(14), "s3"], visitedSpotIds: [] });

    expect(view.shown()).toEqual(["s3", ...ids(14).reverse().filter((id) => id !== "s3").slice(0, 11)]);
    expect(view.element.querySelector(".tab-count")!.textContent).toBe("14");

    view.more()!.click();
    await view.settle();
    expect(view.shown()).toHaveLength(14);
    expect(view.more()).toBeNull();
  });

  it("loads the other list only when it is opened and leaves out deleted Spots", async () => {
    const view = await render({ savedSpotIds: ["s1"], visitedSpotIds: ["v1", "gone", "v2"] });
    expect(view.getSpotById).toHaveBeenCalledTimes(1);

    view.component.selectTab("visited");
    await view.settle();
    expect(view.shown()).toEqual(["v2", "v1"]);

    view.component.selectTab("saved");
    view.component.selectTab("visited");
    await view.settle();
    expect(view.getSpotById).toHaveBeenCalledTimes(4);
  });

  it("opens the list it was asked for and says when it is empty", async () => {
    const view = await render({ savedSpotIds: ["s1"], visitedSpotIds: [], initialTab: "visited" });

    expect(view.getSpotById).not.toHaveBeenCalled();
    expect(view.element.querySelector(".empty-state")!.textContent).toContain("not marked any spots as visited");
  });
});
