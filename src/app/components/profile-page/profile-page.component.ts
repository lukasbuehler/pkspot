import {
  Component,
  inject,
  OnDestroy,
  OnInit,
  LOCALE_ID,
  Inject,
  ChangeDetectorRef,
  ChangeDetectionStrategy,
} from "@angular/core";
import {
  MatDialog,
  MatDialogConfig,
  MatDialogRef,
  MatDialogModule,
} from "@angular/material/dialog";
import { MatSnackBar } from "@angular/material/snack-bar";
import { ActivatedRoute, Router, RouterLink } from "@angular/router";
import { Post } from "../../../db/models/Post";
import { User } from "../../../db/models/User";
import { FollowRequestSchema } from "../../../db/schemas/UserSchema";
import { AuthenticationService } from "../../services/firebase/authentication.service";
import { from, Subscription, timeout } from "rxjs";
import { Timestamp } from "firebase/firestore";
import { FollowListComponent } from "../follow-list/follow-list.component";
import { StorageService } from "../../services/firebase/storage.service";
import { MatButton, MatIconButton } from "@angular/material/button";
import { FancyCounterComponent } from "../fancy-counter/fancy-counter.component";
import {
  MatCard,
  MatCardContent,
  MatCardHeader,
  MatCardSubtitle,
  MatCardTitle,
} from "@angular/material/card";
import { MatProgressSpinner } from "@angular/material/progress-spinner";
import { FollowingService } from "../../services/firebase/firestore/following.service";
import { UsersService } from "../../services/firebase/firestore/users.service";
import { PostsService } from "../../services/firebase/firestore/posts.service";
import { StructuredDataService } from "../../services/structured-data.service";
import { MetaTagService } from "../../services/meta-tag.service";
import { MatIconModule } from "@angular/material/icon";
import { MatTabsModule } from "@angular/material/tabs";
import { MatRippleModule } from "@angular/material/core";
import { BlockUserDialogComponent } from "../block-user-dialog/block-user-dialog.component";
import { UnblockUserDialogComponent } from "../unblock-user-dialog/unblock-user-dialog.component";
import { LocaleCode } from "../../../db/models/Interfaces";
import { countries } from "../../../scripts/Countries";
import { BadgeService } from "../../services/badge.service";
import { Badge } from "../../shared/badge-definitions";
import { MatTooltipModule } from "@angular/material/tooltip";
import { MatMenu, MatMenuItem, MatMenuTrigger } from "@angular/material/menu";
import { NgOptimizedImage } from "@angular/common";
import { PrivateSpotListsDialogComponent } from "../private-spot-lists-dialog/private-spot-lists-dialog.component";
import {
  BadgeCategoryDialogComponent,
  BadgeCategoryDialogData,
} from "../badge-category-dialog/badge-category-dialog.component";
import { AnalyticsService } from "../../services/analytics.service";
import {
  ProfileReportDialogComponent,
  ProfileReportDialogResult,
} from "../profile-report-dialog/profile-report-dialog.component";
import { AgeAssuranceService } from "../../services/age-assurance.service";
import { AgeEligibilityService } from "../../services/age-eligibility.service";
import { NotificationOptInService } from "../../services/notification-opt-in.service";
import { ContributionStatusNoteComponent } from "../contribution-status-note/contribution-status-note.component";
import {
  buildInstagramProfileUrl,
  buildTikTokProfileUrl,
  buildYouTubeProfileUrl,
  normalizeDiscordUrl,
} from "../../utils/profile-social-links";
import { trainingFeatureEnabled } from "../../features/training-feature";
import { MatBadge } from "@angular/material/badge";
import { NotificationCenterService } from "../../services/notification-center.service";

type ProfileSocialLink = {
  id: string;
  label: string;
  iconOnly: boolean;
  icon?: string;
  iconAsset?: string;
  url: string;
};

@Component({
  selector: "app-profile-page",
  templateUrl: "./profile-page.component.html",
  styleUrls: ["./profile-page.component.scss"],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatProgressSpinner,
    MatCard,
    MatCardContent,
    FancyCounterComponent,
    MatButton,
    MatIconButton,
    RouterLink,
    MatCardHeader,
    MatCardSubtitle,
    MatCardTitle,
    MatIconModule,
    MatTabsModule,
    MatDialogModule,
    MatRippleModule,
    MatTooltipModule,
    MatMenu,
    MatMenuItem,
    MatMenuTrigger,
    NgOptimizedImage,
    ContributionStatusNoteComponent,
    MatBadge,
  ],
})
export class ProfilePageComponent implements OnInit, OnDestroy {
  readonly trainingFeatureEnabled = trainingFeatureEnabled;
  readonly notificationCenter = inject(NotificationCenterService);
  private _structuredDataService = inject(StructuredDataService);
  /** Follows are for 16 and over; under 16 the follow parts are hidden. */
  readonly ageEligibility = inject(AgeEligibilityService);
  private _metaTagService = inject(MetaTagService);
  private _regionDisplayNames: Intl.DisplayNames | null = null;

  userId: string = "";
  user: User | null = null;
  isLoading: boolean = false;
  readonly fallbackProfileName = $localize`:@@profile.name.fallback:PK Spot user`;
  profileCountryName = "";
  profileStartDuration = "";

  postsFromUser: Post.Class[] = [];
  postsFromUserLoading: boolean = false;

  constructor(
    public followListDialog: MatDialog,
    private _authService: AuthenticationService,
    private _followingService: FollowingService,
    private _usersService: UsersService,
    private _postsService: PostsService,
    private _badgeService: BadgeService,
    private _route: ActivatedRoute,
    private _router: Router,
    private _snackbar: MatSnackBar,
    private _storageService: StorageService,
    private _analytics: AnalyticsService,
    private _notificationOptIn: NotificationOptInService,
    private _cdr: ChangeDetectorRef,
    public ageAssurance: AgeAssuranceService,
    @Inject(LOCALE_ID) public locale: LocaleCode
  ) {
    try {
      this._regionDisplayNames = new Intl.DisplayNames([locale], {
        type: "region",
      });
    } catch {
      this._regionDisplayNames = null;
    }
  }

  profilePicture: string = "";
  isMyProfile: boolean = false;
  loadingFollowing: boolean = false;
  isFollowing: boolean = false;
  isPendingFollowRequest: boolean = false;
  isIncomingFollowRequest: boolean = false;
  loadingIncomingFollowRequest: boolean = false;
  privateDataLoading: boolean = false;
  privateDataLoadFailed: boolean = false;
  /** A retry also failed, so the notice says the retry happened. */
  privateDataRetryFailed: boolean = false;
  savedSpotIds: string[] = [];
  visitedSpotIds: string[] = [];
  followRequestsLoading: boolean = false;
  followRequestsLoadFailed: boolean = false;
  followRequestsRetryFailed: boolean = false;
  followRequests: FollowRequestSchema[] = [];
  updatingFollowRequestIds = new Set<string>();

  createdSpotsCount: number = 0;
  editedSpotsCount: number = 0;
  mediaAddedCount: number = 0;
  followingCount: number = 0;
  isLoadingStats: boolean = false;

  badges: Badge[] = [];
  profileSocialLinks: ProfileSocialLink[] = [];

  countries = countries;
  blockedUsers: string[] = [];
  private _subscriptions = new Subscription();
  private _profileSubscriptions = new Subscription();
  private _privateDataSubscription: Subscription | null = null;
  private _privateDataUserId: string | null = null;
  private _followRequestsSubscription: Subscription | null = null;
  private _followRequestsUserId: string | null = null;
  private readonly _protectedProfileLoadTimeoutMs = 15_000;

  followDialogRef: MatDialogRef<FollowListComponent> | null = null;

  private dialogConfig: MatDialogConfig = {
    autoFocus: true,
    restoreFocus: true,
    disableClose: false,
    hasBackdrop: true,
    width: "600px",
    maxWidth: "95%",
    maxHeight: "80%",
  };

  private lastLoadedFollowing?: Timestamp;

  get hasProfileMetadata(): boolean {
    return !!(
      (this.user?.nationalityCode &&
        this.countries[this.user.nationalityCode]) ||
      this.profileStartDuration
    );
  }

  get totalContributions(): number {
    return (
      this.createdSpotsCount + this.editedSpotsCount + this.mediaAddedCount
    );
  }

  get isPrivateAccount(): boolean {
    return this.user?.accountPrivacy === "private";
  }

  get hasExpandedProfileAccess(): boolean {
    return this.user?.data?.profile_access !== "limited";
  }

  get followActionButtonType(): "filled" | "outlined" {
    return this.isFollowing || this.isPendingFollowRequest
      ? "outlined"
      : "filled";
  }

  ngOnInit(): void {
    // Subscribe to auth state changes first - this handles the case where
    // auth isn't ready on initial load (e.g., page refresh)
    // Skip the first emission (initial null from BehaviorSubject before auth loads)
    const authSub = this._authService.authState$.subscribe((authUser) => {
      const wasMyProfile = this.isMyProfile;
      if (authUser) {
        this.isMyProfile = this.userId === authUser.uid;
        this._syncPrivateDataSubscription();
        this._loadFollowRequests();

        // Load blocked users list for UI state
        if (authUser.data?.data?.blocked_users) {
          this.blockedUsers = authUser.data.data.blocked_users;
        } else {
          this.blockedUsers = [];
        }

        // If we're on /profile (no userID param) and didn't have a userId yet,
        // redirect to /u/{userId} for a shareable URL
        if (!this._route.snapshot.paramMap.get("userID") && authUser.uid) {
          this._router.navigate(["/u", authUser.uid], { replaceUrl: true });
          return;
        }
      } else {
        this.isMyProfile = false;
        this.isFollowing = false;
        this._syncPrivateDataSubscription();
        this._loadFollowRequests();

        // Auth has now loaded and user is null (not signed in)
        // If we're on /profile without a specific userID, redirect to account
        if (!this._route.snapshot.paramMap.get("userID") && !this.userId) {
          this._router.navigate(["/account"], {
            queryParams: { returnUrl: "/profile" },
          });
        }
      }
      if (
        this.userId &&
        wasMyProfile !== this.isMyProfile
      ) {
        this.loadProfile(this.userId);
      }
    });
    this._subscriptions.add(authSub);

    this._subscriptions.add(
      // Emits the current params right away, so this also does the first load.
      // /profile has no userID: it only redirects to /u/{uid} below and must
      // not load the profile first, or the page would render twice.
      this._route.paramMap.subscribe((params) => {
        const newUserId = params.get("userID") ?? "";
        if (newUserId && newUserId !== this.userId) {
          this.userId = newUserId;
          this.init();
        }
      })
    );

    if (!this._route.snapshot.paramMap.get("userID")) {
      // Show the spinner until the redirect, not an empty profile.
      this.isLoading = true;
      if (this._authService?.user?.uid) {
        // Auth is already ready (e.g., navigating within app) - redirect to shareable URL
        this._router.navigate(["/u", this._authService.user.uid], {
          replaceUrl: true,
        });
      }
    }
    // If neither, we wait for authState$ to provide the user
  }

  init() {
    this._profileSubscriptions.unsubscribe();
    this._profileSubscriptions = new Subscription();
    if (this._userSubscription) {
      this._userSubscription.unsubscribe();
      this._userSubscription = null;
    }

    // clear info
    this.user = null;
    this.postsFromUser = [];
    this.profilePicture = "";
    this.profileCountryName = "";
    this.profileStartDuration = "";
    this.isFollowing = false;
    this.isPendingFollowRequest = false;
    this.isIncomingFollowRequest = false;
    this.loadingIncomingFollowRequest = false;
    this.profileSocialLinks = [];
    this._resetFollowRequestsState();

    this.followingCount = 0;
    this.user = null; // Ensure user is null so UI shows loading or empty state correctly for counts that rely on user object
    // createdSpotsCount etc are derived from user object so they will reset when user is null

    if (this.userId) {
      // load stuff
      this.isMyProfile = this.userId === this._authService.user.uid;
      this._syncPrivateDataSubscription();
      this.loadProfile(this.userId);
    }

    if (this.followDialogRef) {
      this.followDialogRef.close();
    }
  }

  private _userSubscription: Subscription | null = null;

  loadProfile(userId: string) {
    this.isLoading = true;

    if (this._userSubscription) {
      this._userSubscription.unsubscribe();
      this._userSubscription = null;
    }
    const profile$ = this.isMyProfile
      ? this._usersService.getUserById(userId)
      : from(this._usersService.getAccessibleUserProfile(userId));
    this._userSubscription = profile$.subscribe(
      (user) => {
        if (!user) {
          this.profileSocialLinks = [];
          this.isLoading = false;
          this._cdr.detectChanges();
          return;
        }

        this.user = user;
        this.profileCountryName = this._localizedCountryName(
          user.nationalityCode
        );
        this.profileStartDuration = this._localizedStartYear(user.startDate);
        this.profileSocialLinks = this._buildProfileSocialLinks(user);
        this.isLoading = false;

        if (this.hasExpandedProfileAccess) {
          const personData =
            this._structuredDataService.generateUserPersonData(user);
          this._structuredDataService.addStructuredData("profile", personData);
          this._metaTagService.setUserMetaTags(user, `/u/${user.uid}`);
        }

        // Load the profile picture of this user
        if (this.user.profilePicture) {
          this.profilePicture = this.user.profilePicture.getPreviewImageSrc();
        }

        if (this.hasExpandedProfileAccess) {
          this.loadPostsForUser(userId);
        }

        // Check if this user follows the authenticated user

        let myUserId = this._authService.user.uid;
        if (myUserId) {
          this.loadingFollowing = true;
          const followingSub = this._followingService
            .isFollowingUser$(myUserId, userId)
            .subscribe(
              (isFollowing) => {
                this.loadingFollowing = false;
                this.isFollowing = isFollowing;
                this._cdr.detectChanges();
              },
              (err) => {
                this.loadingFollowing = false;
                console.error(
                  "There was an error checking if you follow this user"
                );
                console.error(err);
                this._cdr.detectChanges();
              }
            );
          this._profileSubscriptions.add(followingSub);

          if (!this.isMyProfile) {
            this.loadingIncomingFollowRequest = true;
            const requestSub = this._followingService
              .hasPendingFollowRequest$(myUserId, userId)
              .subscribe(
                (isPendingFollowRequest) => {
                  this.isPendingFollowRequest = isPendingFollowRequest;
                  this._cdr.detectChanges();
                },
                (err) => {
                  console.error(
                    "There was an error checking your follow request"
                  );
                  console.error(err);
                  this._cdr.detectChanges();
                }
              );
            this._profileSubscriptions.add(requestSub);

            const incomingRequestSub = this._followingService
              .hasIncomingFollowRequest$(myUserId, userId)
              .subscribe(
                (isIncomingFollowRequest) => {
                  this.isIncomingFollowRequest = isIncomingFollowRequest;
                  this.loadingIncomingFollowRequest = false;
                  this._cdr.detectChanges();
                },
                (err) => {
                  console.error(
                    "There was an error checking their follow request"
                  );
                  console.error(err);
                  this.loadingIncomingFollowRequest = false;
                  this._cdr.detectChanges();
                }
              );
            this._profileSubscriptions.add(incomingRequestSub);
          }
        }

        // Load User Stats
        this.isLoadingStats = true;

        // Stats are on the user profile (set by Cloud Functions)
        this.createdSpotsCount = this.hasExpandedProfileAccess
          ? this.user.data?.spot_creates_count ?? 0
          : 0;
        this.editedSpotsCount = this.hasExpandedProfileAccess
          ? this.user.data?.spot_edits_count ?? 0
          : 0;
        this.mediaAddedCount = this.hasExpandedProfileAccess
          ? this.user.data?.media_added_count ?? 0
          : 0;

        // IMPORTANT: following_count is on the user document.
        // We cannot count the collection directly for other users due to privacy rules.
        this.followingCount = this.hasExpandedProfileAccess
          ? this.user.data?.following_count ?? 0
          : 0;

        this.isLoadingStats = false;

        // Compute badges for this user
        this.badges = this.hasExpandedProfileAccess
          ? this._badgeService.getDisplayBadges(this.user.data)
          : [];
        this._loadFollowRequests();

        // Load the groups of this user
        // TODO
        this._cdr.detectChanges();
      },
      (err) => {
        console.error(err);
        this.isLoading = false;
        this._cdr.detectChanges();
      }
    );
    this._profileSubscriptions.add(this._userSubscription);
  }

  loadPostsForUser(userId: string) {
    this.postsFromUserLoading = true;
    const postsSub = this._postsService.getPostsFromUser(userId).subscribe(
      (postMap: Record<string, Post.Schema>) => {
        for (let postId in postMap) {
          let docIndex = this.postsFromUser.findIndex((post, index, obj) => {
            return post.id === postId;
          });
          if (docIndex >= 0) {
            // the document already exists already in this array
            const postSchema: Post.Schema = postMap[postId];
            this.postsFromUser[docIndex].updateData(postSchema);
          } else {
            // create and add new Post
            this.postsFromUser.push(new Post.Class(postId, postMap[postId]));
            this.postsFromUser.sort((a, b) => {
              if (b.timePosted && a.timePosted) {
                return b.timePosted.getTime() - a.timePosted.getTime();
              }
              return 0;
            });
          }
        }
        this.postsFromUserLoading = false;
        this._cdr.detectChanges();
      },
      (err) => {
        console.error(err);
        this.postsFromUserLoading = false;
        this._cdr.detectChanges();
      }
    );
    this._profileSubscriptions.add(postsSub);
  }

  followButtonClick(): void {
    if (
      this.loadingFollowing ||
      this.loadingIncomingFollowRequest ||
      !this.user ||
      this.isMyProfile
    ) {
      return;
    }
    this.loadingFollowing = true;

    if (this.user && !this.isMyProfile) {
      // Same order as the button label: "Unfollow" wins over "Accept".
      if (this._authService.user.uid && this.isFollowing) {
        // Already following this user, unfollow
        this._followingService
          .unfollowUser(this._authService.user.uid, this.userId)
          .then(() => {
            this.isFollowing = false;
            this.isPendingFollowRequest = false;
            this._completeFollowAction();
            this.init();
          })
          .catch((err) => {
            console.error(err);
            this._completeFollowAction();
            this._snackbar.open(
              $localize`:@@profile.unfollow_failed:Unfollowing did not work. Please try again.`,
              "OK",
              {
                verticalPosition: "bottom",
                horizontalPosition: "center",
              }
            );
          });
      } else if (this.isIncomingFollowRequest) {
        this._acceptIncomingFollowRequest();
      } else {
        // Not following this user, try to follow
        if (
          !this._authService.isSignedIn ||
          !this._authService.user.uid ||
          !this._authService.user.data?.data
        ) {
          this.loadingFollowing = false;
          this._snackbar.open($localize`:@@profile.snackbar.sign_in_to_follow:You need to log in to follow!`, $localize`:@@common.ok:OK`, {
            verticalPosition: "bottom",
            horizontalPosition: "center",
            duration: 5000,
          });
          return;
        }

        if (!this.user.data) {
          console.log("User data is null");
          this.loadingFollowing = false;
          return;
        }

        const wasPendingFollowRequest = this.isPendingFollowRequest;
        const wasPrivateAccount = this.isPrivateAccount;
        const followPromise = wasPendingFollowRequest
          ? this._followingService.cancelFollowRequest(
              this._authService.user.uid,
              this.userId
            )
          : wasPrivateAccount
            ? this._followingService.requestToFollowUser(
                this._authService.user.uid,
                this._authService.user.data.data,
                this.userId
              )
            : this._followingService.followUser(
                this._authService.user.uid,
                this._authService.user.data.data,
                this.userId,
                this.user.data
              );

        followPromise
          .then(() => {
            let outcome: string | null = null;
            if (wasPendingFollowRequest) {
              this.isPendingFollowRequest = false;
            } else if (wasPrivateAccount) {
              this.isPendingFollowRequest = true;
              outcome = $localize`:@@profile.follow_request_sent:Follow request sent.`;
            } else {
              this.isFollowing = true;
              const name = this.user?.displayName;
              outcome = name
                ? $localize`:@@profile.now_following:You now follow ${name}:name:.`
                : $localize`:@@profile.now_following_unnamed:You are now following.`;
              this.init();
            }
            this._completeFollowAction();
            if (outcome) {
              // One snackbar: confirm the follow first, then offer
              // notifications if they are still worth asking about.
              if (this._notificationOptIn.wouldPrompt("follow_activity")) {
                void this._notificationOptIn.maybePrompt("follow_activity", {
                  inline: true,
                  outcome,
                });
              } else {
                this._snackbar.open(outcome, "OK", {
                  duration: 3000,
                  verticalPosition: "bottom",
                  horizontalPosition: "center",
                });
              }
            }
          })
          .catch((err) => {
            console.error(err);
            this._completeFollowAction();
            this._snackbar.open(
              $localize`:@@profile.follow_failed:Following did not work. Please try again.`,
              "OK",
              {
                verticalPosition: "bottom",
                horizontalPosition: "center",
                duration: 5000,
              }
            );
          });
      }
    }
  }

  private _completeFollowAction(): void {
    this.loadingFollowing = false;
    this._cdr.markForCheck();
  }

  private _acceptIncomingFollowRequest(): void {
    const currentUserId = this._authService.user.uid;
    const currentUserData = this._authService.user.data?.data;
    const requester = this.user;
    if (!currentUserId || !currentUserData || !requester?.data) {
      this._completeFollowAction();
      this._snackbar.open(
        $localize`There was an error approving the follow request.`,
        "OK",
        { duration: 5000 },
      );
      return;
    }

    this._followingService
      .approveFollowRequest(currentUserId, currentUserData, {
        uid: requester.uid,
        display_name: requester.data.display_name,
      })
      .then(() => {
        // Approval adds their follow of me, not mine of them.
        this.isIncomingFollowRequest = false;
        this._snackbar.open(
          $localize`:@@notification_center.success.accepted:Follow request accepted`,
          "OK",
          {
            duration: 3000,
          },
        );
      })
      .catch((error) => {
        console.error("Failed to accept follow request", error);
        this._snackbar.open(
          $localize`There was an error approving the follow request.`,
          "OK",
          { duration: 5000 },
        );
      })
      .finally(() => this._completeFollowAction());
  }

  private _loadFollowRequests(force = false) {
    if (
      !force &&
      this.isMyProfile &&
      this._followRequestsUserId === this.userId &&
      !this.followRequestsLoadFailed
    ) {
      return;
    }

    this._resetFollowRequestsState();
    if (!this.isMyProfile || !this.userId) {
      return;
    }

    this._followRequestsUserId = this.userId;
    this.followRequestsLoading = true;
    this._followRequestsSubscription = this._followingService
      .getFollowRequestsForUser(this.userId)
      .pipe(timeout({ first: this._protectedProfileLoadTimeoutMs }))
      .subscribe(
        (requests) => {
          this.followRequests = requests;
          this.followRequestsLoading = false;
          this.followRequestsLoadFailed = false;
          this.followRequestsRetryFailed = false;
          this._cdr.detectChanges();
        },
        (error) => {
          console.error("Failed to load follow requests", error);
          this.followRequestsLoading = false;
          this.followRequestsLoadFailed = true;
          this._cdr.detectChanges();
        }
      );
  }

  private _resetFollowRequestsState(): void {
    this._followRequestsSubscription?.unsubscribe();
    this._followRequestsSubscription = null;
    this._followRequestsUserId = null;
    this.followRequests = [];
    this.followRequestsLoading = false;
    this.followRequestsLoadFailed = false;
    this.followRequestsRetryFailed = false;
  }

  retryFollowRequests() {
    this._loadFollowRequests(true);
    this.followRequestsRetryFailed = true;
  }

  approveFollowRequest(request: FollowRequestSchema) {
    if (!this.user?.data || this.updatingFollowRequestIds.has(request.uid)) {
      return;
    }

    this.updatingFollowRequestIds.add(request.uid);
    this._followingService
      .approveFollowRequest(this.userId, this.user.data, request)
      .then(() => {
        this.followRequests = this.followRequests.filter(
          (item) => item.uid !== request.uid
        );
        this._snackbar.open($localize`Follow request approved`, "OK", {
          duration: 3000,
        });
      })
      .catch((error) => {
        console.error("Failed to approve follow request", error);
        this._snackbar.open(
          $localize`There was an error approving the follow request.`,
          "OK",
          { duration: 5000 }
        );
      })
      .finally(() => {
        this.updatingFollowRequestIds.delete(request.uid);
        this._cdr.detectChanges();
      });
  }

  rejectFollowRequest(request: FollowRequestSchema) {
    if (!this.user?.data || this.updatingFollowRequestIds.has(request.uid)) {
      return;
    }

    this.updatingFollowRequestIds.add(request.uid);
    this._followingService
      .rejectFollowRequest(this.userId, request.uid)
      .then(() => {
        this.followRequests = this.followRequests.filter(
          (item) => item.uid !== request.uid
        );
        this._snackbar.open($localize`Follow request declined`, "OK", {
          duration: 3000,
        });
      })
      .catch((error) => {
        console.error("Failed to decline follow request", error);
        this._snackbar.open(
          $localize`There was an error declining the follow request.`,
          "OK",
          { duration: 5000 }
        );
      })
      .finally(() => {
        this.updatingFollowRequestIds.delete(request.uid);
        this._cdr.detectChanges();
      });
  }

  logOut() {
    this._authService
      .logUserOut()
      .then(() => {
        this._snackbar.open($localize`You were successfully signed out!`, "OK", {
          duration: 2000,
          horizontalPosition: "center",
          verticalPosition: "bottom",
        });
        this._router.navigate(["/account"]);
      })
      .catch(() => {
        this._snackbar.open(
          $localize`Error, there was a problem signing out!`,
          "Dismiss",
          {
            duration: 5000,
            horizontalPosition: "center",
            verticalPosition: "bottom",
          }
        );
      });
  }

  viewFollowers() {
    if (this.isMyProfile) {
      this.followDialogRef = this.followListDialog.open(FollowListComponent, {
        ...this.dialogConfig,
        data: {
          userId: this.userId,
          type: "followers",
          followUsers: [],
          displayName: this.user?.displayName || "User",
          isMyProfile: this.isMyProfile,
        },
      });
    }
  }

  viewFollowing() {
    if (this.isMyProfile) {
      this.followDialogRef = this.followListDialog.open(FollowListComponent, {
        ...this.dialogConfig,
        data: {
          userId: this.userId,
          type: "following",
          followUsers: [],
          displayName: this.user?.displayName || "User",
          isMyProfile: this.isMyProfile,
        },
      });
    }
  }

  openProfilePicture(): void {
    const picture = this.user?.profilePicture;
    if (!picture) {
      return;
    }

    import(
      "../profile-picture-dialog/profile-picture-dialog.component"
    ).then(({ ProfilePictureDialogComponent }) => {
      this.followListDialog.open(ProfilePictureDialogComponent, {
        data: {
          src: picture.getSrc(800),
          alt: this.user?.displayName
            ? `${this.user.displayName} profile picture`
            : $localize`Profile picture`,
        },
        hasBackdrop: true,
        maxWidth: "95vw",
        maxHeight: "95dvh",
        panelClass: "profile-picture-dialog-panel",
      });
    });
  }

  /** Opens every level of the clicked badge's category, with progress. */
  openBadgeDialog(badge: Badge) {
    const progress = this._badgeService.getCategoryProgress(
      this.user?.data,
      badge.category,
    );
    if (!progress) {
      return;
    }

    this.followListDialog.open<
      BadgeCategoryDialogComponent,
      BadgeCategoryDialogData
    >(BadgeCategoryDialogComponent, {
      ...this.dialogConfig,
      width: "min(560px, 96vw)",
      maxWidth: "96vw",
      maxHeight: "92dvh",
      data: { progress },
    });
  }

  openPrivateSpotListsDialog(initialTab: "saved" | "visited") {
    if (!this.isMyProfile) {
      return;
    }

    this.followListDialog.open(PrivateSpotListsDialogComponent, {
      ...this.dialogConfig,
      width: "min(840px, 96vw)",
      maxWidth: "96vw",
      height: "min(760px, 92dvh)",
      maxHeight: "92dvh",
      data: {
        savedSpotIds: this.savedSpotIds,
        visitedSpotIds: this.visitedSpotIds,
        initialTab,
      },
    });
  }

  private _syncPrivateDataSubscription(force = false) {
    if (
      !force &&
      this.isMyProfile &&
      this._privateDataUserId === this.userId &&
      !this.privateDataLoadFailed
    ) {
      return;
    }

    this._privateDataSubscription?.unsubscribe();
    this._privateDataSubscription = null;
    this._privateDataUserId = null;
    this.privateDataLoading = false;
    this.privateDataLoadFailed = false;
    this.savedSpotIds = [];
    this.visitedSpotIds = [];

    if (!this.isMyProfile || !this.userId) {
      return;
    }

    this._privateDataUserId = this.userId;
    this.privateDataLoading = true;
    this._privateDataSubscription = this._usersService
      .getPrivateData(this.userId)
      .pipe(timeout({ first: this._protectedProfileLoadTimeoutMs }))
      .subscribe(
        (privateData) => {
          this.savedSpotIds = Array.from(
            new Set((privateData?.bookmarks || []).filter((id) => !!id))
          );
          this.visitedSpotIds = Array.from(
            new Set((privateData?.visited_spots || []).filter((id) => !!id))
          );
          this.privateDataLoading = false;
          this.privateDataLoadFailed = false;
          this.privateDataRetryFailed = false;
          this._cdr.detectChanges();
        },
        (error) => {
          console.error("Failed to load private spot lists", error);
          this.privateDataLoading = false;
          this.privateDataLoadFailed = true;
          this._cdr.detectChanges();
        }
      );
  }

  retryPrivateData() {
    this._syncPrivateDataSubscription(true);
    this.privateDataRetryFailed = true;
  }

  toggleBlockUser() {
    if (!this.user || !this._authService.user.uid) return;

    const myId = this._authService.user.uid;
    const targetId = this.userId;

    if (this.isBlocked) {
      // Unblock
      this.followListDialog
        .open(UnblockUserDialogComponent)
        .afterClosed()
        .subscribe((result) => {
          if (result) {
            this._usersService
              .unblockUser(myId, targetId)
              .then(() => {
                this._setBlockedUsers(
                  (this.blockedUsers || []).filter((id) => id !== targetId)
                );
                this._snackbar.open($localize`:@@profile.snackbar.unblocked:User unblocked`, $localize`:@@common.ok:OK`, { duration: 3000 });
                // Reload profile to ensure clean state and avoid bugs where stats might be mixed up
                this.loadProfile(this.userId);
              })
              .catch((err) => {
                console.error(err);
                this._snackbar.open($localize`:@@profile.snackbar.unblock_failed:Error unblocking user`, $localize`:@@common.ok:OK`, {
                  duration: 3000,
                });
              });
          }
        });
    } else {
      // Block
      this.followListDialog
        .open(BlockUserDialogComponent)
        .afterClosed()
        .subscribe((result) => {
          if (result) {
            this._usersService
              .blockUser(myId, targetId)
              .then(() => {
                this._setBlockedUsers([...(this.blockedUsers || []), targetId]);
                this._snackbar.open($localize`:@@profile.snackbar.blocked:User blocked`, $localize`:@@common.ok:OK`, { duration: 3000 });
              })
              .catch((err) => {
                console.error(err);
                this._snackbar.open($localize`:@@profile.snackbar.block_failed:Error blocking user`, $localize`:@@common.ok:OK`, {
                  duration: 3000,
                });
              });
          }
        });
    }
  }

  openProfileReportDialog(): void {
    if (!this.user || this.isMyProfile) {
      return;
    }

    if (!this._authService.user.uid) {
      this._snackbar.open($localize`:@@profile.snackbar.sign_in_to_report:You need to log in to report a profile.`, $localize`:@@common.ok:OK`, {
        duration: 5000,
        horizontalPosition: "center",
        verticalPosition: "bottom",
      });
      return;
    }

    const reportedUser = {
      uid: this.userId,
      display_name: this.user.displayName,
      ...(this.user.data?.profile_picture
        ? { profile_picture: this.user.data.profile_picture }
        : {}),
    };

    this.followListDialog
      .open(ProfileReportDialogComponent, {
        ...this.dialogConfig,
        width: "min(560px, 95vw)",
        data: {
          reportedUser,
          displayName: this.user.displayName || $localize`:@@profile.report.this_user:this user`,
          sourcePath: this._router.url,
        },
      })
      .afterClosed()
      .subscribe((result?: ProfileReportDialogResult) => {
        if (!result?.reported) {
          return;
        }

        this._snackbar.open($localize`:@@profile.snackbar.report_submitted:Profile report submitted`, $localize`:@@common.ok:OK`, {
          duration: 3000,
        });

        if (result.blockUser) {
          this._blockProfileAfterReport();
        }
      });
  }

  private _blockProfileAfterReport(): void {
    const myId = this._authService.user.uid;
    const targetId = this.userId;
    if (!myId || !targetId || this.isBlocked) {
      return;
    }

    this._usersService
      .blockUser(myId, targetId)
      .then(() => {
        this._setBlockedUsers([...(this.blockedUsers || []), targetId]);
        this._snackbar.open($localize`:@@profile.snackbar.blocked:User blocked`, $localize`:@@common.ok:OK`, { duration: 3000 });
      })
      .catch((error) => {
        console.error(error);
        this._snackbar.open($localize`:@@profile.snackbar.block_failed:Error blocking user`, $localize`:@@common.ok:OK`, {
          duration: 3000,
        });
      });
  }

  /**
   * Replaces the blocked list here and on the signed-in user. A new array,
   * not an in-place push: the list is shared with the auth user, and this
   * OnPush page only shows the blocked state after a check is marked.
   */
  private _setBlockedUsers(ids: string[]): void {
    this.blockedUsers = Array.from(new Set(ids));
    if (this._authService.user.data?.data) {
      this._authService.user.data.data.blocked_users = this.blockedUsers;
    }
    this._cdr.markForCheck();
  }

  get isBlocked(): boolean {
    return this.blockedUsers?.includes(this.userId) ?? false;
  }

  private _buildProfileSocialLinks(user: User): ProfileSocialLink[] {
    const links: ProfileSocialLink[] = [];

    this._pushProfileSocialLink(links, {
      id: "instagram",
      label: "Instagram",
      iconOnly: true,
      iconAsset: "assets/logos/instagram.svg",
      url: buildInstagramProfileUrl(user.socials?.instagram_handle),
      campaign: "profile_social_instagram",
    });

    this._pushProfileSocialLink(links, {
      id: "youtube",
      label: "YouTube",
      iconOnly: true,
      icon: "smart_display",
      url: buildYouTubeProfileUrl(user.socials?.youtube_handle),
      campaign: "profile_social_youtube",
    });

    this._pushProfileSocialLink(links, {
      id: "tiktok",
      label: "TikTok",
      iconOnly: true,
      iconAsset: "assets/logos/tiktok.svg",
      url: buildTikTokProfileUrl(user.socials?.tiktok_handle),
      campaign: "profile_social_tiktok",
    });

    this._pushProfileSocialLink(links, {
      id: "discord",
      label: "Discord",
      iconOnly: true,
      iconAsset: "assets/logos/discord_white.svg",
      url: normalizeDiscordUrl(user.socials?.discord_url),
      campaign: "profile_social_discord",
    });

    for (const [index, custom] of (user.socials?.other ?? []).entries()) {
      this._pushProfileSocialLink(links, {
        id: `custom-${index}`,
        label: custom.name.trim() || "Link",
        iconOnly: false,
        icon: "link",
        url: this._normalizeExternalUrl(custom.url),
        campaign: "profile_social_custom",
      });
    }

    return links;
  }

  private _pushProfileSocialLink(
    links: ProfileSocialLink[],
    config: {
      id: string;
      label: string;
      iconOnly: boolean;
      icon?: string;
      iconAsset?: string;
      url: string | null;
      campaign: string;
    }
  ) {
    if (!config.url) {
      return;
    }

    const taggedUrl = this._analytics.addUtmToUrl(
      config.url,
      config.campaign,
      "profile"
    );
    if (!taggedUrl) {
      return;
    }

    links.push({
      id: config.id,
      label: config.label,
      iconOnly: config.iconOnly,
      icon: config.icon,
      iconAsset: config.iconAsset,
      url: taggedUrl,
    });
  }

  private _normalizeExternalUrl(value?: string | null): string | null {
    const trimmed = value?.trim();
    if (!trimmed) {
      return null;
    }

    const withProtocol = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
      ? trimmed
      : `https://${trimmed}`;

    try {
      const url = new URL(withProtocol);
      if (url.protocol !== "http:" && url.protocol !== "https:") {
        return null;
      }
      return url.toString();
    } catch (error) {
      console.warn("Invalid custom social URL", value, error);
      return null;
    }
  }

  isAdmin(): boolean {
    return this._authService.isAdmin();
  }

  ngOnDestroy(): void {
    this._structuredDataService.removeStructuredData("profile");
    this._subscriptions.unsubscribe();
    this._profileSubscriptions.unsubscribe();
    this._privateDataSubscription?.unsubscribe();
    this._privateDataSubscription = null;
    this._privateDataUserId = null;
    this._followRequestsSubscription?.unsubscribe();
    this._followRequestsSubscription = null;
    this._followRequestsUserId = null;
    this._userSubscription?.unsubscribe();
    this._userSubscription = null;
  }

  private _localizedCountryName(code: string | null): string {
    if (!code) {
      return "";
    }

    return (
      this._regionDisplayNames?.of(code) ??
      this.countries[code]?.name ??
      code
    );
  }

  /**
   * "Freerunner since 2019": a year reads correctly after "since" in every
   * language, unlike a duration ("seit 7 Jahre" needs the dative in German).
   */
  private _localizedStartYear(date: Date | null): string {
    if (!date || Number.isNaN(date.getTime())) {
      return "";
    }

    return new Intl.DateTimeFormat(this.locale, { year: "numeric" }).format(
      date
    );
  }

}
