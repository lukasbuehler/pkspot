import { BehaviorSubject, Subject, of } from "rxjs";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { ComponentFixture, TestBed } from "@angular/core/testing";
import { Router, provideRouter } from "@angular/router";
import { ActivatedRoute } from "@angular/router";
import { signal } from "@angular/core";
import { MatSnackBar } from "@angular/material/snack-bar";
import { MatDialog } from "@angular/material/dialog";
import { provideNoopAnimations } from "@angular/platform-browser/animations";
import {
  CommunityLandingPageComponent,
  initialRegionOverrideRadiusKm,
} from "./community-landing-page.component";
import {
  CommunityLandingPageData,
  LandingPagesService,
} from "../../services/firebase/firestore/landing-pages.service";
import type { CommunityPickCategory } from "../../../db/schemas/CommunityPageSchema";
import { SpotPreviewData } from "../../../db/schemas/SpotPreviewData";
import { buildSpotDirectory } from "../../../scripts/CommunityDirectoryHelpers";
import { StorageService } from "../../services/firebase/storage.service";
import { MapsApiService } from "../../services/maps-api.service";
import { AuthenticationService } from "../../services/firebase/authentication.service";
import { SearchService } from "../../services/search.service";
import { CommunityEditsService } from "../../services/firebase/firestore/community-edits.service";
import { NotificationOptInService } from "../../services/notification-opt-in.service";
import { Event as PkEvent } from "../../../db/models/Event";

import { CommunityFollowsService } from "../../services/firebase/firestore/community-follows.service";
import { ShareCardService } from "../../services/share-card.service";

const communityData: CommunityLandingPageData = {
  communityKey: "country:ch",
  scope: "country",
  displayName: "Switzerland",
  preferredSlug: "switzerland",
  requestedSlug: "switzerland",
  canonicalPath: "/map/communities/switzerland",
  title: "Parkour in Switzerland | PK Spot Community",
  description: "Discover parkour spots in Switzerland.",
  imageUrl: "assets/banner_1200x630.png",
  hasCustomImage: false,
  country: { name: "Switzerland", slug: "switzerland" },
  breadcrumbs: [
    { name: "Map", path: "/map" },
    { name: "Switzerland", path: "/map/communities/switzerland" },
  ],
  totalSpotCount: 242,
  topRatedCount: 42,
  dryCount: 10,
  spots: [],
  communityPicks: [],
  topRatedSpots: [],
  drySpots: [],
  links: {},
  infoCards: [],
  resources: [],
  organisations: [],
  athletes: [],
  events: [],
  eventPreviews: [],
  communitiesHeading: "Communities in Switzerland",
  communities: [
    {
      id: "locality:ch:zh:zuerich",
      communityKey: "locality:ch:zh:zuerich",
      scope: "locality",
      displayName: "Zuerich",
      slug: "zuerich",
      canonicalPath: "/map/communities/zuerich",
      totalSpots: 140,
    },
  ],
};

describe("CommunityLandingPageComponent", () => {
  const follows = {
    isFollowing: vi.fn(), follow: vi.fn(), unfollow: vi.fn(),
  };
  const shareCards = { preparing: signal(false), share: vi.fn() };
  let fixture: ComponentFixture<CommunityLandingPageComponent>;
  let isAdmin: ReturnType<typeof signal<boolean>>;
  let authState$: BehaviorSubject<{ uid: string } | null>;
  let getCommunityPrivateInfoCards: ReturnType<typeof vi.fn>;
  let saveKnowledgeCards: ReturnType<typeof vi.fn>;
  let submitKnowledgeSuggestion: ReturnType<typeof vi.fn>;
  let maybePrompt: ReturnType<typeof vi.fn>;
  let getCommunityMergeAdminState: ReturnType<typeof vi.fn>;
  let mergeUnpublishedLocality: ReturnType<typeof vi.fn>;
  let unmergeUnpublishedLocality: ReturnType<typeof vi.fn>;
  let setCommunityRegionOverride: ReturnType<typeof vi.fn>;
  let removeCommunityRegionOverride: ReturnType<typeof vi.fn>;
  let getCommunityPage: ReturnType<typeof vi.fn>;
  let rebuildDone$: Subject<void>;
  let communityRebuildDone: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    follows.isFollowing.mockReset().mockResolvedValue(false);
    follows.follow.mockReset().mockResolvedValue(undefined);
    follows.unfollow.mockReset().mockResolvedValue(undefined);
    shareCards.share.mockReset().mockResolvedValue(undefined);
    isAdmin = signal(false);
    authState$ = new BehaviorSubject<{ uid: string } | null>(null);
    getCommunityPrivateInfoCards = vi.fn().mockResolvedValue([]);
    saveKnowledgeCards = vi.fn().mockResolvedValue("edit-1");
    submitKnowledgeSuggestion = vi.fn().mockResolvedValue("suggestion-1");
    maybePrompt = vi.fn().mockResolvedValue(undefined);
    getCommunityMergeAdminState = vi.fn().mockResolvedValue({
      candidates: [],
      mergedLocalities: [],
    });
    mergeUnpublishedLocality = vi.fn().mockResolvedValue(undefined);
    unmergeUnpublishedLocality = vi.fn().mockResolvedValue(undefined);
    setCommunityRegionOverride = vi.fn().mockResolvedValue({
      ok: true,
      addedLocalityCount: 2,
      removedLocalityCount: 0,
    });
    removeCommunityRegionOverride = vi.fn().mockResolvedValue({
      ok: true,
      addedLocalityCount: 0,
      removedLocalityCount: 2,
    });
    getCommunityPage = vi.fn().mockResolvedValue(null);
    rebuildDone$ = new Subject<void>();
    communityRebuildDone = vi.fn(() => rebuildDone$);
    await TestBed.configureTestingModule({
      imports: [CommunityLandingPageComponent],
      providers: [
        provideRouter([]),
        { provide: CommunityFollowsService, useValue: follows },
        { provide: ShareCardService, useValue: shareCards },
        provideNoopAnimations(),
        {
          provide: ActivatedRoute,
          useValue: {
            data: of({}),
            snapshot: { data: {} },
          },
        },
        {
          provide: StorageService,
          useValue: {},
        },
        {
          provide: MapsApiService,
          useValue: {
            isStreetViewPreviewEnabled: vi.fn(() => false),
            isStreetViewPreviewAllowedAtZoom: vi.fn(() => false),
            getCachedStreetViewPanoramaAvailability: vi.fn(() => null),
            getStaticStreetViewImageForLocation: vi.fn(() => ""),
            hasStreetViewPanoramaForLocation: vi.fn().mockResolvedValue(false),
          },
        },
        {
          provide: AuthenticationService,
          useValue: { user: { data: null }, isAdmin, authState$ },
        },
        {
          provide: LandingPagesService,
          useValue: {
            updateCommunityMergeInto: vi.fn(),
            getCommunityPrivateInfoCards,
            getCommunityMergeAdminState,
            mergeUnpublishedLocality,
            unmergeUnpublishedLocality,
            setCommunityRegionOverride,
            removeCommunityRegionOverride,
            getCommunityPage,
            communityRebuildDone,
          },
        },
        {
          provide: SearchService,
          useValue: { listCommunities: vi.fn().mockResolvedValue([]) },
        },
        {
          provide: CommunityEditsService,
          useValue: { submitKnowledgeSuggestion, saveKnowledgeCards },
        },
        {
          provide: NotificationOptInService,
          useValue: { maybePrompt },
        },
        {
          provide: MatSnackBar,
          useValue: { open: vi.fn() },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(CommunityLandingPageComponent);
  });

  afterEach(() => {
    TestBed.inject(MatDialog).closeAll();
    fixture.destroy();
  });

  it.each([true, false])("shares the canonical community with its document key (panel: %s)", async (panelMode) => {
    fixture.componentRef.setInput("communityDataInput", communityData);
    fixture.componentRef.setInput("panelMode", panelMode);
    fixture.detectChanges();
    const buttons = [...fixture.nativeElement.querySelectorAll("button")] as HTMLButtonElement[];
    // The panel header uses an icon-only button, so match its label too.
    buttons.find(button =>
      button.textContent?.includes("Share") || button.getAttribute("aria-label")?.includes("Share"),
    )!.click();
    await fixture.whenStable();
    expect(shareCards.share).toHaveBeenCalledWith(
      { kind: "community", id: "country:ch" },
      "https://pkspot.app/map/communities/switzerland",
      "Switzerland",
    );
  });

  it.each([true, false])("hides follow from signed-out users without reading follows (panel: %s)", async (panelMode) => {
    fixture.componentRef.setInput("communityDataInput", communityData);
    fixture.componentRef.setInput("panelMode", panelMode);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector("[aria-pressed]")).toBeNull();
    expect(fixture.nativeElement.textContent).not.toContain("Follow");
    expect(follows.isFollowing).not.toHaveBeenCalled();
  });

  it("loads, follows and unfollows a community through the existing service", async () => {
    authState$.next({ uid: "viewer" });
    fixture.componentRef.setInput("communityDataInput", communityData);
    fixture.detectChanges();
    await fixture.whenStable();
    await fixture.componentInstance.toggleFollow();
    expect(follows.follow).toHaveBeenCalledWith(expect.objectContaining({
      communityKey: "country:ch", canonicalPath: communityData.canonicalPath,
      displayName: "Switzerland", scope: "country",
    }));
    expect(fixture.componentInstance.following()).toBe(true);
    await fixture.componentInstance.toggleFollow();
    expect(follows.unfollow).toHaveBeenCalledWith("country:ch");
    expect(fixture.componentInstance.following()).toBe(false);
  });

  it("retries a failed status lookup without overwriting an existing follow", async () => {
    follows.isFollowing.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(true);
    authState$.next({ uid: "viewer" });
    fixture.componentRef.setInput("communityDataInput", communityData);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.componentInstance.followStatus.error()).toBeTruthy();
    await fixture.componentInstance.toggleFollow();
    await fixture.whenStable();
    expect(fixture.componentInstance.following()).toBe(true);
    expect(follows.follow).not.toHaveBeenCalled();
  });

  it("does not apply a pending follow to a newly opened community", async () => {
    let complete!: () => void;
    follows.follow.mockReturnValueOnce(new Promise<void>(resolve => { complete = resolve; }));
    authState$.next({ uid: "viewer" });
    fixture.componentRef.setInput("communityDataInput", communityData);
    fixture.detectChanges();
    await fixture.whenStable();
    const pending = fixture.componentInstance.toggleFollow();
    fixture.componentRef.setInput("communityDataInput", { ...communityData, communityKey: "country:au" });
    fixture.detectChanges();
    await fixture.whenStable();
    complete();
    await pending;
    expect(fixture.componentInstance.following()).toBe(false);
  });

  it.each([true, false])("uses only the localized place name in an h1 (panel: %s)", (panelMode) => {
    fixture.componentRef.setInput("communityDataInput", {
      ...communityData, displayName: "Prag", heading: "Parkour in Prag",
    });
    fixture.componentRef.setInput("panelMode", panelMode);
    fixture.detectChanges();
    const heading = fixture.nativeElement.querySelector("h1") as HTMLHeadingElement;
    expect(heading.textContent?.trim()).toBe("Prag");
  });

  it("emits child community paths from panel-mode links", () => {
    const openCommunityPath = vi.fn();
    fixture.componentRef.setInput("communityDataInput", communityData);
    fixture.componentRef.setInput("panelMode", true);
    fixture.componentInstance.openCommunityPath.subscribe(openCommunityPath);
    fixture.detectChanges();

    const link = fixture.nativeElement.querySelector(
      ".community-row"
    ) as HTMLAnchorElement;
    expect(link.tagName).toBe("A");
    expect(link.getAttribute("href")).toBe("/map/communities/zuerich");

    link.click();

    expect(openCommunityPath).toHaveBeenCalledWith("/map/communities/zuerich");
  });

  it("navigates to child communities from the full community page", () => {
    const openCommunityPath = vi.fn();
    fixture.componentRef.setInput("communityDataInput", communityData);
    fixture.componentRef.setInput("panelMode", false);
    fixture.componentInstance.openCommunityPath.subscribe(openCommunityPath);
    fixture.detectChanges();

    const link = fixture.nativeElement.querySelector(
      ".community-row"
    ) as HTMLAnchorElement;
    expect(link.tagName).toBe("A");
    expect(link.getAttribute("href")).toBe("/map/communities/zuerich");

    const navigate = vi.spyOn(TestBed.inject(Router), "navigateByUrl").mockResolvedValue(true);
    link.click();
    expect(navigate).toHaveBeenCalledWith("/map/communities/zuerich");
    expect(openCommunityPath).not.toHaveBeenCalled();
  });

  it("emits clicked featured spots in panel mode", () => {
    const selectSpot = vi.fn();
    const spot: SpotPreviewData = {
      id: "spot-1",
      slug: "spot-one",
      name: "Spot One",
      locality: "Zuerich",
      imageSrc: "/assets/spot_placeholder.png",
      isIconic: false,
    };
    fixture.componentRef.setInput("communityDataInput", {
      ...communityData,
      spots: [spot],
    });
    fixture.componentRef.setInput("panelMode", true);
    fixture.componentInstance.selectSpot.subscribe(selectSpot);
    fixture.detectChanges();

    const card = fixture.nativeElement.querySelector(
      "app-spot-preview-card"
    ) as HTMLElement;
    card.click();

    expect(selectSpot).toHaveBeenCalledWith(spot);
  });

  it("shows unrated community spots instead of an empty-state message", () => {
    const spot: SpotPreviewData = {
      id: "spot-1",
      slug: "spot-one",
      name: "Spot One",
      locality: "Zuerich",
      imageSrc: "/assets/spot_placeholder.png",
      isIconic: false,
    };
    fixture.componentRef.setInput("communityDataInput", {
      ...communityData,
      topRatedCount: 0,
      topRatedSpots: [],
      spots: [spot],
    });
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain("Spots");
    expect(
      fixture.nativeElement.querySelector("app-spot-preview-card"),
    ).not.toBeNull();
  });

  it("renders generated community pick sections before legacy spot lists", () => {
    const spot: SpotPreviewData = {
      id: "spot-1",
      slug: "spot-one",
      name: "Spot One",
      locality: "Zuerich",
      imageSrc: "/assets/spot_placeholder.png",
      isIconic: true,
      rating: 9,
    };
    fixture.componentRef.setInput("communityDataInput", {
      ...communityData,
      spots: [],
      topRatedSpots: [],
      communityPicks: [
        {
          category: "standout",
          title: "Standout Spots",
          spots: [spot],
        },
      ],
    });
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain("Standout Spots");
    const headings = [
      ...fixture.nativeElement.querySelectorAll("h2"),
    ].map((heading: HTMLElement) => heading.textContent?.trim() ?? "");
    expect(headings).toContain("Standout Spots");
    expect(headings).not.toContain("Dry Spots");
    expect(
      fixture.nativeElement.querySelector("app-spot-preview-card"),
    ).not.toBeNull();
  });

  it("hides expired event previews even when the cached community page is stale", () => {
    const past = { id: "past", isPast: () => true } as PkEvent;
    const upcoming = { id: "upcoming", isPast: () => false } as PkEvent;
    fixture.componentRef.setInput("communityDataInput", {
      ...communityData,
      eventPreviews: [past, upcoming],
    });

    expect(fixture.componentInstance.communityEvents()).toEqual([upcoming]);
    expect(fixture.componentInstance.visibleEvents()).toEqual([upcoming]);
    expect(fixture.componentInstance.hasMoreEvents()).toBe(false);
  });

  it("uses shared map priority for cached community Spot picks", () => {
    const offLimitsIconic: SpotPreviewData = {
      id: "rocketman",
      name: "Rocketman",
      locality: "Basel",
      imageSrc: "/rocketman.jpg",
      isIconic: true,
      access: "off-limits",
      rating: 2.5,
    };
    const higherRatedPublic: SpotPreviewData = {
      id: "overground",
      name: "OVERGROUND",
      locality: "Basel",
      imageSrc: "/overground.jpg",
      isIconic: false,
      access: "public",
      rating: 4.7,
    };
    fixture.componentRef.setInput("communityDataInput", {
      ...communityData,
      communityPicks: [
        {
          category: "standout",
          title: "Standout Spots",
          spots: [offLimitsIconic, higherRatedPublic],
        },
      ],
    });

    expect(
      fixture.componentInstance.communityPickSections()[0]?.spots.map(
        (spot) => spot.id,
      ),
    ).toEqual(["overground", "rocketman"]);
  });

  describe("sections", () => {
    const spot = (id: string): SpotPreviewData => ({
      id: id as SpotPreviewData["id"],
      slug: id,
      name: id,
      locality: "Zuerich",
      imageSrc: "",
      isIconic: false,
    });
    const pick = (category: CommunityPickCategory, ...ids: string[]) => ({
      category,
      title: category,
      spots: ids.map(spot),
    });
    const list = buildSpotDirectory(
      Array.from({ length: 101 }, (_, index) => ({ id: `s${index}`, name: `Spot ${index}` })),
    );
    const show = (data: Partial<CommunityLandingPageData>) => {
      fixture.componentRef.setInput("panelMode", true);
      fixture.componentRef.setInput("communityDataInput", { ...communityData, ...data });
      fixture.detectChanges();
    };
    const headings = () =>
      [...fixture.nativeElement.querySelectorAll("h2")].map((heading: HTMLElement) =>
        heading.textContent!.trim(),
      );

    it("come in the order of what people look for, and only where there is something", () => {
      show({
        allSpotsHeading: "All Spots in Switzerland",
        directory: list[0],
        placeCounts: { gyms: 15, parks: 1 },
        places: { gyms: [spot("gym")], parks: [spot("park")], indoor: [] },
        communityPicks: [
          pick("standout", "best"),
          pick("parkour", "gym", "park"),
          pick("summer", "pool"),
        ],
      });

      expect(headings()).toEqual([
        "standout",
        "Parkour gyms",
        "Parkour parks",
        "summer",
        "All Spots in Switzerland",
        "Communities in Switzerland",
      ]);
      expect(
        [...fixture.nativeElement.querySelectorAll(".section-count")].map(
          (count: HTMLElement) => count.textContent,
        ),
      ).toEqual(["1 of 15"]);
      expect(fixture.nativeElement.querySelectorAll(".spots a")).toHaveLength(100);
    });

    it("show the old section for parks on pages from before 1.3.4", () => {
      show({ communityPicks: [pick("parkour", "park")] });

      expect(headings()).toEqual(["parkour", "Communities in Switzerland"]);
    });

    it("leave only the list on its later pages", () => {
      const openCommunityPath = vi.fn();
      const selectSpot = vi.fn();
      fixture.componentInstance.openCommunityPath.subscribe(openCommunityPath);
      fixture.componentInstance.selectSpot.subscribe(selectSpot);
      show({
        allSpotsHeading: "All Spots in Switzerland",
        intro: "There are 101 parkour Spots.",
        description: "Page 2 of 2.",
        directory: list[1],
        pagePath: "/map/communities/switzerland/page/2",
        communityPicks: [pick("standout", "best")],
      });
      const click = (selector: string) =>
        (fixture.nativeElement.querySelector(selector) as HTMLElement).click();

      expect(headings()).toEqual(["All Spots in Switzerland"]);
      expect(fixture.nativeElement.textContent).toContain("Page 2 of 2.");
      expect(fixture.nativeElement.textContent).not.toContain("There are 101");

      click('a[href="/map/communities/switzerland"]');
      expect(openCommunityPath).toHaveBeenLastCalledWith("/map/communities/switzerland");
      click("a[rel=prev]");
      expect(openCommunityPath).toHaveBeenCalledTimes(2);
      click(".spots a");
      expect(selectSpot).toHaveBeenCalledWith(
        expect.objectContaining({ id: "s100", name: "Spot 100", locality: "Switzerland" }),
      );
    });

    it("keep the links to all communities on the page, the smaller ones in a panel", () => {
      const communities = (count: number) =>
        Array.from({ length: count }, (_, index) => ({
          ...communityData.communities[0],
          communityKey: `c${index}`,
          canonicalPath: `/map/communities/c${index}`,
        }));
      const count = (selector: string) =>
        fixture.nativeElement.querySelectorAll(`${selector} .community-row`).length;

      show({ communities: communities(8) });
      expect(count("app-map-community-list")).toBe(8);
      expect(count(".more-communities")).toBe(0);

      show({ communities: communities(44) });
      expect(count("app-map-community-list")).toBe(44);
      expect(count(".more-communities")).toBe(38);
    });
  });

  it("shows group chat cards without invite links while signed out", () => {
    fixture.componentRef.setInput("communityDataInput", {
      ...communityData,
      infoCards: [
        {
          id: "tuesday-jam",
          title: { en: "Jams every Tuesday evening" },
          body: { en: "Locations are announced in the WhatsApp group." },
          category: "jams",
          priority: 2,
          cta: {
            label: { en: "View event" },
            target: "event",
            eventId: "zurich-tuesday-jam",
          },
        },
        {
          id: "chat",
          title: { en: "WhatsApp group chat" },
          category: "chat",
          priority: 1,
          ctaVisibility: "signed-in",
        },
        {
          id: "unsafe",
          title: { en: "Unsafe Link" },
          cta: {
            label: { en: "Open" },
            target: "url",
            url: "javascript:alert(1)",
          },
        },
        {
          id: "hidden",
          title: { en: "Hidden Card" },
          visibility: "hidden",
        },
      ],
    });
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent;
    expect(text).toContain("Local Knowledge");
    expect(text).toContain("Jams every Tuesday evening");
    expect(text).toContain("WhatsApp group chat");
    expect(text).not.toContain("Hidden Card");

    const links = [
      ...fixture.nativeElement.querySelectorAll(".local-info-actions a"),
    ] as HTMLAnchorElement[];
    expect(links.map((link) => link.textContent?.trim())).toEqual([
      "loginSign in to see link",
      "eventView event",
    ]);
    expect(links[0].getAttribute("href")).toBe(
      "/sign-in?returnUrl=%2Fmap%2Fcommunities%2Fswitzerland",
    );
    expect(links[1].getAttribute("href")).toBe("/events/zurich-tuesday-jam");
    expect(text).not.toContain("Unsafe LinkOpen");
    expect(fixture.nativeElement.innerHTML).not.toContain(
      "https://chat.whatsapp.com/example",
    );
  });

  it("renders disclosure copy as text instead of stringifying its view model", () => {
    fixture.componentRef.setInput("communityDataInput", {
      ...communityData,
      infoCards: [
        {
          id: "classes",
          title: { en: "Member training" },
          category: "classes",
          commercialDisclosure: "classes",
        },
      ],
    });
    fixture.detectChanges();

    const disclosure = fixture.nativeElement.querySelector(
      ".local-info-disclosure",
    ) as HTMLElement | null;
    expect(disclosure?.textContent).toContain("Classes and coaching");
    expect(disclosure?.textContent).not.toContain("[object Object]");
  });

  it("renders private group chat info cards for signed-in users", async () => {
    getCommunityPrivateInfoCards.mockResolvedValueOnce([
      {
        id: "chat",
        title: { en: "WhatsApp group chat" },
        category: "chat",
        priority: 1,
        cta: {
          label: { en: "Open WhatsApp" },
          target: "url",
          url: "https://chat.whatsapp.com/example",
        },
      },
    ]);
    authState$.next({ uid: "user-1" });
    fixture.componentRef.setInput("communityDataInput", {
      ...communityData,
      infoCards: [
        {
          id: "chat",
          title: { en: "WhatsApp group chat" },
          category: "chat",
          priority: 1,
          ctaVisibility: "signed-in",
        },
      ],
    });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const links = [
      ...fixture.nativeElement.querySelectorAll(".local-info-actions a"),
    ] as HTMLAnchorElement[];

    expect(getCommunityPrivateInfoCards).toHaveBeenCalledWith("country:ch");
    expect(fixture.nativeElement.textContent).toContain("WhatsApp group chat");
    expect(links.map((link) => link.textContent?.trim())).toEqual([
      "linkOpen WhatsApp",
    ]);
    expect(links[0].getAttribute("href")).toBe(
      "https://chat.whatsapp.com/example",
    );
  });

  it("keeps knowledge out of the collapsed map peek and restores it when opened", () => {
    fixture.componentRef.setInput("communityDataInput", {
      ...communityData,
      infoCards: [{ id: "chat", title: { en: "Local chat" }, category: "chat", priority: 1 }],
    });
    fixture.componentRef.setInput("panelMode", true);
    fixture.componentRef.setInput("openProgress", 0);
    fixture.detectChanges();
    const reveal = fixture.nativeElement.querySelector(".knowledge-reveal") as HTMLElement;
    const card = reveal.querySelector(".local-info-card");
    expect(reveal.style.gridTemplateRows).toBe("0fr");
    expect(reveal.hasAttribute("inert")).toBe(true);

    fixture.componentRef.setInput("openProgress", 0.5);
    fixture.detectChanges();
    expect(reveal.style.gridTemplateRows).toBe("0.5fr");
    expect(reveal.querySelector(".local-info-card")).toBe(card);
    expect(reveal.hasAttribute("inert")).toBe(false);

    fixture.componentRef.setInput("openProgress", 0);
    fixture.componentRef.setInput("panelMode", false);
    fixture.detectChanges();
    expect(reveal.style.gridTemplateRows).toBe("1fr");
    expect(reveal.hasAttribute("inert")).toBe(false);
    expect(reveal.textContent).toContain("Local chat");
  });

  it("shows the community knowledge contact CTA after chat cards", () => {
    fixture.componentRef.setInput("communityDataInput", {
      ...communityData,
      infoCards: [
        {
          id: "chat",
          title: { en: "WhatsApp group chat" },
          category: "chat",
          priority: 1,
        },
      ],
    });
    fixture.detectChanges();

    const cta = [
      ...fixture.nativeElement.querySelectorAll('a[href^="/contact"]'),
    ].find((link: HTMLAnchorElement) =>
      link.textContent?.includes("Share community info"),
    ) as HTMLAnchorElement | undefined;

    expect(fixture.nativeElement.textContent).toContain("WhatsApp group chat");
    expect(cta?.textContent).toContain("Share community info");
    expect(cta?.getAttribute("href")).toBe(
      "/contact?topic=general&source=%2Fmap%2Fcommunities%2Fswitzerland&community=Switzerland",
    );
  });

  it("shows the community knowledge contact CTA when there are no info cards", () => {
    fixture.componentRef.setInput("communityDataInput", {
      ...communityData,
      infoCards: [],
    });
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).not.toContain("Local Knowledge");
    expect(fixture.nativeElement.textContent).toContain("Know this community?");
    expect(fixture.nativeElement.textContent).not.toContain(
      "No knowledge cards yet.",
    );
    const cta = [
      ...fixture.nativeElement.querySelectorAll('a[href^="/contact"]'),
    ].find((link: HTMLAnchorElement) =>
      link.textContent?.includes("Share community info"),
    );
    expect(cta).toBeDefined();
  });

  it("opens the community knowledge editor from the empty-state admin CTA", async () => {
    isAdmin.set(true);
    fixture.componentRef.setInput("communityDataInput", {
      ...communityData,
      infoCards: [],
    });
    fixture.detectChanges();

    const addButton = [
      ...fixture.nativeElement.querySelectorAll("button"),
    ].find((button: HTMLButtonElement) =>
      button.textContent?.includes("Edit community cards"),
    ) as HTMLButtonElement | undefined;

    expect(addButton).toBeDefined();
    addButton?.click();
    fixture.detectChanges();

    const dialog = document.body.querySelector(".community-knowledge-dialog");
    expect(dialog?.textContent).toContain("Manage community cards");
    // The editor loads with the first edit, in a `@defer` block.
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(
        dialog?.querySelector("app-community-knowledge-editor"),
      ).not.toBeNull();
    });
    expect(dialog?.textContent).toContain("Start with one useful card");
    expect(dialog?.textContent).toContain("Danger zone");
    expect(dialog?.textContent).toContain(
      "Merge this community into another one",
    );
  });

  it("submits community card suggestions for signed-in non-admin users", async () => {
    authState$.next({ uid: "user-1" });
    fixture.componentRef.setInput("communityDataInput", {
      ...communityData,
      infoCards: [
        {
          id: "existing",
          title: { en: "Existing card" },
          category: "other",
        },
      ],
    });
    fixture.detectChanges();

    const suggestButton = [
      ...fixture.nativeElement.querySelectorAll("button"),
    ].find((button: HTMLButtonElement) =>
      button.textContent?.includes("Suggest community card"),
    ) as HTMLButtonElement | undefined;

    expect(suggestButton).toBeDefined();
    suggestButton?.click();
    fixture.detectChanges();

    const dialog = document.body.querySelector(".community-knowledge-dialog");
    expect(dialog?.textContent).toContain("Share local knowledge");
    // The editor loads with the first edit, in a `@defer` block.
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(dialog?.textContent).toContain(
        "A moderator will review your suggestion",
      );
    });

    await fixture.componentInstance.saveKnowledgeCards([
      {
        id: "suggested",
        title: { en: "Suggested card" },
        category: "jams",
      },
    ]);

    expect(submitKnowledgeSuggestion).toHaveBeenCalledWith({
      communityKey: "country:ch",
      communityDisplayName: "Switzerland",
      communityPath: "/map/communities/switzerland",
      card: {
        id: "suggested",
        title: { en: "Suggested card" },
        category: "jams",
      },
    });
    expect(saveKnowledgeCards).not.toHaveBeenCalled();
    expect(maybePrompt).toHaveBeenCalledWith("community_info_updates");
  });

  it("records admin knowledge changes through the community edit service", async () => {
    isAdmin.set(true);
    authState$.next({ uid: "admin-1" });
    fixture.componentRef.setInput("communityDataInput", communityData);
    await fixture.whenStable();
    const cards = [
      {
        id: "admin-card",
        title: { en: "Admin card" },
        category: "safety" as const,
      },
    ];

    await fixture.componentInstance.saveKnowledgeCards(cards);

    expect(saveKnowledgeCards).toHaveBeenCalledWith({
      communityKey: "country:ch",
      communityDisplayName: "Switzerland",
      communityPath: "/map/communities/switzerland",
      cards,
    });
    expect(submitKnowledgeSuggestion).not.toHaveBeenCalled();
  });

  it("loads target-side unpublished locality controls only for admins", async () => {
    const localityData: CommunityLandingPageData = {
      ...communityData,
      communityKey: "locality:dk:84:copenhagen",
      scope: "locality",
      displayName: "Copenhagen",
      preferredSlug: "copenhagen",
      requestedSlug: "copenhagen",
      canonicalPath: "/map/communities/copenhagen",
      country: { code: "DK", name: "Denmark", slug: "denmark" },
      locality: { name: "Copenhagen", slug: "copenhagen" },
      breadcrumbs: [
        { name: "Map", path: "/map" },
        { name: "Denmark", path: "/map/communities/denmark" },
        { name: "Copenhagen", path: "/map/communities/copenhagen" },
      ],
      communities: [],
    };
    getCommunityMergeAdminState.mockResolvedValue({
      candidates: [
        {
          communityKey: "locality:dk:84:frederiksberg",
          displayName: "Frederiksberg",
          geography: { countryCode: "DK", regionName: "Capital Region" },
          spotCount: 3,
        },
      ],
      mergedLocalities: [],
    });
    fixture.componentRef.setInput("communityDataInput", localityData);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector(".community-locality-merge-section")).toBeNull();

    isAdmin.set(true);
    fixture.componentInstance.startKnowledgeEdit();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(getCommunityMergeAdminState).toHaveBeenCalledWith(localityData.communityKey);
    expect(fixture.componentInstance.localityMergeCandidates()).toEqual([
      expect.objectContaining({ displayName: "Frederiksberg", spotCount: 3 }),
    ]);
    expect(document.body.textContent).toContain("Merge a locality into Copenhagen");
  });

  it("shows a retryable error when locality candidates cannot be loaded", async () => {
    const localityData: CommunityLandingPageData = {
      ...communityData,
      communityKey: "locality:dk:84:copenhagen",
      scope: "locality",
      displayName: "Copenhagen",
      preferredSlug: "copenhagen",
      requestedSlug: "copenhagen",
      canonicalPath: "/map/communities/copenhagen",
      country: { code: "DK", name: "Denmark", slug: "denmark" },
      locality: { name: "Copenhagen", slug: "copenhagen" },
      communities: [],
    };
    getCommunityMergeAdminState
      .mockResolvedValueOnce({ candidates: [], mergedLocalities: [] })
      .mockRejectedValueOnce(new Error("function not found"))
      .mockResolvedValueOnce({ candidates: [], mergedLocalities: [] });
    fixture.componentRef.setInput("communityDataInput", localityData);
    isAdmin.set(true);

    fixture.componentInstance.startKnowledgeEdit();
    await fixture.whenStable();
    await vi.waitFor(() =>
      expect(fixture.componentInstance.isLoadingLocalityMerges()).toBe(false),
    );
    fixture.componentInstance.cancelKnowledgeEdit();
    await fixture.whenStable();

    await fixture.componentInstance.loadLocalityMergeAdminState(true);
    await fixture.whenStable();
    expect(fixture.componentInstance.isLoadingLocalityMerges()).toBe(false);
    expect(fixture.componentInstance.localityMergeLoadFailed()).toBe(true);

    fixture.componentInstance.startKnowledgeEdit();
    await fixture.whenStable();

    await vi.waitFor(() =>
      expect(
        document.body.querySelector(".community-locality-merge-error"),
      ).not.toBeNull(),
    );
    const error = document.body.querySelector<HTMLElement>(
      ".community-locality-merge-error",
    );
    expect(error?.textContent ?? "").toContain("Could not load localities");
    expect(document.body.textContent).not.toContain(
      "No unmerged localities without community pages",
    );

    error?.querySelector<HTMLButtonElement>("button")?.click();
    await fixture.whenStable();

    await vi.waitFor(() => {
      expect(getCommunityMergeAdminState).toHaveBeenCalledTimes(3);
      expect(
        document.body.querySelector(".community-locality-merge-error"),
      ).toBeNull();
    });
  });

  it("previews and saves a region radius for a suburb-split city", async () => {
    const localityData: CommunityLandingPageData = {
      ...communityData,
      communityKey: "locality:au:nsw:sydney",
      scope: "locality",
      displayName: "Sydney",
      preferredSlug: "sydney",
      requestedSlug: "sydney",
      canonicalPath: "/map/communities/sydney",
      country: { code: "AU", name: "Australia", slug: "australia" },
      locality: { name: "Sydney", slug: "sydney" },
      communities: [],
    };
    const locality = (
      name: string,
      distanceKm: number,
      spotCount: number,
      status: "available" | "already_merged" | "has_page",
    ) => ({
      communityKey: `locality:au:nsw:${name.toLowerCase()}`,
      displayName: name,
      geography: { countryCode: "AU", regionCode: "NSW" },
      spotCount,
      distanceKm,
      status,
    });
    getCommunityMergeAdminState.mockResolvedValue({
      candidates: [],
      mergedLocalities: [],
      regionOverride: {
        regionName: "New South Wales",
        center: { lat: -33.87, lng: 151.21 },
        radiusKm: null,
        minRadiusKm: 1,
        maxRadiusKm: 200,
        localities: [
          locality("Parramatta", 19, 7, "already_merged"),
          locality("Cronulla", 25, 4, "available"),
          locality("Penrith", 48, 1, "available"),
          locality("Katoomba", 90, 5, "has_page"),
          locality("Newcastle", 117, 1, "available"),
        ],
      },
    });
    fixture.componentRef.setInput("communityDataInput", localityData);
    isAdmin.set(true);
    // The knowledge dialog template is a view child, so render once first.
    fixture.detectChanges();

    fixture.componentInstance.startKnowledgeEdit();
    await vi.waitFor(() =>
      expect(fixture.componentInstance.regionOverride()).not.toBeNull(),
    );
    expect(fixture.componentInstance.regionOverridePreview()).toEqual(
      expect.objectContaining({
        radiusKm: 30,
        joiningLocalityCount: 1,
        joiningSpotCount: 4,
        outsideSpotCount: 2,
        keepPageNames: "",
      }),
    );

    fixture.componentInstance.regionOverrideRadiusKm.set(100);
    expect(fixture.componentInstance.regionOverridePreview()).toEqual(
      expect.objectContaining({
        joiningLocalityCount: 2,
        joiningSpotCount: 5,
        keepPageNames: "Katoomba",
      }),
    );
    fixture.detectChanges();
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(
        "Include nearby localities from New South Wales",
      ),
    );
    expect(document.body.textContent).toContain("Keep their own page: Katoomba");

    fixture.componentInstance.regionOverrideRadiusKm.set(60);
    await fixture.componentInstance.saveRegionOverride();
    expect(setCommunityRegionOverride).toHaveBeenCalledWith(
      localityData.communityKey,
      60,
    );
  });

  it("does not save an out-of-range region radius", async () => {
    fixture.componentRef.setInput("communityDataInput", {
      ...communityData,
      communityKey: "locality:au:nsw:sydney",
      scope: "locality",
      displayName: "Sydney",
    });
    isAdmin.set(true);
    fixture.componentInstance.regionOverride.set({
      regionName: "New South Wales",
      center: { lat: -33.87, lng: 151.21 },
      radiusKm: 60,
      minRadiusKm: 1,
      maxRadiusKm: 200,
      localities: [],
    });
    for (const radiusKm of [0, 500, 60, null]) {
      fixture.componentInstance.regionOverrideRadiusKm.set(radiusKm);
      expect(fixture.componentInstance.canSaveRegionOverride()).toBe(false);
      await fixture.componentInstance.saveRegionOverride();
    }
    expect(setCommunityRegionOverride).not.toHaveBeenCalled();

    await fixture.componentInstance.removeRegionOverride();
    expect(removeCommunityRegionOverride).toHaveBeenCalledWith(
      "locality:au:nsw:sydney",
    );
  });

  it("answers a radius change at once and follows the page rebuild", async () => {
    fixture.componentRef.setInput("communityDataInput", {
      ...communityData,
      communityKey: "locality:au:nsw:sydney",
      scope: "locality",
      displayName: "Sydney",
    });
    isAdmin.set(true);
    removeCommunityRegionOverride.mockResolvedValue({
      ok: true,
      addedLocalityCount: 0,
      removedLocalityCount: 2,
      rebuildSeq: 7,
    });

    await fixture.componentInstance.removeRegionOverride();

    expect(fixture.componentInstance.isSavingRegionOverride()).toBe(false);
    expect(fixture.componentInstance.isRebuildingCommunityPages()).toBe(true);
    expect(communityRebuildDone).toHaveBeenCalledWith(7);
    rebuildDone$.next();
    expect(fixture.componentInstance.isRebuildingCommunityPages()).toBe(false);
  });

  it("confirms and saves a target-side locality merge", async () => {
    const localityData: CommunityLandingPageData = {
      ...communityData,
      communityKey: "locality:dk:84:copenhagen",
      scope: "locality",
      displayName: "Copenhagen",
      preferredSlug: "copenhagen",
      requestedSlug: "copenhagen",
      canonicalPath: "/map/communities/copenhagen",
      country: { code: "DK", name: "Denmark", slug: "denmark" },
      locality: { name: "Copenhagen", slug: "copenhagen" },
      communities: [],
    };
    const candidate = {
      communityKey: "locality:dk:84:frederiksberg",
      displayName: "Frederiksberg",
      geography: { countryCode: "DK" },
      spotCount: 3,
    };
    const dialog = (
      fixture.componentInstance as unknown as { _dialog: MatDialog }
    )._dialog;
    vi.spyOn(dialog, "open").mockReturnValue({
      afterClosed: () => of(true),
    } as never);
    fixture.componentRef.setInput("communityDataInput", localityData);
    isAdmin.set(true);
    fixture.componentInstance.localityMergeCandidates.set([candidate]);
    fixture.componentInstance.selectedLocalityMergeKey.set(candidate.communityKey);
    fixture.detectChanges();

    expect(fixture.componentInstance.canEditKnowledge()).toBe(true);
    expect(fixture.componentInstance.selectedLocalityMerge()).toEqual(candidate);
    fixture.componentInstance.confirmMergeUnpublishedLocality();
    expect(dialog.open).toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(mergeUnpublishedLocality).toHaveBeenCalledWith(
        candidate.communityKey,
        localityData.communityKey,
      ),
    );
  });
});

describe("initialRegionOverrideRadiusKm", () => {
  const override = {
    regionName: "Victoria",
    center: { lat: -37.81, lng: 144.96 },
    radiusKm: null,
    minRadiusKm: 1,
    maxRadiusKm: 200,
    localities: [],
  };

  it("keeps a saved radius", () => {
    expect(
      initialRegionOverrideRadiusKm({ ...override, radiusKm: 12, circleRadiusKm: 42.7 }),
    ).toBe(12);
  });

  it("starts at the community circle when no radius is saved", () => {
    expect(initialRegionOverrideRadiusKm({ ...override, circleRadiusKm: 42.7 })).toBe(43);
    expect(initialRegionOverrideRadiusKm({ ...override, circleRadiusKm: 0.45 })).toBe(1);
    expect(initialRegionOverrideRadiusKm({ ...override, circleRadiusKm: 905 })).toBe(200);
  });

  it("falls back to 30 km without a circle or from older Functions", () => {
    expect(initialRegionOverrideRadiusKm(override)).toBe(30);
    expect(initialRegionOverrideRadiusKm(null)).toBe(30);
  });
});
