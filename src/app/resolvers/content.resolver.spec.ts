import { readFileSync } from "node:fs";
import { join } from "node:path";
import { RESPONSE_INIT } from "@angular/core";
import { SpotLoadError } from "../../db/models/SpotLoadError";
import { DOCUMENT } from "@angular/common";
import { TestBed } from "@angular/core/testing";
import { LOCALE_ID, PLATFORM_ID } from "@angular/core";
import { Meta, Title } from "@angular/platform-browser";
import {
  ActivatedRouteSnapshot,
  RedirectCommand,
  Router,
  UrlTree,
  convertToParamMap,
} from "@angular/router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { contentResolver, determineContentType } from "./content.resolver";
import { MetaTagService } from "../services/meta-tag.service";
import { SpotsService } from "../services/firebase/firestore/spots.service";
import { SpotChallengesService } from "../services/firebase/firestore/spot-challenges.service";
import { SlugsService } from "../services/firebase/firestore/slugs.service";
import { UsersService } from "../services/firebase/firestore/users.service";
import { ConsentService } from "../services/consent.service";
import { InitialSpotSnapshotService } from "../services/initial-spot-snapshot.service";
import { EventPageDataService } from "../services/event-page/event-page-data.service";
import { Spot } from "../../db/models/Spot";
import { MediaType } from "../../db/models/Interfaces";
import { User } from "../../db/models/User";
import type { UserSchema } from "../../db/schemas/UserSchema";
import { SpotId } from "../../db/schemas/SpotSchema";

const DEFAULT_SOCIAL_IMAGE =
  "https://pkspot.app/en/assets/banner_1200x630.png";

const createDocumentMetaMock = (doc: Document) => ({
  updateTag: vi.fn(
    (definition: {
      name?: string;
      property?: string;
      content?: string;
    }): HTMLMetaElement => {
      const selector = definition.name
        ? `meta[name="${definition.name}"]`
        : `meta[property="${definition.property}"]`;
      let element = doc.head.querySelector(selector) as HTMLMetaElement | null;

      if (!element) {
        element = doc.createElement("meta");
        if (definition.name) {
          element.setAttribute("name", definition.name);
        }
        if (definition.property) {
          element.setAttribute("property", definition.property);
        }
        doc.head.appendChild(element);
      }

      element.setAttribute("content", definition.content ?? "");
      return element;
    }
  ),
});

const createTitleMock = () => ({
  setTitle: vi.fn(),
});

const createRouteSnapshot = (
  spotSlug: string,
  routePath: ":spot" | "spots/:spot" = "spots/:spot"
) => {
  const mapRoute = {
    routeConfig: { path: "map" },
    paramMap: convertToParamMap({}),
    parent: null,
    children: [] as any[],
  };

  const spotRoute = {
    routeConfig: { path: routePath },
    paramMap: convertToParamMap({ spot: spotSlug }),
    parent: mapRoute,
    children: [] as any[],
  };

  mapRoute.children = [spotRoute];

  return spotRoute;
};

const getMetaContent = (doc: Document, selector: string): string | null =>
  doc.head.querySelector(selector)?.getAttribute("content") ?? null;

const getLinkHref = (doc: Document, selector: string): string | null =>
  doc.head.querySelector(selector)?.getAttribute("href") ?? null;

const expectNoRawI18nMarkersInShareMeta = (doc: Document): void => {
  const selectors = [
    'meta[name="description"]',
    'meta[property="og:title"]',
    'meta[property="og:description"]',
    'meta[property="og:image"]',
    'meta[property="og:url"]',
    'meta[name="twitter:title"]',
    'meta[name="twitter:description"]',
    'meta[name="twitter:image"]',
  ];

  for (const selector of selectors) {
    const content = getMetaContent(doc, selector);
    expect(content, selector).toBeTruthy();
    expect(content, selector).not.toContain("@@");
  }
};

const buildImaxSpot = (): Spot =>
  new Spot(
    "spot-imax" as SpotId,
    {
      name: { en: "IMAX" },
      slug: "imax",
      description: {
        en: "Big concrete playground beside the cinema.",
      },
      location_raw: { lat: 51.5049, lng: -0.1138 },
      tile_coordinates: { z16: { x: 1, y: 1 } } as any,
      media: [
        {
          type: MediaType.Image,
          src: "https://images.example.com/imax-social-card.jpg",
          isInStorage: false,
          origin: "user",
        },
      ],
      rating: 4.6,
      num_reviews: 18,
      address: {
        locality: "London",
        country: {
          code: "GB",
          name: "United Kingdom",
        },
      },
      type: "urban landscape",
      access: "public",
      amenities: {},
    } as any,
    "en"
  );

describe("contentResolver", () => {
  let testDocument: Document;
  let metaMock: ReturnType<typeof createDocumentMetaMock>;
  let titleMock: ReturnType<typeof createTitleMock>;
  let spotsService: { getSpotById: ReturnType<typeof vi.fn> };
  let slugsService: { getSpotIdFromSpotSlug: ReturnType<typeof vi.fn> };
  let consentService: { hasConsent: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    testDocument = document.implementation.createHTMLDocument("PK Spot SSR");
    metaMock = createDocumentMetaMock(testDocument);
    titleMock = createTitleMock();
    spotsService = {
      getSpotById: vi.fn(),
    };
    slugsService = {
      getSpotIdFromSpotSlug: vi.fn(),
    };
    consentService = {
      hasConsent: vi.fn(() => true),
    };

    TestBed.configureTestingModule({
      providers: [
        MetaTagService,
        { provide: RESPONSE_INIT, useValue: null },
        { provide: DOCUMENT, useValue: testDocument },
        { provide: Meta, useValue: metaMock },
        { provide: Title, useValue: titleMock },
        { provide: LOCALE_ID, useValue: "en" },
        { provide: PLATFORM_ID, useValue: "server" },
        { provide: SpotsService, useValue: spotsService },
        { provide: SpotChallengesService, useValue: {} },
        { provide: SlugsService, useValue: slugsService },
        { provide: UsersService, useValue: {} },
        { provide: ConsentService, useValue: consentService },
      ],
    });
  });

  it.each([
    ["not_found", 404],
    ["missing_location", 503],
  ] as const)("returns a controlled %s fallback without an application error", async (reason, status) => {
    const response: ResponseInit = {};
    TestBed.overrideProvider(RESPONSE_INIT, { useValue: response });
    slugsService.getSpotIdFromSpotSlug.mockResolvedValue("unavailable-spot");
    spotsService.getSpotById.mockRejectedValue(new SpotLoadError("unavailable-spot", reason));
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const warnLog = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const result = await TestBed.runInInjectionContext(() => contentResolver(createRouteSnapshot("unavailable-spot") as ActivatedRouteSnapshot));
      expect(result).not.toHaveProperty("spot");
      expect(result.spotLoadFailed).toBe(true);
      expect(response.status).toBe(status);
      expect(getMetaContent(testDocument, 'meta[name="robots"]')).toBe("noindex,nofollow");
      expect(errorLog).not.toHaveBeenCalled();
    } finally {
      errorLog.mockRestore();
      warnLog.mockRestore();
    }
  });

  it("localizes every fallback title and description it sets", () => {
    const source = readFileSync(
      join(process.cwd(), "src/app/resolvers/content.resolver.ts"),
      "utf8",
    );
    // A plain string literal here renders English in every locale.
    expect(source).not.toMatch(/setStaticPageMetaTags\(\s*["'`]/);
    expect(source).not.toMatch(/setStaticPageMetaTags\([^;]*?,\s*["'][A-Z]/s);
  });

  it.each([
    ["", {}, "home"],
    ["map", {}, "map"],
    ["map/spots/:spot", { spot: "imax" }, "spot"],
    ["map/spots/:spot/edits", { spot: "imax" }, "spotEditHistory"],
    ["map/spots/:spot/c/:challenge", { spot: "imax", challenge: "kong" }, "challenge"],
    ["events", {}, "event"],
    ["events/:slug", { slug: "swissjam25" }, "event"],
    ["events/:slug/map", { slug: "swissjam25" }, "map"],
    ["profile", {}, "user"],
    ["u/:userID", { userID: "someone" }, "user"],
    ["about", {}, "static"],
    ["privacy-policy", {}, "static"],
    ["data-sources", {}, "static"],
    ["organizations/:slugOrId", { slugOrId: "club" }, "map"],
    ["moderation/activity", {}, "map"],
    // Substrings of another route name no longer match it.
    ["community-map-settings", {}, "map"],
    ["upcoming-events-feed", {}, "map"],
    ["menu/profile-help", {}, "map"],
  ] as const)("reads the route \"%s\" (params %o) as %s content", (path, params, expected) => {
    const route = {
      routeConfig: { path },
      paramMap: convertToParamMap(params),
      parent: null,
      children: [],
    } as unknown as ActivatedRouteSnapshot;

    expect(determineContentType(route)).toBe(expected);
  });

  describe("profile routes", () => {
    const profileRoute = (userID: string) =>
      ({
        routeConfig: { path: "u/:userID" },
        paramMap: convertToParamMap({ userID }),
        parent: null,
        children: [],
      }) as unknown as ActivatedRouteSnapshot;

    it("answers 404 and noindex for a missing or non-public profile", async () => {
      const response: ResponseInit = {};
      TestBed.overrideProvider(RESPONSE_INIT, { useValue: response });
      TestBed.overrideProvider(UsersService, {
        useValue: { getPublicUserProfileByIdOnce: vi.fn().mockResolvedValue(null) },
      });

      await TestBed.runInInjectionContext(() => contentResolver(profileRoute("nobody")));

      expect(response.status).toBe(404);
      expect(getMetaContent(testDocument, 'meta[name="robots"]')).toBe("noindex,nofollow");
    });

    it("keeps 200 and the profile's own metadata for a public profile", async () => {
      const response: ResponseInit = {};
      TestBed.overrideProvider(RESPONSE_INIT, { useValue: response });
      TestBed.overrideProvider(UsersService, {
        useValue: {
          getPublicUserProfileByIdOnce: vi.fn().mockResolvedValue(
            new User("public-user", { display_name: "Public Person" } as UserSchema),
          ),
        },
      });

      const result = await TestBed.runInInjectionContext(() =>
        contentResolver(profileRoute("public-user")),
      );

      expect(response.status).toBeUndefined();
      expect((result as { user?: User }).user?.uid).toBe("public-user");
      // Profiles stay out of the index by design, but links are followed.
      expect(getMetaContent(testDocument, 'meta[name="robots"]')).toBe("noindex,follow");
      expect(titleMock.setTitle).toHaveBeenCalledWith("Public Person | PK Spot");
      expect(getLinkHref(testDocument, 'link[rel="canonical"]')).toBe(
        "https://pkspot.app/en/u/public-user",
      );
    });

    it("answers 404 without a read for an ID that contains a slash", async () => {
      const response: ResponseInit = {};
      TestBed.overrideProvider(RESPONSE_INIT, { useValue: response });
      const read = vi.fn().mockRejectedValue(new Error("invalid path"));
      TestBed.overrideProvider(UsersService, { useValue: { getPublicUserProfileByIdOnce: read } });

      await TestBed.runInInjectionContext(() => contentResolver(profileRoute("a/b")));

      expect(read).not.toHaveBeenCalled();
      expect(response.status).toBe(404);
    });

    it("answers 503 and noindex when the profile read fails", async () => {
      const response: ResponseInit = {};
      TestBed.overrideProvider(RESPONSE_INIT, { useValue: response });
      TestBed.overrideProvider(UsersService, {
        useValue: {
          getPublicUserProfileByIdOnce: vi.fn().mockRejectedValue(new Error("offline")),
        },
      });
      const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        await TestBed.runInInjectionContext(() => contentResolver(profileRoute("someone")));
      } finally {
        errorLog.mockRestore();
      }

      expect(response.status).toBe(503);
      expect(getMetaContent(testDocument, 'meta[name="robots"]')).toBe("noindex,nofollow");
    });
  });

  it("keeps backend failures visible and does not misclassify them as missing Spots", async () => {
    const response: ResponseInit = {};
    TestBed.overrideProvider(RESPONSE_INIT, { useValue: response });
    const failure = new Error("Firestore unavailable");
    spotsService.getSpotById.mockRejectedValue(failure);
    slugsService.getSpotIdFromSpotSlug.mockResolvedValue("spot");
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await TestBed.runInInjectionContext(() => contentResolver(createRouteSnapshot("spot") as ActivatedRouteSnapshot));
      expect(response.status).toBe(500);
      expect(errorLog).toHaveBeenCalledWith("Error resolving spot content:", failure);
    } finally {
      errorLog.mockRestore();
    }
  });

  describe("in the browser after server rendering", () => {
    const serverCanonical = "https://pkspot.app/de/map/spots/rwi";
    const serverRobots = "index,follow";

    beforeEach(() => {
      TestBed.overrideProvider(PLATFORM_ID, { useValue: "browser" });
      const canonical = testDocument.createElement("link");
      canonical.rel = "canonical";
      canonical.href = serverCanonical;
      testDocument.head.appendChild(canonical);
      const robots = testDocument.createElement("meta");
      robots.setAttribute("name", "robots");
      robots.setAttribute("content", serverRobots);
      testDocument.head.appendChild(robots);
    });

    it("keeps the Spot canonical when crawlers render without consent", async () => {
      consentService.hasConsent.mockReturnValue(false);
      const warnLog = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        await TestBed.runInInjectionContext(() =>
          contentResolver(createRouteSnapshot("rwi") as ActivatedRouteSnapshot),
        );
        expect(getLinkHref(testDocument, 'link[rel="canonical"]')).toBe(serverCanonical);
        expect(spotsService.getSpotById).not.toHaveBeenCalled();
      } finally {
        warnLog.mockRestore();
      }
    });

    it("does not noindex a server-rendered Spot when the browser load fails", async () => {
      slugsService.getSpotIdFromSpotSlug.mockResolvedValue("spot-rwi");
      spotsService.getSpotById.mockRejectedValue(new Error("Firestore unavailable"));
      const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        await TestBed.runInInjectionContext(() =>
          contentResolver(createRouteSnapshot("rwi") as ActivatedRouteSnapshot),
        );
        expect(getLinkHref(testDocument, 'link[rel="canonical"]')).toBe(serverCanonical);
        expect(getMetaContent(testDocument, 'meta[name="robots"]')).toBe(serverRobots);
      } finally {
        errorLog.mockRestore();
      }
    });
  });

  it("hydrates public Spot content before consent without fetching Firebase or resolving the slug again", async () => {
    const spot = buildImaxSpot();
    TestBed.overrideProvider(PLATFORM_ID, { useValue: "browser" });
    TestBed.overrideProvider(InitialSpotSnapshotService, {
      useValue: { read: vi.fn().mockReturnValue(spot) },
    });
    consentService.hasConsent.mockReturnValue(false);
    const result = await TestBed.runInInjectionContext(() =>
      contentResolver(createRouteSnapshot("imax") as ActivatedRouteSnapshot),
    );
    expect(result.spot).toBe(spot);
    expect(spotsService.getSpotById).not.toHaveBeenCalled();
    expect(slugsService.getSpotIdFromSpotSlug).not.toHaveBeenCalled();
    expect(getLinkHref(testDocument, 'link[rel="canonical"]')).toBe("https://pkspot.app/en/map/spots/imax");
    expect(titleMock.setTitle).toHaveBeenCalledWith("IMAX: Parkour Spot in London | PK Spot");
  });

  it("should render spot-specific SSR social tags for the imax route", async () => {
    const imaxSpot = buildImaxSpot();
    const route = createRouteSnapshot("imax");

    slugsService.getSpotIdFromSpotSlug.mockResolvedValue("spot-imax");
    spotsService.getSpotById.mockResolvedValue(imaxSpot);

    const result = await TestBed.runInInjectionContext(() =>
      contentResolver(route as any)
    );

    expect(result.spot).toBe(imaxSpot);
    expect(slugsService.getSpotIdFromSpotSlug).toHaveBeenCalledWith("imax");
    expect(spotsService.getSpotById).toHaveBeenCalledWith("spot-imax", "en", "imax");
    expect(titleMock.setTitle).toHaveBeenCalledWith("IMAX: Parkour Spot in London | PK Spot");

    expect(getMetaContent(testDocument, 'meta[property="og:title"]')).toBe(
      "IMAX: Parkour Spot in London | PK Spot"
    );
    expect(getMetaContent(testDocument, 'meta[name="twitter:title"]')).toBe(
      "IMAX: Parkour Spot in London | PK Spot"
    );

    const image = getMetaContent(testDocument, 'meta[property="og:image"]');
    expect(image).toBe("https://images.example.com/imax-social-card.jpg");
    expect(image).not.toBe(DEFAULT_SOCIAL_IMAGE);
    expect(getMetaContent(testDocument, 'meta[name="twitter:image"]')).toBe(
      "https://images.example.com/imax-social-card.jpg"
    );

    const description = getMetaContent(
      testDocument,
      'meta[name="description"]'
    );
    expect(description).toContain("Parkour Spot in London.");
    expect(description).toContain("Rated 4.6 out of 5.");
    expect(description).not.toContain("Big concrete playground beside the cinema.");
    expect(description).not.toContain(
      "Discover photos, details, and training info."
    );

    expect(
      getMetaContent(testDocument, 'meta[property="og:description"]')
    ).toBe(description);
    expect(
      getMetaContent(testDocument, 'meta[name="twitter:description"]')
    ).toBe(description);
    expect(
      getMetaContent(testDocument, 'meta[property="og:url"]')
    ).toBe("https://pkspot.app/en/map/spots/imax");
    expectNoRawI18nMarkersInShareMeta(testDocument);

    const canonicalLink = testDocument.head.querySelector(
      'link[rel="canonical"]'
    );
    expect(canonicalLink?.getAttribute("href")).toBe(
      "https://pkspot.app/en/map/spots/imax"
    );
    expect(
      getLinkHref(testDocument, 'link[rel="alternate"][hreflang="en"]')
    ).toBe("https://pkspot.app/en/map/spots/imax");
    expect(
      getLinkHref(testDocument, 'link[rel="alternate"][hreflang="de"]')
    ).toBe("https://pkspot.app/de/map/spots/imax");
    expect(
      getLinkHref(testDocument, 'link[rel="alternate"][hreflang="de-CH"]')
    ).toBeNull();
    expect(
      getLinkHref(testDocument, 'link[rel="alternate"][hreflang="x-default"]')
    ).toBe("https://pkspot.app/en/map/spots/imax");
  });

  describe("permanent redirects from alternate Spot URLs", () => {
    const routerUrl = (command: unknown): string =>
      TestBed.inject(Router).serializeUrl(
        (command as RedirectCommand).redirectTo as UrlTree,
      );

    it.each([
      ["a Spot ID", "spot-imax", "spots/:spot", "/map/spots/imax"],
      ["an outdated slug", "imax-old", "spots/:spot", "/map/spots/imax"],
    ] as const)("redirects %s to the current slug with 301", async (_label, requested, path, expected) => {
      const response: ResponseInit = {};
      TestBed.overrideProvider(RESPONSE_INIT, { useValue: response });
      slugsService.getSpotIdFromSpotSlug.mockResolvedValue("spot-imax");
      spotsService.getSpotById.mockResolvedValue(buildImaxSpot());

      const result = await TestBed.runInInjectionContext(() =>
        contentResolver(createRouteSnapshot(requested, path) as any),
      );

      expect(result).toBeInstanceOf(RedirectCommand);
      expect(routerUrl(result)).toBe(expected);
      expect(response.status).toBe(301);
    });

    it("redirects a second Spot ID generically and keeps query parameters", async () => {
      const response: ResponseInit = {};
      TestBed.overrideProvider(RESPONSE_INIT, { useValue: response });
      const otherSpot = buildImaxSpot();
      Object.assign(otherSpot, { id: "spot-freeway", slug: "freewaypark" });
      slugsService.getSpotIdFromSpotSlug.mockRejectedValue("No slug found");
      spotsService.getSpotById.mockResolvedValue(otherSpot);
      const route = createRouteSnapshot("TQTuRRNgIducSyQLDJ9K");
      Object.assign(route, { queryParams: { utm_source: "share" } });

      const result = await TestBed.runInInjectionContext(() =>
        contentResolver(route as any),
      );

      expect(routerUrl(result)).toBe("/map/spots/freewaypark?utm_source=share");
      expect(response.status).toBe(301);
    });

    it("keeps the challenge list and challenge child paths", async () => {
      slugsService.getSpotIdFromSpotSlug.mockResolvedValue("spot-imax");
      spotsService.getSpotById.mockResolvedValue(buildImaxSpot());

      const listRoute = createRouteSnapshot("spot-imax");
      const cRoute = {
        routeConfig: { path: "c" },
        paramMap: convertToParamMap({}),
        parent: listRoute,
        children: [] as any[],
      };
      listRoute.children = [cRoute];
      const listResult = await TestBed.runInInjectionContext(() =>
        contentResolver(listRoute as any),
      );
      expect(routerUrl(listResult)).toBe("/map/spots/imax/c");

      const challengeParent = createRouteSnapshot("spot-imax");
      const challengeList = {
        routeConfig: { path: "c" },
        paramMap: convertToParamMap({}),
        parent: challengeParent,
        children: [] as any[],
      };
      const challengeRoute = {
        routeConfig: { path: ":challenge" },
        paramMap: convertToParamMap({ challenge: "wall-run" }),
        parent: challengeList,
        children: [] as any[],
      };
      challengeList.children = [challengeRoute];
      challengeParent.children = [challengeList];
      const challengeResult = await TestBed.runInInjectionContext(() =>
        contentResolver(challengeRoute as any),
      );
      expect(routerUrl(challengeResult)).toBe("/map/spots/imax/c/wall-run");
    });

    it("keeps the edit history path", async () => {
      slugsService.getSpotIdFromSpotSlug.mockResolvedValue("spot-imax");
      spotsService.getSpotById.mockResolvedValue(buildImaxSpot());

      const parent = createRouteSnapshot("spot-imax");
      const editsRoute = {
        routeConfig: { path: "edits" },
        paramMap: convertToParamMap({}),
        parent,
        children: [] as any[],
      };
      parent.children = [editsRoute];

      // The parent Spot resolver runs first and owns the redirect.
      const result = await TestBed.runInInjectionContext(() =>
        contentResolver(parent as any),
      );
      expect(routerUrl(result)).toBe("/map/spots/imax/edits");
    });

    it("renders slug URLs and slugless Spot ID URLs without redirecting", async () => {
      const response: ResponseInit = {};
      TestBed.overrideProvider(RESPONSE_INIT, { useValue: response });
      slugsService.getSpotIdFromSpotSlug.mockRejectedValue("No slug found");
      const slugless = buildImaxSpot();
      Object.assign(slugless, { slug: undefined });
      spotsService.getSpotById.mockResolvedValue(slugless);

      const result = await TestBed.runInInjectionContext(() =>
        contentResolver(createRouteSnapshot("spot-imax") as any),
      );

      expect(result).not.toBeInstanceOf(RedirectCommand);
      expect(response.status).toBeUndefined();
      expect(getLinkHref(testDocument, 'link[rel="canonical"]')).toBe(
        "https://pkspot.app/en/map/spots/spot-imax",
      );
    });
  });

  it("should use the resolved spot slug for canonical links when the browser opens an id route", async () => {
    TestBed.overrideProvider(PLATFORM_ID, { useValue: "browser" });
    const imaxSpot = buildImaxSpot();
    const route = createRouteSnapshot("spot-imax");

    slugsService.getSpotIdFromSpotSlug.mockRejectedValue("No slug found");
    spotsService.getSpotById.mockResolvedValue(imaxSpot);

    await TestBed.runInInjectionContext(() => contentResolver(route as any));

    expect(spotsService.getSpotById).toHaveBeenCalledWith("spot-imax", "en", "spot-imax");
    expect(
      getMetaContent(testDocument, 'meta[property="og:url"]')
    ).toBe("https://pkspot.app/en/map/spots/imax");
    expect(
      getLinkHref(testDocument, 'link[rel="canonical"]')
    ).toBe("https://pkspot.app/en/map/spots/imax");
    expect(
      getLinkHref(testDocument, 'link[rel="alternate"][hreflang="de"]')
    ).toBe("https://pkspot.app/de/map/spots/imax");
    expect(
      getLinkHref(testDocument, 'link[rel="alternate"][hreflang="x-default"]')
    ).toBe("https://pkspot.app/en/map/spots/imax");
  });

  it("should render spot social tags when the map parent resolver sees a child spot route", async () => {
    const imaxSpot = buildImaxSpot();
    const childRoute = createRouteSnapshot("imax");
    const parentRoute = childRoute.parent;

    slugsService.getSpotIdFromSpotSlug.mockResolvedValue("spot-imax");
    spotsService.getSpotById.mockResolvedValue(imaxSpot);

    const result = await TestBed.runInInjectionContext(() =>
      contentResolver(parentRoute as any)
    );

    expect(result.spot).toBe(imaxSpot);
    expect(getMetaContent(testDocument, 'meta[property="og:title"]')).toBe(
      "IMAX: Parkour Spot in London | PK Spot"
    );
    expect(
      getMetaContent(testDocument, 'meta[property="og:url"]')
    ).toBe("https://pkspot.app/en/map/spots/imax");
  });

  it("should canonicalize legacy spot routes to the namespaced spot URL", async () => {
    const imaxSpot = buildImaxSpot();
    const legacyRoute = createRouteSnapshot("imax", ":spot");

    slugsService.getSpotIdFromSpotSlug.mockResolvedValue("spot-imax");
    spotsService.getSpotById.mockResolvedValue(imaxSpot);

    await TestBed.runInInjectionContext(() => contentResolver(legacyRoute as any));

    expect(
      getMetaContent(testDocument, 'meta[property="og:url"]')
    ).toBe("https://pkspot.app/en/map/spots/imax");
    expect(
      testDocument.head
        .querySelector('link[rel="canonical"]')
        ?.getAttribute("href")
    ).toBe("https://pkspot.app/en/map/spots/imax");
  });

  describe("event routes", () => {
    const eventRoute = (slug: string, queryParams = {}) =>
      ({
        routeConfig: { path: "events/:slug" },
        paramMap: convertToParamMap({ slug }),
        queryParams,
        parent: null,
        children: [],
      }) as unknown as ActivatedRouteSnapshot;
    const provideEvent = (event: Record<string, unknown> | null) =>
      TestBed.overrideProvider(EventPageDataService, {
        useValue: {
          loadEventBySlugOrId: vi.fn(async () => event),
          eventCanonicalPath: (e: { slug?: string; id: string }) =>
            `/events/${e.slug ?? e.id}`,
        },
      });

    it("redirects an event ID URL to the slug with 301 and keeps query parameters", async () => {
      const response: ResponseInit = {};
      TestBed.overrideProvider(RESPONSE_INIT, { useValue: response });
      provideEvent({ id: "evt-123", slug: "summer-jam" });

      const result = await TestBed.runInInjectionContext(() =>
        contentResolver(eventRoute("evt-123", { utm_source: "share" })),
      );

      expect(result).toBeInstanceOf(RedirectCommand);
      expect(
        TestBed.inject(Router).serializeUrl(
          (result as RedirectCommand).redirectTo as UrlTree,
        ),
      ).toBe("/events/summer-jam?utm_source=share");
      expect(response.status).toBe(301);
    });

    it("renders the slug URL and a slugless event without redirecting", async () => {
      const response: ResponseInit = {};
      TestBed.overrideProvider(RESPONSE_INIT, { useValue: response });
      provideEvent({ id: "evt-456" });

      const result = await TestBed.runInInjectionContext(() =>
        contentResolver(eventRoute("evt-456")),
      );

      expect(result).not.toBeInstanceOf(RedirectCommand);
      expect(response.status).toBeUndefined();
    });
  });
});
