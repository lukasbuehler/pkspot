import { ComponentFixture, TestBed } from "@angular/core/testing";
import { MatDialog } from "@angular/material/dialog";
import { of } from "rxjs";
import { describe, expect, it, vi } from "vitest";
import { Event as PkEvent } from "../../../db/models/Event";
import { EventId, EventSchema } from "../../../db/schemas/EventSchema";
import { AuthenticationService } from "../../services/firebase/authentication.service";
import { OrganizationsService } from "../../services/firebase/firestore/organizations.service";
import { MapsApiService } from "../../services/maps-api.service";
import { SearchService } from "../../services/search.service";
import { EventEditFormComponent } from "./event-edit-form.component";
import { MediaUploadStatusService } from "../../services/firebase/firestore/media-upload-status.service";
import { MediaType } from "../../../db/models/Interfaces";
import { MatSnackBar } from "@angular/material/snack-bar";
import { EventTimeZoneService } from "../../services/event-time-zone.service";
import { SpotSelectionDataService } from "../../services/spot-selection-data.service";

const baseEvent = {
  name: "Editable Event",
  venue_string: "Old venue",
  locality_string: "Zurich, Switzerland",
  spot_ids: [],
  location_raw: { lat: 47.3769, lng: 8.5417 },
  start: "2026-06-01T10:00:00.000Z",
  end: "2026-06-01T12:00:00.000Z",
  time_zone: "Europe/Zurich",
  bounds: {
    north: 47.5,
    south: 47.3,
    east: 8.7,
    west: 8.4,
  },
} satisfies Partial<EventSchema>;

function eventWith(
  id: string,
  extra: Partial<EventSchema> = {},
): PkEvent {
  return new PkEvent(id as EventId, {
    ...baseEvent,
    ...extra,
  } as EventSchema);
}

describe("EventEditFormComponent", () => {
  async function setup(
    dialogResult = true,
  ): Promise<ComponentFixture<EventEditFormComponent>> {
    await TestBed.configureTestingModule({
      imports: [EventEditFormComponent],
      providers: [
        { provide: MediaUploadStatusService, useValue: {
          waitForPublishedUpload: vi.fn().mockImplementation(async (id: string) => `https://firebasestorage.googleapis.com/v0/b/demo-pkspot.appspot.com/o/event_media%2F${id}.jpg?alt=media`),
        } },
        { provide: MatSnackBar, useValue: { open: vi.fn() } },
        {
          provide: SearchService,
          useValue: {
            listCommunities: vi.fn().mockResolvedValue([]),
            searchCommunities: vi.fn().mockResolvedValue([]),
            searchPlaces: vi.fn().mockResolvedValue([]),
            searchSpots: vi.fn().mockResolvedValue({ hits: [], found: 0 }),
            getSpotPreviewFromHit: vi.fn(),
          },
        },
        {
          provide: AuthenticationService,
          useValue: {
            isAdmin: vi.fn(() => true),
          },
        },
        {
          provide: MapsApiService,
          useValue: {
            getGooglePlaceById: vi.fn(),
          },
        },
        {
          provide: OrganizationsService,
          useValue: {
            getOrganizations: vi.fn().mockResolvedValue([]),
            makeReference: vi.fn((organization) => organization),
          },
        },
        {
          provide: EventTimeZoneService,
          useValue: {
            resolve: vi.fn().mockResolvedValue("Europe/Zurich"),
          },
        },
        {
          provide: SpotSelectionDataService,
          useValue: {
            resolve: vi.fn(),
          },
        },
      ],
    })
      .overrideProvider(MatDialog, {
        useValue: {
          open: vi.fn(() => ({ afterClosed: () => of(dialogResult) })),
        },
      })
      .overrideComponent(EventEditFormComponent, {
        set: { template: "" },
      })
      .compileComponents();

    return TestBed.createComponent(EventEditFormComponent);
  }

  it("does not replace an edited area with bounds when the same event refreshes", async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;

    fixture.componentRef.setInput("event", eventWith("event-1"));
    fixture.detectChanges();

    const drawnArea = [
      { lat: 47.45, lng: 8.5 },
      { lat: 47.44, lng: 8.61 },
      { lat: 47.35, lng: 8.58 },
      { lat: 47.34, lng: 8.49 },
    ];
    component.onAreaChange(drawnArea);

    fixture.componentRef.setInput(
      "event",
      eventWith("event-1", {
        bounds: {
          north: 47.9,
          south: 47.1,
          east: 8.9,
          west: 8.1,
        },
      }),
    );
    fixture.detectChanges();

    expect(component.areaPath()).toEqual(drawnArea);
    expect(component.areaTouched()).toBe(true);
  });

  it("starts a new formal event with an editable local description", async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;

    fixture.detectChanges();

    expect(Object.values(component.descriptionLocaleMap ?? {})).toEqual([
      { text: "", provider: "user" },
    ]);
  });

  it("updates custom marker and temporary Spot geometry from the Event Map", async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;

    component.addCustomMarker();
    const markerId = component.customMarkers()[0].id;
    component.onCustomMarkerMapLocationChange({
      id: markerId,
      location: { lat: 47.38, lng: 8.54 },
    });

    component.addInlineSpot();
    const spotKey = component.inlineSpots()[0].key;
    component.onInlineSpotMapLocationChange({
      id: spotKey,
      location: { lat: 47.39, lng: 8.55 },
    });
    component.onInlineSpotAreaChange({
      id: spotKey,
      areaPath: [
        { lat: 47.4, lng: 8.5 },
        { lat: 47.4, lng: 8.6 },
        { lat: 47.3, lng: 8.6 },
      ],
    });

    expect(component.customMarkers()[0]).toMatchObject({
      lat: 47.38,
      lng: 8.54,
    });
    expect(component.inlineSpots()[0]).toMatchObject({
      lat: 47.39,
      lng: 8.55,
      bounds: [
        { lat: 47.4, lng: 8.5 },
        { lat: 47.4, lng: 8.6 },
        { lat: 47.3, lng: 8.6 },
      ],
    });
  });

  it("searches published communities and links the selected community key", async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    const searchService = TestBed.inject(SearchService) as unknown as {
      searchCommunities: ReturnType<typeof vi.fn>;
    };
    const community = {
      id: "zurich",
      communityKey: "locality:zurich",
      slug: "zurich",
      displayName: "Zurich",
      scope: "locality" as const,
      countryName: "Switzerland",
      totalSpots: 42,
    };
    searchService.searchCommunities.mockResolvedValue([community]);
    const editor = component as unknown as {
      _communitySearchRequestId: number;
      _searchCommunityOptions(query: string, requestId: number): Promise<void>;
    };

    await editor._searchCommunityOptions("zur", editor._communitySearchRequestId);

    expect(searchService.searchCommunities).toHaveBeenCalledWith("zur");
    expect(component.communitySearchResults()).toEqual([community]);

    component.onCommunitySearchSelected({
      option: { value: community },
    } as never);

    expect(component.communityKeys()).toEqual(["locality:zurich"]);
    expect(component.communitySearchControl.value).toBe("");
  });

  it("includes a live picker area on submit even when areaChange did not fire", async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    const saveSpy = vi.fn();
    component.save.subscribe(saveSpy);

    fixture.componentRef.setInput("event", eventWith("event-1"));
    fixture.detectChanges();

    component.form.patchValue({
      name: "Editable Event",
      venue_string: "New venue",
      locality_string: "Zurich, Switzerland",
      location_lat: 47.3769,
      location_lng: 8.5417,
      start_date: new Date("2026-06-01T10:00:00.000Z"),
      start_time: new Date("2026-06-01T10:00:00.000Z"),
      end_date: new Date("2026-06-01T12:00:00.000Z"),
      end_time: new Date("2026-06-01T12:00:00.000Z"),
      published: true,
    });
    const liveArea = [
      { lat: 47.45, lng: 8.5 },
      { lat: 47.44, lng: 8.61 },
      { lat: 47.35, lng: 8.58 },
      { lat: 47.34, lng: 8.49 },
    ];
    (component as unknown as { _boundsPicker: { currentAreaPath: () => typeof liveArea } })._boundsPicker = {
      currentAreaPath: () => liveArea,
    };

    await component.onSubmit();

    expect(saveSpy).toHaveBeenCalledOnce();
    expect(saveSpy.mock.calls[0][0].area_polygon).toEqual([
      {
        area_name: "Main area",
        points: liveArea,
      },
    ]);
  });

  it("confirms a published event time change before emitting save", async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    const dialog = TestBed.inject(MatDialog);
    const saveSpy = vi.fn();
    component.save.subscribe(saveSpy);

    fixture.componentRef.setInput("event", eventWith("event-1", { published: true }));
    fixture.detectChanges();
    component.form.patchValue({
      start_date: new Date("2026-06-02T10:00:00.000Z"),
      start_time: new Date("2026-06-02T10:00:00.000Z"),
      end_date: new Date("2026-06-02T12:00:00.000Z"),
      end_time: new Date("2026-06-02T12:00:00.000Z"),
    });

    await component.onSubmit();

    expect(dialog.open).toHaveBeenCalledOnce();
    expect(saveSpy).toHaveBeenCalledOnce();
  });

  it("keeps editing when a published event reschedule is not confirmed", async () => {
    const fixture = await setup(false);
    const component = fixture.componentInstance;
    const saveSpy = vi.fn();
    component.save.subscribe(saveSpy);

    fixture.componentRef.setInput("event", eventWith("event-1", { published: true }));
    fixture.detectChanges();
    component.form.patchValue({
      start_date: new Date("2026-06-02T10:00:00.000Z"),
      start_time: new Date("2026-06-02T10:00:00.000Z"),
      end_date: new Date("2026-06-02T12:00:00.000Z"),
      end_time: new Date("2026-06-02T12:00:00.000Z"),
    });

    await component.onSubmit();

    expect(saveSpy).not.toHaveBeenCalled();
  });

  it("emits the fixed compatibility-safe defaults in session planner mode", async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    const auth = TestBed.inject(AuthenticationService);
    vi.mocked(auth.isAdmin).mockReturnValue(false);
    const saveSpy = vi.fn();
    component.save.subscribe(saveSpy);

    fixture.componentRef.setInput("mode", "session");
    fixture.detectChanges();
    component.form.patchValue({
      name: "Low-key training",
      venue_string: "Riverside rails",
      locality_string: "Zurich",
      location_lat: 47.3769,
      location_lng: 8.5417,
      start_date: new Date("2026-08-01T18:00:00.000Z"),
      start_time: new Date("2026-08-01T18:00:00.000Z"),
      end_date: new Date("2026-08-01T20:00:00.000Z"),
      end_time: new Date("2026-08-01T20:00:00.000Z"),
      time_zone: "Europe/Zurich",
    });

    await component.onSubmit();

    expect(saveSpy).toHaveBeenCalledOnce();
    expect(saveSpy.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        kind: "session",
        schedule_mode: "single",
        lifecycle_status: "planned",
        priority: "normal",
        publication_state: "published",
        published: true,
        visibility: "public",
        discoverability: { audience: "global" },
        notification_policy: "all",
      }),
    );
  });

  it("creates a public date-only event with no venue or time zone", async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    const saveSpy = vi.fn();
    component.save.subscribe(saveSpy);
    fixture.detectChanges();
    component.form.patchValue({
      name: "Date pending details",
      start_date: new Date(2026, 8, 12),
      timing_mode: "date_only",
      owner_type: "user",
      owner_user_id: "owner-1",
      venue_string: "",
      locality_string: "Lublin",
      location_lat: 51.25,
      location_lng: 22.57,
      time_zone: "",
      published: true,
    });

    await component.onSubmit();

    expect(saveSpy).toHaveBeenCalledOnce();
    const patch = saveSpy.mock.calls[0][0];
    expect(patch).toEqual(
      expect.objectContaining({
        timing: { start_date: "2026-09-12", mode: "date_only" },
        venue_string: null,
        locality_string: "Lublin",
        location_raw: { lat: 51.25, lng: 22.57 },
        time_zone: undefined,
      }),
    );
    expect(patch.start.toDate().toISOString()).toBe(
      "2026-09-12T00:00:00.000Z",
    );
    expect(patch.end.toDate().toISOString()).toBe(
      "2026-09-12T23:59:59.999Z",
    );
  });

  it.each([
    { locality_string: "Lublin", location_lat: null, location_lng: null },
    { locality_string: " ", location_lat: 51.25, location_lng: 22.57 },
  ])("publishes only with a town and a map point, and still saves drafts (%o)", async (place) => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    const saveSpy = vi.fn();
    component.save.subscribe(saveSpy);
    fixture.detectChanges();
    component.form.patchValue({
      name: "Placeless jam",
      start_date: new Date(2026, 8, 12),
      timing_mode: "date_only",
      owner_type: "user",
      owner_user_id: "owner-1",
      published: true,
      ...place,
    });

    await component.onSubmit();
    expect(saveSpy).not.toHaveBeenCalled();
    expect(component.locationRequired()).toBe(true);
    expect(component.form.invalid).toBe(true);

    component.form.controls["published"].setValue(false);
    expect(component.form.invalid).toBe(false);
    expect(component.locationRequired()).toBe(false);
    await component.onSubmit();
    expect(saveSpy).toHaveBeenCalledOnce();
  });

  it("uses the operational cutoff as the compatibility end for an open session", async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    const auth = TestBed.inject(AuthenticationService);
    vi.mocked(auth.isAdmin).mockReturnValue(false);
    const saveSpy = vi.fn();
    component.save.subscribe(saveSpy);
    fixture.componentRef.setInput("mode", "session");
    fixture.detectChanges();
    component.form.patchValue({
      name: "Open training",
      venue_string: "Riverside rails",
      locality_string: "Zurich",
      location_lat: 47.3769,
      location_lng: 8.5417,
      start_date: new Date(2026, 7, 1),
      start_time: new Date(2026, 7, 1, 18),
      timing_mode: "open_end",
      active_until_date: new Date(2026, 7, 1),
      active_until_time: new Date(2026, 7, 1, 22),
      time_zone: "Europe/Zurich",
    });

    await component.onSubmit();

    expect(saveSpy).toHaveBeenCalledOnce();
    const patch = saveSpy.mock.calls[0][0];
    expect(patch.timing).toEqual({
      start_date: "2026-08-01",
      start_time: "18:00",
      mode: "open_end",
    });
    expect(patch.active_until.toMillis()).toBe(patch.end.toMillis());
  });

  it("emits organization ownership separately from organizer branding", async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    const saveSpy = vi.fn();
    component.save.subscribe(saveSpy);
    await fixture.whenStable();

    component.form.patchValue({
      name: "Club session",
      venue_string: "Gym",
      locality_string: "Zurich",
      location_lat: 47.3769,
      location_lng: 8.5417,
      start_date: new Date("2026-08-01T10:00:00.000Z"),
      start_time: new Date("2026-08-01T10:00:00.000Z"),
      end_date: new Date("2026-08-01T12:00:00.000Z"),
      end_time: new Date("2026-08-01T12:00:00.000Z"),
      published: true,
      visibility: "public",
      owner_type: "organization",
      owner_organization_id: "club-1",
    });

    component.onSubmit();

    expect(saveSpy).toHaveBeenCalledOnce();
    expect(saveSpy.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        owner: { type: "organization", organization_id: "club-1" },
        organizer: null,
        discoverability: { audience: "global" },
      }),
    );
  });

  it("keeps large-event admission external while preserving eligibility and notifications", async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    const saveSpy = vi.fn();
    component.save.subscribe(saveSpy);
    await fixture.whenStable();

    component.form.patchValue({
      name: "Member class",
      venue_string: "Gym",
      locality_string: "Zurich",
      location_lat: 47.3769,
      location_lng: 8.5417,
      start_date: new Date("2026-08-01T10:00:00.000Z"),
      start_time: new Date("2026-08-01T10:00:00.000Z"),
      end_date: new Date("2026-08-01T12:00:00.000Z"),
      end_time: new Date("2026-08-01T12:00:00.000Z"),
      published: true,
      owner_type: "user",
      owner_user_id: "owner-1",
      attendance_social: "none",
      attendance_admission: "registration",
      attendance_capacity: 20,
      attendance_waitlist: true,
      attendance_eligibility: "organization_members",
      attendance_organization_id: "club-1",
      notification_policy: "reminders",
    });

    component.onSubmit();

    expect(saveSpy).toHaveBeenCalledOnce();
    expect(saveSpy.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        attendance: expect.objectContaining({
          social: "none",
          admission: "none",
          eligibility: {
            type: "organization_members",
            organization_id: "club-1",
          },
        }),
        notification_policy: "reminders",
      }),
    );
  });

  it("emits a deletion marker when all existing event descriptions are removed", async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    const saveSpy = vi.fn();
    component.save.subscribe(saveSpy);

    fixture.componentRef.setInput(
      "event",
      eventWith("event-1", {
        description_i18n: {
          en: { text: "Existing description", provider: "user" },
        },
      }),
    );
    fixture.detectChanges();

    component.descriptionLocaleMap = {};
    component.onSubmit();

    expect(saveSpy).toHaveBeenCalledOnce();
    expect(saveSpy.mock.calls[0][0].description_i18n).toBeNull();
  });

  it("prepends the legacy outer ring when compatibility is enabled", async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    const saveSpy = vi.fn();
    component.save.subscribe(saveSpy);

    const mainArea = [
      { lat: 47.45, lng: 8.5 },
      { lat: 47.44, lng: 8.61 },
      { lat: 47.35, lng: 8.58 },
      { lat: 47.34, lng: 8.49 },
    ];
    fixture.componentRef.setInput(
      "event",
      eventWith("event-1", {
        area_polygon: [
          {
            area_name: "Main area",
            points: mainArea,
          },
        ],
      }),
    );
    fixture.detectChanges();

    component.form.patchValue({
      legacy_area_polygon_outer_ring: true,
    });
    (
      component as unknown as {
        _boundsPicker: { currentAreaPath: () => typeof mainArea };
      }
    )._boundsPicker = {
      currentAreaPath: () => mainArea,
    };

    component.onSubmit();

    expect(saveSpy).toHaveBeenCalledOnce();
    expect(saveSpy.mock.calls[0][0].area_polygon).toEqual([
      {
        points: [
          { lat: 0, lng: -90 },
          { lat: 0, lng: 90 },
          { lat: 90, lng: -90 },
          { lat: 90, lng: 90 },
        ],
      },
      {
        area_name: "Main area",
        points: mainArea,
      },
    ]);
  });

  it("keeps existing legacy compatibility unchanged unless the toggle changes", async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    const saveSpy = vi.fn();
    component.save.subscribe(saveSpy);

    const mainArea = [
      { lat: 47.45, lng: 8.5 },
      { lat: 47.44, lng: 8.61 },
      { lat: 47.35, lng: 8.58 },
      { lat: 47.34, lng: 8.49 },
    ];
    fixture.componentRef.setInput(
      "event",
      eventWith("event-1", {
        area_polygon: [
          {
            points: [
              { lat: 0, lng: -90 },
              { lat: 0, lng: 90 },
              { lat: 90, lng: -90 },
              { lat: 90, lng: 90 },
            ],
          },
          {
            area_name: "Main area",
            points: mainArea,
          },
        ],
      }),
    );
    fixture.detectChanges();

    expect(component.form.value.legacy_area_polygon_outer_ring).toBe(true);
    (
      component as unknown as {
        _boundsPicker: { currentAreaPath: () => typeof mainArea };
      }
    )._boundsPicker = {
      currentAreaPath: () => mainArea,
    };

    component.onSubmit();

    expect(saveSpy).toHaveBeenCalledOnce();
    expect(saveSpy.mock.calls[0][0]).not.toHaveProperty("area_polygon");
  });

  it("preserves the existing sponsor logo background color on submit", async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    const saveSpy = vi.fn();
    component.save.subscribe(saveSpy);

    fixture.componentRef.setInput(
      "event",
      eventWith("event-1", {
        sponsor: {
          name: "Original Sponsor",
          url: "https://sponsor.example",
          logo_src: "assets/sponsors/original.png",
          logo_fit: "cover",
          logo_background_color: "#ffffff",
        },
      }),
    );
    fixture.detectChanges();

    component.form.patchValue({
      sponsor_name: "Updated Sponsor",
    });
    component.onSubmit();

    expect(saveSpy).toHaveBeenCalledOnce();
    expect(saveSpy.mock.calls[0][0].sponsor).toEqual({
      name: "Updated Sponsor",
      url: "https://sponsor.example",
      logo_src: "assets/sponsors/original.png",
      logo_fit: "cover",
      logo_background_color: "#ffffff",
    });
  });

  it("loads and saves the livestream checkbox without removing replay media", async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    const save = vi.fn();
    component.save.subscribe(save);
    fixture.componentRef.setInput("event", eventWith("broadcast", {
      livestream_live: true,
      media: [{type: "video", src: "https://youtu.be/uG9SCwcHA7k", isInStorage: false}],
    }));
    fixture.detectChanges();
    expect(component.form.controls.livestream_live.value).toBe(true);
    component.form.controls.livestream_live.setValue(false);
    component.onSubmit();
    expect(save).toHaveBeenCalledWith(expect.objectContaining({livestream_live: false,
      media: [expect.objectContaining({src: "https://youtu.be/uG9SCwcHA7k"})]}));
  });

  it("loads and saves that an event is free", async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    const save = vi.fn();
    component.save.subscribe(save);
    fixture.componentRef.setInput("event", eventWith("jam", { is_free: true }));
    fixture.detectChanges();
    expect(component.form.controls.is_free.value).toBe(true);
    component.form.controls.is_free.setValue(false);
    component.onSubmit();
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ is_free: false }));
  });

  it("adds published gallery uploads without losing linked media or changing the cover", async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    fixture.componentRef.setInput("event", eventWith("gallery-event", {
      banner_src: "https://example.com/cover.jpg",
      media: [{ type: MediaType.Video, src: "https://youtu.be/uG9SCwcHA7k", isInStorage: false }],
    }));
    fixture.detectChanges();
    await component.onGalleryBatchUploaded([
      { src: "pending.jpg", type: MediaType.Image, is_sized: true, uploadId: "poster" },
      { src: "pending-2.jpg", type: MediaType.Image, is_sized: true, uploadId: "photo" },
    ]);
    const save = vi.fn();
    component.save.subscribe(save);
    await component.onSubmit();
    expect(save).toHaveBeenCalledWith(expect.objectContaining({
      banner_src: "https://example.com/cover.jpg",
      media: [
        expect.objectContaining({ src: "https://youtu.be/uG9SCwcHA7k", isInStorage: false }),
        expect.objectContaining({ src: expect.stringContaining("poster.jpg"), isInStorage: true, origin: "user" }),
        expect.objectContaining({ src: expect.stringContaining("photo.jpg"), isInStorage: true, origin: "user" }),
      ],
    }));
    expect(component.galleryItems()[1].previewSrc).toContain("poster_800x800.jpg");
    component.removeEventMedia(component.eventMedia()[1].src);
    expect(component.eventMedia()).toHaveLength(2);
  });

  it("blocks saving during processing and excludes rejected images", async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    fixture.componentRef.setInput("event", eventWith("gallery-event"));
    fixture.detectChanges();
    const status = vi.mocked(TestBed.inject(MediaUploadStatusService).waitForPublishedUpload);
    let reject!: (error: Error) => void;
    status.mockReturnValueOnce(new Promise((_resolve, fail) => { reject = fail; }));
    const save = vi.fn();
    component.save.subscribe(save);
    const pending = component.onGalleryBatchUploaded([
      { src: "unpublished.jpg", type: MediaType.Image, is_sized: true, uploadId: "rejected" },
    ]);
    expect(component.galleryBusy()).toBe(true);
    await component.onSubmit();
    expect(save).not.toHaveBeenCalled();
    reject(new Error("Processing failed"));
    await pending;
    expect(component.galleryBusy()).toBe(false);
    expect(component.eventMedia()).toEqual([]);
    expect(TestBed.inject(MatSnackBar).open).toHaveBeenCalled();
  });

  it("deduplicates uploaded media and ignores results for a different event", async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    fixture.componentRef.setInput("event", eventWith("first-event"));
    fixture.detectChanges();
    const upload = { src: "hosted.jpg", type: MediaType.Image, is_sized: true };
    await component.onGalleryBatchUploaded([upload, upload]);
    expect(component.eventMedia()).toHaveLength(1);
    const status = vi.mocked(TestBed.inject(MediaUploadStatusService).waitForPublishedUpload);
    let publish!: (url: string) => void;
    status.mockReturnValueOnce(new Promise(resolve => { publish = resolve; }));
    const pending = component.onGalleryBatchUploaded([{ ...upload, uploadId: "pending" }]);
    fixture.componentRef.setInput("event", eventWith("second-event"));
    fixture.detectChanges();
    publish("new-hosted.jpg");
    await pending;
    expect(component.eventMedia()).toEqual([]);
  });

  it("adds a YouTube livestream as video media without accepting iframe HTML", async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    component.form.patchValue({external_media_url: "https://www.youtube-nocookie.com/embed/uG9SCwcHA7k?si=example"});
    component.addExternalMediaFromUrl();
    expect(component.eventMedia()[0]).toMatchObject({type: "video", isInStorage: false});
    component.form.patchValue({external_media_url: '<iframe src="https://www.youtube.com/embed/uG9SCwcHA7k"></iframe>'});
    component.addExternalMediaFromUrl();
    expect(component.eventMedia()).toHaveLength(1);
    expect(component.form.controls["external_media_url"].hasError("url")).toBe(true);
  });

  it("uses display-sized image URLs for media previews", async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    const storageUrl =
      "https://firebasestorage.googleapis.com/v0/b/parkour-base-project.appspot.com/o/event_media%2Fbanner.png?alt=media";

    component.form.patchValue({ banner_src: storageUrl });

    expect(component.previewImageSrc("banner_src")).toBe(
      "https://firebasestorage.googleapis.com/v0/b/parkour-base-project.appspot.com/o/event_media%2Fbanner_800x800.png?alt=media",
    );
  });

  it("serializes temporary event spots with local bounds on submit", async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    const saveSpy = vi.fn();
    component.save.subscribe(saveSpy);

    fixture.componentRef.setInput("event", eventWith("event-1"));
    fixture.detectChanges();

    component.addInlineSpot();
    const spotKey = component.inlineSpots()[0].key;
    component.updateInlineSpot(spotKey, {
      id: "main-stage",
      name: "Main stage",
      description: "Temporary event build.",
      imagesCsv: "https://example.com/stage.webp",
      isIconic: true,
    });
    component.updateInlineSpotCoordinate(spotKey, "lat", 47.37);
    component.updateInlineSpotCoordinate(spotKey, "lng", 8.54);
    component.addInlineSpotBoundsPoint(spotKey);
    component.addInlineSpotBoundsPoint(spotKey);
    component.addInlineSpotBoundsPoint(spotKey);
    const points = component.inlineSpots()[0].bounds;
    component.updateInlineSpotBoundsPoint(spotKey, points[0].id, "lat", 47.371);
    component.updateInlineSpotBoundsPoint(spotKey, points[0].id, "lng", 8.541);
    component.updateInlineSpotBoundsPoint(spotKey, points[1].id, "lat", 47.372);
    component.updateInlineSpotBoundsPoint(spotKey, points[1].id, "lng", 8.542);
    component.updateInlineSpotBoundsPoint(spotKey, points[2].id, "lat", 47.373);
    component.updateInlineSpotBoundsPoint(spotKey, points[2].id, "lng", 8.543);

    component.onSubmit();

    expect(saveSpy).toHaveBeenCalledOnce();
    expect(saveSpy.mock.calls[0][0].inline_spots).toEqual([
      {
        id: "main-stage",
        name: "Main stage",
        location: { lat: 47.37, lng: 8.54 },
        description: "Temporary event build.",
        images: ["https://example.com/stage.webp"],
        bounds: [
          { lat: 47.371, lng: 8.541 },
          { lat: 47.372, lng: 8.542 },
          { lat: 47.373, lng: 8.543 },
        ],
        is_iconic: true,
      },
    ]);
  });

  it("serializes rich custom marker fields on submit", async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    const saveSpy = vi.fn();
    component.save.subscribe(saveSpy);

    fixture.componentRef.setInput("event", eventWith("event-1"));
    fixture.detectChanges();

    component.addCustomMarker();
    const markerId = component.customMarkers()[0].id;
    component.updateCustomMarker(markerId, {
      name: "Info stand",
      description: "Pick up your wristband here.",
      locality: "Main hall",
      googlePlaceId: "google-place-1",
      url: "https://example.com/info",
      imageUrl: "https://example.com/info.jpg",
      icons: "info, help",
      color: "tertiary",
      priority: "required",
    });
    component.updateCustomMarkerCoordinate(markerId, "lat", 47.37);
    component.updateCustomMarkerCoordinate(markerId, "lng", 8.54);

    component.onSubmit();

    expect(saveSpy).toHaveBeenCalledOnce();
    expect(saveSpy.mock.calls[0][0].custom_markers).toEqual([
      {
        id: markerId,
        name: "Info stand",
        description: "Pick up your wristband here.",
        locality: "Main hall",
        google_place_id: "google-place-1",
        url: "https://example.com/info",
        media: [
          {
            src: "https://example.com/info.jpg",
            type: "image",
            isInStorage: false,
            origin: "other",
          },
        ],
        location: { lat: 47.37, lng: 8.54 },
        icons: ["info", "help"],
        color: "tertiary",
        priority: "required",
      },
    ]);
  });

  it("serializes featured people, groups and acts on submit", async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    const saveSpy = vi.fn();
    component.save.subscribe(saveSpy);

    fixture.componentRef.setInput("event", eventWith("event-1"));
    fixture.detectChanges();

    component.addFeaturedParticipant();
    const athleteId = component.featuredParticipants()[0].id;
    component.updateFeaturedParticipant(athleteId, {
      name: "Featured Athlete",
      role: "athlete",
      type: "person",
      description: "Guest athlete.",
      url: "https://athlete.example/profile",
      imageSrc: "https://athlete.example/photo.jpg",
    });

    component.addFeaturedParticipant();
    const hostId = component.featuredParticipants()[1].id;
    component.updateFeaturedParticipant(hostId, {
      name: "Invalid URL Host",
      role: "host",
      type: "group",
      url: "javascript:alert(1)",
    });

    component.onSubmit();

    expect(saveSpy).toHaveBeenCalledOnce();
    expect(saveSpy.mock.calls[0][0].featured_participants).toEqual([
      {
        name: "Featured Athlete",
        role: "athlete",
        type: "person",
        description: "Guest athlete.",
        url: "https://athlete.example/profile",
        image_src: "https://athlete.example/photo.jpg",
      },
      {
        name: "Invalid URL Host",
        role: "host",
        type: "group",
        description: undefined,
        url: undefined,
        image_src: undefined,
      },
    ]);
  });

  it("writes promoted state with the legacy sponsored mirror", async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    const saveSpy = vi.fn();
    component.save.subscribe(saveSpy);

    fixture.componentRef.setInput(
      "event",
      eventWith("event-1", {
        is_promoted: true,
        promo_radius_m: 25_000,
      }),
    );
    fixture.detectChanges();

    component.form.patchValue({
      promo_radius_m: 30_000,
      is_promoted: true,
    });
    component.onSubmit();

    expect(saveSpy).toHaveBeenCalledOnce();
    expect(saveSpy.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        promo_radius_m: 30_000,
        is_promoted: true,
        is_sponsored: true,
      }),
    );
  });

  it("serializes and clears the editable external source", async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    const saveSpy = vi.fn();
    component.save.subscribe(saveSpy);

    fixture.componentRef.setInput(
      "event",
      eventWith("event-1", {
        external_source: {
          provider: "parkour_earth",
          id: "old-source",
          url: "https://parkour.earth/events/old",
        },
      }),
    );
    fixture.detectChanges();

    expect(component.form.value.external_source_provider).toBe("parkour_earth");
    expect(component.form.value.external_source_id).toBe("old-source");
    expect(component.form.value.external_source_url).toBe(
      "https://parkour.earth/events/old",
    );

    component.form.patchValue({
      external_source_provider: "other",
      external_source_id: "new-source",
      external_source_url: "https://organizer.example/events/new",
    });
    component.onSubmit();

    expect(saveSpy).toHaveBeenCalledOnce();
    expect(saveSpy.mock.calls[0][0].external_source).toEqual({
      provider: "other",
      id: "new-source",
      url: "https://organizer.example/events/new",
    });

    saveSpy.mockClear();
    component.form.patchValue({
      external_source_provider: "",
      external_source_id: "",
      external_source_url: "",
    });
    component.onSubmit();

    expect(saveSpy).toHaveBeenCalledOnce();
    expect(saveSpy.mock.calls[0][0].external_source).toBeNull();
  });

  it("preserves and serializes a valid original ticket price", async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    const saveSpy = vi.fn();
    component.save.subscribe(saveSpy);

    fixture.componentRef.setInput(
      "event",
      eventWith("event-1", {
        ticket_options: [
          {
            id: "discount",
            label: "Discount pass",
            price: { amount: 60, currency: "CHF" },
            original_price: { amount: 90, currency: "CHF" },
            badge: "discount",
          },
        ],
      }),
    );
    fixture.detectChanges();

    expect(component.ticketOptions()[0].originalAmount).toBe(90);
    await component.onSubmit();

    expect(saveSpy).toHaveBeenCalledOnce();
    expect(saveSpy.mock.calls[0][0].ticket_options[0]).toEqual(
      expect.objectContaining({
        price: { amount: 60, currency: "CHF" },
        original_price: { amount: 90, currency: "CHF" },
      }),
    );
  });

  it("keeps a plain-text organizer when no PK Spot organization is selected", async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    const saveSpy = vi.fn();
    component.save.subscribe(saveSpy);

    fixture.componentRef.setInput(
      "event",
      eventWith("event-1", { organizer_name: "Independent Jam Crew" }),
    );
    fixture.detectChanges();

    expect(component.form.value.organizer_query).toBe("Independent Jam Crew");

    component.onSubmit();

    expect(saveSpy).toHaveBeenCalledOnce();
    expect(saveSpy.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        organizer: null,
        organizer_name: "Independent Jam Crew",
      }),
    );
  });

  it("defaults to outdoor and preserves an indoor choice when editing and saving", async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    expect(component.form.controls.is_outdoor.value).toBe(true);
    fixture.componentRef.setInput("event", eventWith("indoor", { is_outdoor: false }));
    fixture.detectChanges();
    expect(component.form.controls.is_outdoor.value).toBe(false);
    const saved = vi.fn();
    component.save.subscribe(saved);
    component.onSubmit();
    expect(saved).toHaveBeenCalledWith(expect.objectContaining({ is_outdoor: false }));
  });

  it("loads and serializes the event categories", async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    const saveSpy = vi.fn();
    component.save.subscribe(saveSpy);

    fixture.componentRef.setInput(
      "event",
      eventWith("event-1", {
        event_categories: ["camp", "competition"],
      }),
    );
    await fixture.whenStable();

    expect(component.form.controls["event_categories"].value).toEqual([
      "camp",
      "competition",
    ]);

    component.form.controls["event_categories"].setValue([
      "camp",
      "workshop",
    ]);
    await component.onSubmit();

    expect(saveSpy).toHaveBeenCalledOnce();
    expect(saveSpy.mock.calls[0][0].event_categories).toEqual([
      "camp",
      "workshop",
    ]);
  });

  it("serializes edited program plans and items on submit", async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    const saveSpy = vi.fn();
    component.save.subscribe(saveSpy);

    fixture.componentRef.setInput(
      "event",
      eventWith("event-1", {
        program: {
          active_plan_id: "main",
          plans: [
            {
              id: "main",
              label: "Main program",
              kind: "main",
              items: [
                {
                  id: "jam",
                  title: "Jam",
                  category: "jam",
                  start: "2026-06-01T10:00:00.000Z",
                  end: "2026-06-01T12:00:00.000Z",
                  spot_ref: { kind: "spot", id: "spot-1" },
                },
              ],
            },
          ],
        },
      }),
    );
    fixture.detectChanges();

    component.updateProgramItem("main", "jam", {
      title: "Open jam",
      linkedEventId: "linked-event",
    });
    component.updateProgramSpotSelections("main", "jam", [
      {
        kind: "inline_spot",
        id: "main-stage",
      },
      {
        kind: "custom_marker",
        id: "camp",
      },
    ]);
    component.onSubmit();

    expect(saveSpy).toHaveBeenCalledOnce();
    expect(saveSpy.mock.calls[0][0].program).toEqual(
      expect.objectContaining({
        active_plan_id: "main",
        plans: [
          expect.objectContaining({
            id: "main",
            label: "Main program",
            items: [
              expect.objectContaining({
                id: "jam",
                title: "Open jam",
                category: "jam",
                spot_ref: { kind: "inline_spot", id: "main-stage" },
                spot_refs: [
                  { kind: "inline_spot", id: "main-stage" },
                  { kind: "custom_marker", id: "camp" },
                ],
                linked_event_id: "linked-event",
              }),
            ],
          }),
        ],
      }),
    );
  });

  it("serializes series memberships and qualification paths on submit", async () => {
    const fixture = await setup();
    const component = fixture.componentInstance;
    const saveSpy = vi.fn();
    component.save.subscribe(saveSpy);

    fixture.componentRef.setInput(
      "event",
      eventWith("event-1", {
        series_ids: ["parkour-earth"],
        series_memberships: [
          {
            series_id: "parkour-earth",
            role: "qualifier",
            qualification_required: true,
            qualification_hint: "Swiss athletes qualify through Swiss Jam.",
            qualification_paths: [
              {
                id: "swiss-pathway",
                label: "Swiss pathway",
                requirement_mode: "any",
                requirements: [
                  {
                    kind: "program_item",
                    event_id: "swissjam26",
                    program_item_id: "swiss-parkour-championships",
                  },
                ],
              },
            ],
            qualifies_to: [
              {
                kind: "event",
                event_id: "parkour-earth-world-championships-2026",
              },
            ],
          },
        ],
      }),
    );
    fixture.detectChanges();

    component.updateQualificationPathRequirementMode(
      "membership-0",
      "swiss-pathway",
      "all",
    );
    component.onSubmit();

    expect(saveSpy).toHaveBeenCalledOnce();
    expect(saveSpy.mock.calls[0][0].series_ids).toEqual(["parkour-earth"]);
    expect(saveSpy.mock.calls[0][0].series_memberships).toEqual([
      expect.objectContaining({
        series_id: "parkour-earth",
        role: "qualifier",
        qualification_required: true,
        qualification_hint: "Swiss athletes qualify through Swiss Jam.",
        qualifies_to: [
          {
            kind: "event",
            event_id: "parkour-earth-world-championships-2026",
            program_item_id: undefined,
          },
        ],
        qualification_paths: [
          expect.objectContaining({
            id: "swiss-pathway",
            label: "Swiss pathway",
            requirement_mode: "all",
            requirements: [
              {
                kind: "program_item",
                event_id: "swissjam26",
                program_item_id: "swiss-parkour-championships",
              },
            ],
          }),
        ],
      }),
    ]);
  });
});
