// @vitest-environment node
import { describe, expect, it } from "vitest";
import { Spot } from "../../../db/models/Spot";
import { SpotChallenge } from "../../../db/models/SpotChallenge";
import { PoiData } from "../../../db/models/PoiData";
import { getMapPanelView, isAnnouncedEvent, isAnnouncedSpot, MapPanelViewState } from "./map-panel-view.model";

const spot = {
  name: () => "Josefhalle",
} as Spot;

const baseState = (): MapPanelViewState => ({
  poi: null,
  spot: null,
  pendingSpot: null,
  selectedChallenge: null,
  showAllChallenges: false,
  showSpotEditHistory: false,
  event: null,
  pendingEvent: null,
  community: null,
  pendingCommunity: null,
});

describe("getMapPanelView", () => {
  it("falls back to the object list when no routed or preview panel is active", () => {
    expect(getMapPanelView(baseState()).kind).toBe("objects");
  });

  it("keeps a new Spot in the stepper above every other panel", () => {
    const state = baseState();
    const draft = {} as Spot;
    state.poi = { name: "Water fountain" } as PoiData;
    state.spot = spot;
    state.spotStepper = { draft, saved: spot };

    expect(getMapPanelView(state)).toEqual({
      kind: "spot-stepper",
      draft,
      saved: spot,
    });
  });

  it("prioritizes point-of-interest panels above spot previews", () => {
    const state = baseState();
    state.poi = { name: "Water fountain" } as PoiData;
    state.pendingSpot = { id: "spot-1", name: "Josefhalle" };

    expect(getMapPanelView(state).kind).toBe("poi");
  });

  it("routes plain selected spots to the spot details panel", () => {
    const state = baseState();
    state.spot = spot;

    expect(getMapPanelView(state)).toMatchObject({
      kind: "spot-details",
      spot,
    });
  });

  it("routes spot challenge and edit subviews before event or community panels", () => {
    const challengeState = baseState();
    challengeState.spot = spot;
    challengeState.selectedChallenge = {} as SpotChallenge;
    challengeState.event = {} as never;

    expect(getMapPanelView(challengeState)).toMatchObject({
      kind: "spot-challenges",
      spotName: "Josefhalle",
    });

    const editState = baseState();
    editState.spot = spot;
    editState.showSpotEditHistory = true;
    editState.pendingEvent = { idOrSlug: "event-1" };

    expect(getMapPanelView(editState)).toMatchObject({
      kind: "spot-edits",
      spotName: "Josefhalle",
    });
  });
});

describe("isAnnouncedSpot", () => {
  const loaded = { id: "abc123", slug: "josefhalle" };

  it("recognises a Spot that was opened by its slug once it has loaded", () => {
    expect(isAnnouncedSpot({ id: "josefhalle", slug: "josefhalle" }, loaded)).toBe(true);
    expect(isAnnouncedSpot({ id: "josefhalle" }, loaded)).toBe(true);
    expect(isAnnouncedSpot({ id: "abc123" }, loaded)).toBe(true);
  });

  it("treats any other Spot as a new selection", () => {
    expect(isAnnouncedSpot(null, loaded)).toBe(false);
    expect(isAnnouncedSpot({ id: "other", slug: "other" }, loaded)).toBe(false);
    expect(isAnnouncedSpot({ id: "other" }, { id: "abc123", slug: null })).toBe(false);
  });
});

describe("isAnnouncedEvent", () => {
  const loaded = { id: "abc123", slug: "city-jam" };

  it("recognises an event by the slug or ID its address names", () => {
    expect(isAnnouncedEvent({ idOrSlug: "city-jam" }, loaded)).toBe(true);
    expect(isAnnouncedEvent({ idOrSlug: "abc123" }, loaded)).toBe(true);
  });

  it("treats any other event as a new selection", () => {
    expect(isAnnouncedEvent(null, loaded)).toBe(false);
    expect(isAnnouncedEvent({ idOrSlug: "other" }, loaded)).toBe(false);
  });
});
