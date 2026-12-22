import { TestBed } from "@angular/core/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GeoPoint } from "firebase/firestore";
import { BehaviorSubject, NEVER, of, throwError } from "rxjs";
import { SpotEditSchema } from "../../../../db/schemas/SpotEditSchema";
import { SpotId } from "../../../../db/schemas/SpotSchema";
import { AnalyticsService } from "../../analytics.service";
import { ConsentService } from "../../consent.service";
import { AuthenticationService } from "../authentication.service";
import { FirestoreAdapterService } from "../firestore-adapter.service";
import { FunctionsAdapterService } from "../functions-adapter.service";
import {
  spotEditAwaitsCommunityVote,
  spotEditAwaitsOrganizationReview,
  spotEditAwaitsReviewOutcome,
  isOutdatedSpotEditError,
  spotEditIsOpen,
  spotEditProcessingFailed,
  SpotEditsService,
  type SpotEditWithId,
  spotReviewOrganizationIds,
} from "./spot-edits.service";
import { UsersService } from "./users.service";
import { PlatformService } from "../../platform.service";

const createMockFirestoreAdapter = () => ({
  createDocumentId: vi.fn().mockReturnValue("generated-spot-id"),
  addDocument: vi.fn(),
  setDocument: vi.fn().mockResolvedValue(undefined),
  getDocument: vi.fn().mockResolvedValue({}),
  documentSnapshots: vi.fn(),
  collectionSnapshots: vi.fn(),
  getCollectionGroupWithMetadata: vi.fn(),
});

const createMockConsentService = () => ({
  hasConsent: vi.fn().mockReturnValue(true),
  executeWithConsent: vi.fn((fn: () => unknown) => Promise.resolve(fn())),
  executeWhenConsent: vi.fn((fn: () => unknown) => Promise.resolve(fn())),
  isSSR: vi.fn().mockReturnValue(false),
  isBrowser: vi.fn().mockReturnValue(true),
});

const createMockAnalyticsService = () => ({
  trackEvent: vi.fn(),
});

const createMockUsersService = () => ({
  getUserRefernceById: vi.fn().mockResolvedValue(null),
});

const createMockFunctionsAdapter = () => ({
  call: vi.fn().mockResolvedValue({
    ok: true,
    spotId: "generated-spot-id",
    editId: "create-edit-id",
    replayed: false,
  }),
});

const createMockAuthenticationService = () => ({
  authState$: new BehaviorSubject<{ uid: string; data?: { isAdmin?: boolean } } | null>(null),
  user: {
    data: {
      isAdmin: false,
    },
  },
});

const buildEdit = (
  id: string,
  userId: string,
  timestampSeconds: number
): SpotEditSchema & { id: string; path: string } => ({
  id,
  path: `spots/spot-${id}/edits/${id}`,
  target_type: "spot",
  target_id: `spot-${id}`,
  schema_version: 1,
  type: "UPDATE",
  timestamp: { seconds: timestampSeconds, nanoseconds: 0 } as SpotEditSchema["timestamp"],
  user: {
    uid: userId,
    display_name: "Test User",
  },
  data: {
    name: { en: `Edit ${id}` },
  },
});

describe("SpotEditsService", () => {
  let service: SpotEditsService;
  let mockFirestoreAdapter: ReturnType<typeof createMockFirestoreAdapter>;
  let mockUsersService: ReturnType<typeof createMockUsersService>;
  let mockAuthenticationService: ReturnType<typeof createMockAuthenticationService>;
  let mockFunctionsAdapter: ReturnType<typeof createMockFunctionsAdapter>;

  beforeEach(() => {
    mockFirestoreAdapter = createMockFirestoreAdapter();
    mockUsersService = createMockUsersService();
    mockAuthenticationService = createMockAuthenticationService();
    mockFunctionsAdapter = createMockFunctionsAdapter();

    TestBed.configureTestingModule({
      providers: [
        SpotEditsService,
        { provide: FirestoreAdapterService, useValue: mockFirestoreAdapter },
        { provide: UsersService, useValue: mockUsersService },
        { provide: AuthenticationService, useValue: mockAuthenticationService },
        { provide: FunctionsAdapterService, useValue: mockFunctionsAdapter },
        { provide: PlatformService, useValue: { getPlatform: () => "web" } },
        { provide: ConsentService, useValue: createMockConsentService() },
        { provide: AnalyticsService, useValue: createMockAnalyticsService() },
      ],
    });

    service = TestBed.inject(SpotEditsService);
  });

  it("queries a paginated collection group for edits from a single user", async () => {
    const cursor = { id: "cursor" };
    const edits = [buildEdit("a", "user-1", 2), buildEdit("b", "user-1", 1)];
    mockFirestoreAdapter.getCollectionGroupWithMetadata.mockResolvedValueOnce({
      data: edits,
      lastDoc: cursor,
    });

    const result = await service.getSpotEditsPageByUserId("user-1", 5, cursor);

    expect(mockFirestoreAdapter.getCollectionGroupWithMetadata).toHaveBeenCalledWith(
      "edits",
      [
        { fieldPath: "target_type", opStr: "==", value: "spot" },
        { fieldPath: "user.uid", opStr: "==", value: "user-1" },
      ],
      [
        { type: "orderBy", fieldPath: "timestamp_raw_ms", direction: "desc" },
        { type: "limit", limit: 5 },
      ],
      cursor
    );
    expect(result.lastDoc).toBe(cursor);
    expect(result.edits).toEqual([
      { edit: edits[0], spotId: "spot-a" },
      { edit: edits[1], spotId: "spot-b" },
    ]);
  });

  it("returns an empty page when the user has no public edits", async () => {
    mockFirestoreAdapter.getCollectionGroupWithMetadata.mockResolvedValueOnce({
      data: [],
      lastDoc: null,
    });

    const result = await service.getSpotEditsPageByUserId("user-without-edits");

    expect(result).toEqual({ edits: [], lastDoc: null });
  });

  it("splits pending moderation spot edits into vote and organization queues", async () => {
    const voteEdit = {
      ...buildEdit("vote", "user-1", 10),
      approved: false,
      visibility: "public",
      vote_summary: {
        yes_count: 1,
        no_count: 0,
        total_count: 1,
        ratio_yes_to_no: null,
        submitter_vote: "yes",
        eligible_for_auto_approval: false,
      },
    };
    const orgReviewEdit = {
      ...buildEdit("org", "user-2", 20),
      approved: false,
      visibility: "private",
      review_status: "pending",
      review_organization_ids: ["org-1"],
    };
    const createEdit = {
      ...buildEdit("create", "user-3", 30),
      type: "CREATE" as const,
      approved: false,
    };
    const approvedEdit = {
      ...buildEdit("approved", "user-4", 40),
      approved: true,
    };
    mockFirestoreAdapter.getCollectionGroupWithMetadata.mockResolvedValueOnce({
      data: [createEdit, voteEdit, approvedEdit, orgReviewEdit],
      lastDoc: null,
    });

    const result = await service.getPendingModerationSpotEditQueues(20);

    expect(mockFirestoreAdapter.getCollectionGroupWithMetadata).toHaveBeenCalledWith(
      "edits",
      [
        { fieldPath: "target_type", opStr: "==", value: "spot" },
        { fieldPath: "approved", opStr: "==", value: false },
      ],
      [{ type: "limit", limit: 20 }]
    );
    expect(result.voting).toEqual([{ edit: voteEdit, spotId: "spot-vote" }]);
    expect(result.organizationReview).toEqual([
      { edit: orgReviewEdit, spotId: "spot-org" },
    ]);
  });

  describe("edits of one Spot", () => {
    const publicFilter = [{ fieldPath: "visibility", opStr: "==", value: "public" }];
    const publicEdit = { ...buildEdit("public", "user-1", 1), visibility: "public" };
    const ownEdit = { ...buildEdit("own", "reader", 2), visibility: "private" };
    const reviewEdit = { ...buildEdit("review", "user-2", 3), visibility: "private" };

    const listEdits = (organizationIds: string[] = []) => {
      const lists: string[][] = [];
      const errors: unknown[] = [];
      service.getSpotEditsBySpotId$("spot-1", organizationIds).subscribe({
        next: (edits: SpotEditWithId[]) => lists.push(edits.map(({ id }) => id).sort()),
        error: (error: unknown) => errors.push(error),
      });
      return { lists, errors };
    };
    const settle = () => new Promise((resolve) => setTimeout(resolve));

    beforeEach(() => {
      mockFirestoreAdapter.collectionSnapshots.mockImplementation(
        (_path: string, filters?: Array<{ fieldPath: string }>) =>
          of(
            !filters
              ? [publicEdit, ownEdit, reviewEdit]
              : filters[0].fieldPath === "visibility"
                ? [publicEdit]
                : [ownEdit],
          ),
      );
      mockFunctionsAdapter.call.mockResolvedValue({
        edits: [{ spotId: "spot-1", editId: "review", edit: reviewEdit }],
      });
    });

    it("asks only for public edits while signed out", async () => {
      const { lists } = listEdits(["org-1"]);
      await settle();

      expect(lists.at(-1)).toEqual(["public"]);
      expect(mockFirestoreAdapter.collectionSnapshots.mock.calls).toEqual([
        ["spots/spot-1/edits", publicFilter],
      ]);
      expect(mockFunctionsAdapter.call).not.toHaveBeenCalled();
    });

    it("adds a person's own edits, and follows the session", async () => {
      mockFirestoreAdapter.getDocument.mockResolvedValue(null);
      const { lists } = listEdits(["org-1"]);
      mockAuthenticationService.authState$.next({ uid: "reader" });
      await settle();
      expect(lists.at(-1)).toEqual(["own", "public"]);
      expect(mockFunctionsAdapter.call).not.toHaveBeenCalled();

      mockAuthenticationService.authState$.next(null);
      await settle();
      expect(lists.at(-1)).toEqual(["public"]);
    });

    it("adds the edits a reviewer of any verifying organization may see", async () => {
      mockFirestoreAdapter.getDocument.mockImplementation(async (path: string) =>
        path === "organizations/org-2/members/reader" ? { role: "reviewer" } : null,
      );
      mockAuthenticationService.authState$.next({ uid: "reader" });
      const { lists } = listEdits(["org-1", "org-2"]);
      await settle();
      expect(lists.at(-1)).toEqual(["own", "public", "review"]);
      expect(mockFunctionsAdapter.call).toHaveBeenCalledWith("listOrganizationSpotEdits", {
        spotId: "spot-1",
      });

      // A failed refresh keeps the list, and later ones still arrive.
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      mockFunctionsAdapter.call
        .mockResolvedValueOnce({ ok: true })
        .mockRejectedValueOnce(new Error("offline"));
      await service.reviewVerifiedSpotEdit("spot-1", "other", "reject");
      await settle();
      expect(lists.at(-1)).toEqual(["own", "public", "review"]);

      mockFunctionsAdapter.call.mockResolvedValue({ edits: [] });
      await service.reviewVerifiedSpotEdit("spot-1", "review", "approve");
      await settle();
      expect(lists.at(-1)).toEqual(["own", "public"]);
    });

    it("loads everything for an admin", async () => {
      mockAuthenticationService.authState$.next({ uid: "boss", data: { isAdmin: true } });
      const { lists } = listEdits();
      await settle();
      expect(lists.at(-1)).toEqual(["own", "public", "review"]);
      expect(mockFirestoreAdapter.collectionSnapshots.mock.calls).toEqual([
        ["spots/spot-1/edits", undefined],
      ]);
    });

    it("keeps the public edits when the other lists fail or hang", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      mockFirestoreAdapter.collectionSnapshots.mockImplementation(
        (_path: string, filters: Array<{ fieldPath: string }>) =>
          filters[0].fieldPath === "visibility"
            ? of([publicEdit])
            : throwError(() => new Error("denied")),
      );
      mockFirestoreAdapter.getDocument.mockReturnValue(new Promise(() => undefined));
      mockAuthenticationService.authState$.next({ uid: "reader" });
      const { lists, errors } = listEdits(["org-1"]);
      await settle();
      expect(lists.at(-1)).toEqual(["public"]);
      expect(errors).toEqual([]);
    });

    it("keeps waiting for the public edits", () => {
      mockFirestoreAdapter.collectionSnapshots.mockReturnValue(NEVER);
      expect(listEdits().lists).toEqual([]);
    });
  });

  it("lists an organization's review requests through the server", async () => {
    const edit = buildEdit("open", "user-1", 1);
    mockFunctionsAdapter.call.mockResolvedValueOnce({
      edits: [{ spotId: "spot-1", editId: "open", edit }],
    });
    await expect(service.getPendingOrganizationReviewEdits("org-2")).resolves.toEqual([
      { spotId: "spot-1", edit },
    ]);
    expect(mockFunctionsAdapter.call).toHaveBeenCalledWith("listOrganizationSpotEdits", {
      organizationId: "org-2",
    });
  });

  it("counts neither approved nor rejected edits as open", () => {
    const edit = buildEdit("edit", "user-1", 1);
    expect(spotEditIsOpen({ ...edit, approved: false })).toBe(true);
    expect(spotEditIsOpen({ ...edit, approved: true })).toBe(false);
    expect(spotEditIsOpen({ ...edit, approved: false, review_status: "rejected" })).toBe(false);
  });

  it("knows who reviews a Spot: its manager, otherwise its verifiers", () => {
    const stewardship = { organization_ids: ["org-1", "org-2"] } as never;
    expect(spotReviewOrganizationIds({ stewardship })).toEqual(["org-1", "org-2"]);
    expect(
      spotReviewOrganizationIds({ stewardship, management: { organization_id: "boss" } as never }),
    ).toEqual(["boss"]);
    expect(spotReviewOrganizationIds({})).toEqual([]);
  });

  it("recognizes a refused outdated approval on the web and in the apps", () => {
    expect(isOutdatedSpotEditError({ code: "functions/aborted" })).toBe(true);
    expect(isOutdatedSpotEditError({ status: "ABORTED" })).toBe(true);
    expect(isOutdatedSpotEditError({ code: "functions/internal" })).toBe(false);
    expect(isOutdatedSpotEditError(undefined)).toBe(false);
  });

  it("distinguishes pending review from immediate approval", () => {
    expect(
      spotEditAwaitsReviewOutcome({
        ...buildEdit("org", "user-1", 1),
        review_status: "pending",
        processing_status: "PENDING_STEWARD_REVIEW",
      }),
    ).toBe(true);
    expect(
      spotEditAwaitsReviewOutcome({
        ...buildEdit("vote", "user-1", 1),
        processing_status: "VOTING_FORCED_TEST",
      }),
    ).toBe(true);
    expect(
      spotEditAwaitsReviewOutcome({
        ...buildEdit("immediate", "user-1", 1),
        approved: true,
        processing_status: "APPROVED_IMMEDIATE",
        decision_source: "automatic_immediate",
      }),
    ).toBe(false);
  });

  it("recognizes an open community vote without treating organization review as voting", () => {
    expect(
      spotEditAwaitsCommunityVote({
        ...buildEdit("vote", "user-1", 1),
        approved: false,
        processing_status: "VOTING_OPEN",
      }),
    ).toBe(true);
    expect(
      spotEditAwaitsCommunityVote({
        ...buildEdit("organization-review", "user-1", 1),
        approved: false,
        review_status: "pending",
        processing_status: "PENDING_STEWARD_REVIEW",
      }),
    ).toBe(false);
  });

  it("recognizes terminal processing failures", () => {
    expect(spotEditProcessingFailed({
      ...buildEdit("failed", "user-1", 1),
      processing_status: "ERROR",
    })).toBe(true);
    expect(spotEditProcessingFailed({
      ...buildEdit("voting-failed", "user-1", 1),
      processing_status: "VOTING_ERROR",
    })).toBe(true);
    expect(spotEditProcessingFailed({
      ...buildEdit("approved", "user-1", 1),
      processing_status: "APPROVED_IMMEDIATE",
    })).toBe(false);
  });

  it("waits for the server disposition before deciding whether to prompt", async () => {
    const initial = buildEdit("pending", "user-1", 1);
    mockFirestoreAdapter.documentSnapshots.mockReturnValue(
      of(initial, {
        ...initial,
        approved: false,
        processing_status: "PENDING_MANAGEMENT_REVIEW",
        review_status: "pending",
        processed_at: initial.timestamp,
      }),
    );

    await expect(
      service.waitForReviewOutcomeDisposition("spot-1", "edit-1"),
    ).resolves.toBe(true);

    mockFirestoreAdapter.documentSnapshots.mockReturnValue(
      of(initial, {
        ...initial,
        approved: true,
        processing_status: "APPROVED_IMMEDIATE",
        decision_source: "automatic_immediate",
        processed_at: initial.timestamp,
      }),
    );

    await expect(
      service.waitForReviewOutcomeDisposition("spot-1", "edit-2"),
    ).resolves.toBe(false);
  });

  it("distinguishes organization review from an immediately approved edit", () => {
    const pending = {
      ...buildEdit("pending-org", "user-1", 1),
      review_status: "pending" as const,
      review_kind: "stewarded" as const,
      processing_status: "PENDING_STEWARD_REVIEW",
    };
    const approved = {
      ...pending,
      approved: true,
      review_status: "approved" as const,
      processing_status: "APPROVED_IMMEDIATE",
    };

    expect(spotEditAwaitsOrganizationReview(pending)).toBe(true);
    expect(spotEditAwaitsOrganizationReview(approved)).toBe(false);
  });

  it("creates new spots only through the idempotent callable", async () => {
    const result = await service.createSpotWithEdit(
      {
        name: { en: "New Spot" },
        location_raw: { lat: 47.3769, lng: 8.5417 },
        rating: 5,
      },
      "submission_1234567890"
    );

    expect(result).toEqual({
      spotId: "generated-spot-id",
      editId: "create-edit-id",
    });
    expect(mockFunctionsAdapter.call).toHaveBeenCalledWith(
      "createSpotSubmission",
      {
        submissionId: "submission_1234567890",
        data: expect.objectContaining({
          name: { en: "New Spot" },
          location_raw: { lat: 47.3769, lng: 8.5417 },
        }),
        client: { platform: "web", appVersion: expect.any(String) },
      },
    );
    expect(mockFirestoreAdapter.setDocument).not.toHaveBeenCalled();
    expect(mockFirestoreAdapter.addDocument).not.toHaveBeenCalled();
  });

  it.each([null, 25] as const)(
    "omits server-owned recent activity (%s) from creation and update payloads",
    async (activity) => {
      const spotData = {
        name: { en: "Activity regression" },
        location_raw: { lat: 47.3769, lng: 8.5417 },
        recent_activity_min_30d: activity,
      };
      await service.createSpotWithEdit(spotData, "activity_submission_1234");
      expect(mockFunctionsAdapter.call).toHaveBeenCalledWith(
        "createSpotSubmission",
        expect.objectContaining({ data: {
          name: spotData.name,
          location_raw: spotData.location_raw,
        } }),
      );

      await service.createSpotUpdateEdit("spot-1", spotData, {
        uid: "user-1", display_name: "Test User",
      });
      expect(mockFirestoreAdapter.addDocument).toHaveBeenCalledWith(
        "spots/spot-1/edits",
        expect.objectContaining({ data: {
          name: spotData.name,
          location_raw: spotData.location_raw,
        } }),
      );
      // Filtering a write must not remove the value from the read model.
      expect(spotData.recent_activity_min_30d).toBe(activity);
    },
  );

  it("sends CREATE edits with clean location-only payloads", async () => {
    await service.createSpotWithEdit(
      {
        name: { en: "Location Only Park" },
        location: new GeoPoint(47.5596, 7.5886),
        media: [],
        type: "park",
        access: "public",
        amenities: {
          covered: undefined,
          lit: true,
        },
      },
      "submission_abcdefghij"
    );

    expect(mockFunctionsAdapter.call).toHaveBeenCalledWith(
      "createSpotSubmission",
      expect.objectContaining({
        data: {
          name: { en: "Location Only Park" },
          location: { latitude: 47.5596, longitude: 7.5886 },
          location_raw: { lat: 47.5596, lng: 7.5886 },
          media: [],
          type: "park",
          access: "public",
          amenities: {
            lit: true,
          },
        },
      }),
    );
  });

  it("does not send spot organization relationship metadata through normal update edits", async () => {
    mockFirestoreAdapter.addDocument.mockResolvedValueOnce("edit-id");

    await service.createSpotUpdateEdit(
      "spot-1" as never,
      {
        name: { en: "Verified Spot" },
        stewardship: {
          organization_ids: ["pkspot", "wpf"],
          organizations: {},
        },
        management: {
          status: "managed",
          organization_id: "pkspot",
          organization: {
            id: "pkspot",
            name: "PK Spot",
            slug: "pkspot",
          },
          managed_by_user_id: "admin-user",
          managed_at: {} as never,
          lock_edits: true,
        },
        verification: {
          status: "verified",
          organization_id: "pkspot",
          organization: {
            id: "pkspot",
            name: "PK Spot",
            slug: "pkspot",
          },
          verified_by_user_id: "admin-user",
          verified_at: {} as never,
          lock_edits: true,
        },
      },
      { uid: "user-1", display_name: "Test User" }
    );

    expect(mockFirestoreAdapter.addDocument).toHaveBeenCalledWith(
      "spots/spot-1/edits",
      expect.objectContaining({
        type: "UPDATE",
        data: {
          name: { en: "Verified Spot" },
        },
      })
    );
  });

  it("keeps slug in normal update edits so preferred URL changes are submitted", async () => {
    mockFirestoreAdapter.addDocument.mockResolvedValueOnce("edit-id");

    await service.createSpotUpdateEdit(
      "spot-1" as never,
      {
        slug: "new-preferred-url",
      },
      { uid: "user-1", display_name: "Test User" },
      {
        slug: "old-preferred-url",
      }
    );

    expect(mockFirestoreAdapter.addDocument).toHaveBeenCalledWith(
      "spots/spot-1/edits",
      expect.objectContaining({
        type: "UPDATE",
        data: {
          slug: "new-preferred-url",
        },
        prevData: {
          slug: "old-preferred-url",
        },
      })
    );
  });

  it("does not route legacy-only verified spots into private organization review", async () => {
    mockFirestoreAdapter.getDocument.mockResolvedValueOnce({
      verification: {
        status: "verified",
        organization_id: "pkspot",
        organization: {
          id: "pkspot",
          name: "PK Spot",
          slug: "pkspot",
        },
        verified_by_user_id: "admin-user",
        verified_at: {} as never,
        lock_edits: true,
      },
    });
    mockFirestoreAdapter.addDocument.mockResolvedValueOnce("edit-id");

    await service.addSpotEdit("spot-1", {
      type: "UPDATE",
      timestamp: {} as SpotEditSchema["timestamp"],
      timestamp_raw_ms: 1,
      user: { uid: "user-1", display_name: "Test User" },
      data: {
        name: { en: "Legacy Verified Spot Edit" },
      },
    });

    expect(mockFirestoreAdapter.addDocument).toHaveBeenCalledWith(
      "spots/spot-1/edits",
      expect.objectContaining({
        visibility: "public",
      })
    );
  });

  it("treats empty update edits as a no-op", async () => {
    const editId = await service.addSpotEdit("spot-1", {
      type: "UPDATE",
      timestamp: {} as SpotEditSchema["timestamp"],
      timestamp_raw_ms: 1,
      user: { uid: "user-1", display_name: "Test User" },
      data: {},
    });

    expect(editId).toBe("");
    expect(mockFirestoreAdapter.addDocument).not.toHaveBeenCalled();
  });

  it("strips iconic spot changes from non-admin update edits", async () => {
    mockFirestoreAdapter.addDocument.mockResolvedValueOnce("edit-id");

    await service.createSpotUpdateEdit(
      "spot-1" as SpotId,
      {
        name: { en: "Updated Park" },
        is_iconic: true,
      },
      { uid: "user-1", display_name: "Test User" }
    );

    expect(mockFirestoreAdapter.addDocument).toHaveBeenCalledWith(
      "spots/spot-1/edits",
      expect.objectContaining({
        data: {
          name: { en: "Updated Park" },
        },
      })
    );
  });

  it("keeps iconic spot changes in admin update edits", async () => {
    mockAuthenticationService.user.data.isAdmin = true;
    mockFirestoreAdapter.addDocument.mockResolvedValueOnce("edit-id");

    await service.createSpotUpdateEdit(
      "spot-1" as SpotId,
      {
        is_iconic: true,
      },
      { uid: "admin-1", display_name: "Admin User" }
    );

    expect(mockFirestoreAdapter.addDocument).toHaveBeenCalledWith(
      "spots/spot-1/edits",
      expect.objectContaining({
        data: {
          is_iconic: true,
        },
      })
    );
  });

  it("recursively removes undefined values from edit documents", async () => {
    mockFirestoreAdapter.addDocument.mockResolvedValueOnce("edit-id");

    await service.addSpotEdit("spot-1", {
      type: "CREATE",
      timestamp: {} as SpotEditSchema["timestamp"],
      timestamp_raw_ms: 1,
      user: {
        uid: "user-1",
        display_name: undefined,
      },
      data: {
        name: {
          en: "Undefined Cleanup Park",
          de: undefined,
        },
        amenities: {
          covered: undefined,
          lit: false,
        },
        media: [],
      },
      prevData: undefined,
    } as unknown as SpotEditSchema);

    expect(mockFirestoreAdapter.addDocument).toHaveBeenCalledWith(
      "spots/spot-1/edits",
      {
        visibility: "public",
        type: "CREATE",
        timestamp: {},
        timestamp_raw_ms: 1,
        user: {
          uid: "user-1",
        },
        target_type: "spot",
        target_id: "spot-1",
        schema_version: 1,
        data: {
          name: {
            en: "Undefined Cleanup Park",
          },
          amenities: {
            lit: false,
          },
          media: [],
        },
      }
    );
  });

  it("hydrates email-like edit user display names from the current profile before writing", async () => {
    mockUsersService.getUserRefernceById.mockResolvedValueOnce({
      uid: "user-1",
      display_name: "Profile Name",
      profile_picture: "profile.jpg",
    });
    mockFirestoreAdapter.addDocument.mockResolvedValueOnce("edit-id");

    await service.addSpotEdit("spot-1", {
      type: "UPDATE",
      timestamp: {} as SpotEditSchema["timestamp"],
      timestamp_raw_ms: 1,
      user: {
        uid: "user-1",
        display_name: "person@example.test",
      },
      data: {
        name: {
          en: "Updated Park",
        },
      },
    });

    expect(mockUsersService.getUserRefernceById).toHaveBeenCalledWith("user-1");
    expect(mockFirestoreAdapter.addDocument).toHaveBeenCalledWith(
      "spots/spot-1/edits",
      expect.objectContaining({
        user: {
          uid: "user-1",
          display_name: "Profile Name",
          profile_picture: "profile.jpg",
        },
      })
    );
  });

  it("strips email-like edit user display names when no profile name can be loaded", async () => {
    mockUsersService.getUserRefernceById.mockResolvedValueOnce(null);
    mockFirestoreAdapter.addDocument.mockResolvedValueOnce("edit-id");

    await service.addSpotEdit("spot-1", {
      type: "UPDATE",
      timestamp: {} as SpotEditSchema["timestamp"],
      timestamp_raw_ms: 1,
      user: {
        uid: "user-1",
        display_name: "person@example.test",
      },
      data: {
        name: {
          en: "Updated Park",
        },
      },
    });

    expect(mockFirestoreAdapter.addDocument).toHaveBeenCalledWith(
      "spots/spot-1/edits",
      expect.objectContaining({
        user: {
          uid: "user-1",
        },
      })
    );
  });
});
