import { ComponentFixture, TestBed } from "@angular/core/testing";
import { MatAutocompleteTrigger } from "@angular/material/autocomplete";
import { By } from "@angular/platform-browser";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SearchService } from "../../services/search.service";
import { MapLinkResolverService } from "../../services/map-link-resolver.service";
import { MatSnackBar } from "@angular/material/snack-bar";
import { SearchFieldComponent } from "./search-field.component";

describe("SearchFieldComponent", () => {
  let fixture: ComponentFixture<SearchFieldComponent>;
  const mapLinks = {
    isSupportedUrl: vi.fn(),
    resolve: vi.fn(),
  };
  const snackbar = { open: vi.fn() };

  beforeEach(() => {
    mapLinks.isSupportedUrl.mockReset();
    mapLinks.resolve.mockReset();
    snackbar.open.mockReset();
    TestBed.configureTestingModule({
      imports: [SearchFieldComponent],
      providers: [
        {
          provide: SearchService,
          useValue: {
            searchCommunities: vi.fn().mockResolvedValue([]),
            searchEvents: vi.fn().mockResolvedValue([]),
            searchPlaces: vi.fn().mockResolvedValue([]),
            searchAreaPlaces: vi.fn().mockResolvedValue([]),
            searchSpots: vi.fn().mockResolvedValue({ hits: [], found: 0 }),
          },
        },
        { provide: MapLinkResolverService, useValue: mapLinks },
        { provide: MatSnackBar, useValue: snackbar },
      ],
    });

    fixture = TestBed.createComponent(SearchFieldComponent);
  });

  it("shows the default search affordance when no map context is active", () => {
    fixture.detectChanges();

    const input = fixture.debugElement.query(By.css("input"))
      .nativeElement as HTMLInputElement;

    expect(input.placeholder).toBe("Find spots and more");
    expect(
      fixture.debugElement.query(By.css("mat-icon")).nativeElement.textContent,
    ).toContain("search");
    expect(
      fixture.nativeElement.querySelector(
        ".mat-mdc-form-field-icon-suffix .search-field-status-suffix",
      ),
    ).not.toBeNull();
    expect(fixture.debugElement.query(By.css("button"))).toBeNull();
  });

  it("searches communities and Google places to choose an area", async () => {
    vi.useFakeTimers();
    try {
      fixture.componentRef.setInput("onlyAreas", true);
      fixture.detectChanges();
      const input = fixture.debugElement.query(By.css("input")).nativeElement as HTMLInputElement;
      expect(input.placeholder).toBe("Search for a town or address");
      const search = TestBed.inject(SearchService) as unknown as Record<string, ReturnType<typeof vi.fn>>;
      search["searchCommunities"].mockResolvedValue([
        { id: "zurich", communityKey: "locality:ch:zurich", slug: "zurich", displayName: "Zürich", countryCode: "ch", totalSpots: 80, boundsCenter: [47.37, 8.54] },
        // Without a position there is nothing to search around.
        { id: "nowhere", communityKey: "region:ch:zh", slug: "zurich-region", displayName: "Zürich region", totalSpots: 90 },
      ]);
      const place = (id: string, name: string, country = "Switzerland") => ({
        place_id: id,
        description: `${name}, ${country}`,
        structured_formatting: { main_text: name },
        types: ["geocode"],
      });
      search["searchAreaPlaces"].mockResolvedValue([
        place("town", "Zurich"),
        place("quarter", "Zurich Oerlikon"),
        place("namesake", "Zurich", "Netherlands"),
      ]);

      fixture.componentInstance.spotSearchControl.setValue("zurich");
      await vi.advanceTimersByTimeAsync(300);

      expect(search["searchSpots"]).not.toHaveBeenCalled();
      expect(search["searchEvents"]).not.toHaveBeenCalled();
      const results = fixture.componentInstance.spotAndPlaceSearchResults$.value!;
      // The town is listed once, as our community; its quarters and namesakes stay.
      expect(results.communities.map(({ displayName }) => displayName)).toEqual(["Zürich"]);
      expect(results.displayedPlaces.map(({ place_id }) => place_id)).toEqual(["quarter", "namesake"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows no results for a query without letters or digits instead of searching", async () => {
    vi.useFakeTimers();
    try {
      fixture.detectChanges();
      fixture.componentInstance.spotSearchControl.setValue(`<>"'&&?!`);
      await vi.advanceTimersByTimeAsync(300);

      const search = TestBed.inject(SearchService) as unknown as Record<string, ReturnType<typeof vi.fn>>;
      expect(search["searchSpots"]).not.toHaveBeenCalled();
      expect(search["searchPlaces"]).not.toHaveBeenCalled();
      const results = fixture.componentInstance.spotAndPlaceSearchResults$.value;
      expect(results).toEqual(expect.objectContaining({ isShortQuery: false, spotsLoaded: true }));
      expect(results?.communities).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the search status suffix inset from the field edge", () => {
    const styles = readFileSync(
      "src/app/components/search-field/search-field.component.scss",
      "utf8",
    );

    expect(styles).toMatch(
      /\.search-field-status-suffix\s*\{[^}]*padding-inline-end:\s*16px;/su,
    );
  });

  it("shows active map context and emits when clearing it", () => {
    const clears: void[] = [];
    fixture.componentInstance.contextClear.subscribe((value) =>
      clears.push(value),
    );
    fixture.componentRef.setInput("contextLabel", "Spots For Parkour");

    fixture.detectChanges();
    const input = fixture.debugElement.query(By.css("input"))
      .nativeElement as HTMLInputElement;
    const button = fixture.debugElement.query(By.css("button"));

    expect(input.placeholder).toBe("Spots For Parkour");
    expect(button.nativeElement.getAttribute("aria-label")).toBe(
      "Clear search filters",
    );

    button.nativeElement.click();

    expect(clears.length).toBe(1);
  });

  it("renders loaded empty search results without spot hits", () => {
    fixture.detectChanges();

    const emptyResults: Parameters<
      typeof fixture.componentInstance.spotAndPlaceSearchResults$.next
    >[0] = {
      query: "zurich",
      isShortQuery: false,
      typesenseLoading: false,
      communitiesLoaded: true,
      communities: [],
      eventsLoaded: true,
      events: [],
      placesLoaded: true,
      displayedPlaces: [],
      displayedPlacePlacement: "top",
      previewCommunity: null,
      spotsLoaded: true,
      spots: null,
      sectionOrder: [],
    };

    fixture.componentInstance.spotAndPlaceSearchResults$.next(emptyResults);
    fixture.detectChanges();
    const trigger = fixture.debugElement
      .query(By.directive(MatAutocompleteTrigger))
      .injector.get(MatAutocompleteTrigger);

    trigger.openPanel();
    fixture.detectChanges();

    expect(document.body.textContent).toContain("No results found");
  });

  it("renders the sections in the order of their strongest match", () => {
    fixture.detectChanges();

    fixture.componentInstance.spotAndPlaceSearchResults$.next({
      query: "menlo skate",
      isShortQuery: false,
      typesenseLoading: false,
      communitiesLoaded: true,
      communities: [
        {
          id: "c1",
          communityKey: "c1",
          slug: "menlo-park",
          displayName: "Menlo Park",
          totalSpots: 3,
        },
      ],
      eventsLoaded: true,
      events: [],
      placesLoaded: true,
      displayedPlaces: [],
      displayedPlacePlacement: "top",
      previewCommunity: null,
      spotsLoaded: true,
      spots: {
        hits: [
          {
            document: { id: "s1", name: "Menlo Skatepark" },
            preview: { name: "Menlo Skatepark" },
          },
        ],
      },
      sectionOrder: ["spots", "communities"],
    });
    fixture.detectChanges();
    fixture.debugElement
      .query(By.directive(MatAutocompleteTrigger))
      .injector.get(MatAutocompleteTrigger)
      .openPanel();
    fixture.detectChanges();

    const text = document.body.textContent ?? "";
    expect(text.indexOf("Menlo Skatepark")).toBeGreaterThan(-1);
    expect(text.indexOf("Menlo Skatepark")).toBeLessThan(
      text.indexOf("Menlo Park"),
    );
  });

  it.each([
    { onlySpots: false, focused: false },
    { onlySpots: true, focused: true },
  ])("leaves the field after a choice, except to pick several Spots (%o)", ({ onlySpots, focused }) => {
    vi.useFakeTimers();
    try {
      fixture.componentRef.setInput("onlySpots", onlySpots);
      fixture.detectChanges();
      document.body.appendChild(fixture.nativeElement);
      const input = fixture.debugElement.query(By.css("input"))
        .nativeElement as HTMLInputElement;
      input.focus();

      fixture.componentInstance.optionSelected({
        option: { value: { type: "place", id: "place" } },
      } as Parameters<SearchFieldComponent["optionSelected"]>[0]);
      // Material puts the focus back on the input after the event.
      input.focus();
      vi.runAllTimers();

      expect(document.activeElement === input).toBe(focused);
    } finally {
      fixture.nativeElement.remove();
      vi.useRealTimers();
    }
  });

  it("opens a supported Maps link directly from paste without searching the URL", async () => {
    const mapLink = {
      provider: "google" as const,
      format: "direct" as const,
      location: { lat: 47.3769, lng: 8.5417 },
    };
    mapLinks.isSupportedUrl.mockReturnValue(true);
    mapLinks.resolve.mockResolvedValue(mapLink);
    const selected = vi.fn();
    fixture.componentInstance.spotSelected.subscribe(selected);
    const preventDefault = vi.fn();

    fixture.componentInstance.handlePaste({
      clipboardData: {
        getData: () => "https://www.google.com/maps/place/Test/@47.3769,8.5417,17z",
      },
      preventDefault,
    } as unknown as ClipboardEvent);
    await vi.waitFor(() => expect(selected).toHaveBeenCalledOnce());

    expect(preventDefault).toHaveBeenCalledOnce();
    expect(selected).toHaveBeenCalledWith({
      type: "map-link",
      id: "google",
      mapLink,
    });
    expect(fixture.componentInstance.spotSearchControl.value).toBe("");
  });

  it("shows progress while a pasted Maps link is resolving", async () => {
    let resolveLink!: (value: {
      provider: "google";
      format: "short";
      query: string;
    }) => void;
    mapLinks.isSupportedUrl.mockReturnValue(true);
    mapLinks.resolve.mockReturnValue(
      new Promise((resolve) => {
        resolveLink = resolve;
      }),
    );
    await fixture.whenStable();

    fixture.componentInstance.handlePaste({
      clipboardData: {
        getData: () => "https://maps.app.goo.gl/v53ih4b5vdjweTB57",
      },
      preventDefault: vi.fn(),
    } as unknown as ClipboardEvent);
    await fixture.whenStable();

    const input = fixture.debugElement.query(By.css("input"))
      .nativeElement as HTMLInputElement;
    expect(input.value).toBe("https://maps.app.goo.gl/v53ih4b5vdjweTB57");
    expect(
      fixture.nativeElement
        .querySelector("mat-progress-spinner")
        .getAttribute("aria-label"),
    ).toBe("Opening Maps link...");
    expect(
      fixture.nativeElement.querySelector(
        ".mat-mdc-form-field-icon-suffix .search-field-status-suffix mat-progress-spinner",
      ),
    ).not.toBeNull();
    expect(document.body.textContent).toContain("Opening Maps link...");

    resolveLink({
      provider: "google",
      format: "short",
      query: "Spital Lachen AG",
    });
    await vi.waitFor(() => expect(input.value).toBe(""));

    expect(fixture.nativeElement.textContent).not.toContain(
      "Opening Maps link...",
    );
  });

  it("discards a slow Maps-link result after a newer paste resolves", async () => {
    let resolveFirst!: (value: {
      provider: "google";
      format: "direct";
      query: string;
    }) => void;
    mapLinks.isSupportedUrl.mockReturnValue(true);
    mapLinks.resolve
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
      )
      .mockResolvedValueOnce({
        provider: "apple",
        format: "direct",
        query: "New selection",
      });
    const selected = vi.fn();
    fixture.componentInstance.spotSelected.subscribe(selected);
    const paste = (value: string) =>
      fixture.componentInstance.handlePaste({
        clipboardData: { getData: () => value },
        preventDefault: vi.fn(),
      } as unknown as ClipboardEvent);

    paste("https://www.google.com/maps/place/Old");
    paste("https://maps.apple.com/?q=New");
    await vi.waitFor(() => expect(selected).toHaveBeenCalledOnce());

    resolveFirst({
      provider: "google",
      format: "direct",
      query: "Old selection",
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(selected).toHaveBeenCalledOnce();
    expect(selected.mock.calls[0][0].mapLink.query).toBe("New selection");
  });

  it("opens a Maps link inserted by a keyboard without a paste event", async () => {
    const link = {provider: "google", format: "short", location: {lat: 47, lng: 8}};
    mapLinks.isSupportedUrl.mockReturnValue(true);
    mapLinks.resolve.mockResolvedValue(link);
    const selected = vi.fn();
    fixture.componentInstance.spotSelected.subscribe(selected);
    const input = fixture.nativeElement.querySelector("input") as HTMLInputElement;
    input.value = "https://maps.app.goo.gl/example";
    input.dispatchEvent(new Event("input", {bubbles: true}));
    await fixture.whenStable();
    expect(mapLinks.resolve).toHaveBeenCalledWith(input.value || "https://maps.app.goo.gl/example");
    expect(selected).toHaveBeenCalledWith({type: "map-link", id: "google", mapLink: link});
  });

  it("discards a pending Maps-link result after the user types", async () => {
    let resolveLink!: (value: {
      provider: "google";
      format: "direct";
      query: string;
    }) => void;
    mapLinks.isSupportedUrl.mockReturnValue(true);
    mapLinks.resolve.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveLink = resolve;
      }),
    );
    const selected = vi.fn();
    fixture.componentInstance.spotSelected.subscribe(selected);

    fixture.componentInstance.handlePaste({
      clipboardData: { getData: () => "https://maps.app.goo.gl/Old" },
      preventDefault: vi.fn(),
    } as unknown as ClipboardEvent);
    fixture.componentInstance.handleSearchInput();
    resolveLink({
      provider: "google",
      format: "direct",
      query: "Old selection",
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(selected).not.toHaveBeenCalled();
  });

  it("shows an error without selecting when Maps-link resolution fails", async () => {
    mapLinks.isSupportedUrl.mockReturnValue(true);
    mapLinks.resolve.mockRejectedValueOnce(new Error("resolver unavailable"));
    const selected = vi.fn();
    fixture.componentInstance.spotSelected.subscribe(selected);

    fixture.componentInstance.handlePaste({
      clipboardData: { getData: () => "https://maps.app.goo.gl/Broken" },
      preventDefault: vi.fn(),
    } as unknown as ClipboardEvent);
    await vi.waitFor(() => expect(snackbar.open).toHaveBeenCalledOnce());

    expect(selected).not.toHaveBeenCalled();
  });
});
