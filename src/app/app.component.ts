import { BuildBannerComponent } from "./components/build-banner/build-banner.component";
import { NavigationProgressComponent } from "./components/navigation-progress/navigation-progress.component";
import { FabMenuComponent, type FabMenuAction } from "./components/fab-menu/fab-menu.component";
import { EmbedConsentGateComponent } from "./components/embedding/embed-consent-gate/embed-consent-gate.component";
import {
  afterNextRender,
  AfterViewInit,
  ApplicationRef,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  PLATFORM_ID,
  OnInit,
  signal,
  TemplateRef,
  ViewChild,
  WritableSignal,
  NgZone,
  ChangeDetectionStrategy,
  effect,
  untracked,
} from "@angular/core";
import {
  trigger,
  transition,
  style,
  animate,
  state,
} from "@angular/animations";
import { Injector } from "@angular/core";
import {
  Router,
  RouterLink,
  RouterOutlet,
  ActivatedRoute,
  NavigationEnd,
  NavigationStart,
  NavigationCancel,
  NavigationError,
  RoutesRecognized,
  GuardsCheckStart,
  GuardsCheckEnd,
  ResolveStart,
  ResolveEnd,
  RouteConfigLoadStart,
  RouteConfigLoadEnd,
  RouterModule,
} from "@angular/router";
import { filter, map } from "rxjs/operators";
import { takeUntilDestroyed, toSignal } from "@angular/core/rxjs-interop";
import { AuthenticationService } from "./services/firebase/authentication.service";
import { StorageService } from "./services/firebase/storage.service";
import { ResponsiveService } from "./services/responsive.service";
import { environment } from "../environments/environment.default";
import { isBot } from "../scripts/Helpers";
import { isAcceptanceFreePath, isEmbeddedPath, withoutLocalePrefix } from "./startup/welcome-policy";
import { EARLY_WELCOME_CONTEXT } from "./startup/welcome-acceptance";
import { WELCOME_DIALOG_OPTIONS } from "./startup/welcome-dialog-options";
import {
  DOCUMENT,
  Location,
  NgOptimizedImage,
  PathLocationStrategy,
  isPlatformServer,
} from "@angular/common";
import { MatButtonModule } from "@angular/material/button";
import { MatIcon, MatIconRegistry } from "@angular/material/icon";
import {
  MatMenu,
  MatMenuItem,
  MatMenuModule,
} from "@angular/material/menu";
import { MatToolbar } from "@angular/material/toolbar";
import { CdkScrollable } from "@angular/cdk/scrolling";
import { NavRailContentComponent } from "./components/nav-rail-content/nav-rail-content.component";
import { Mat3NavButtonComponent } from "./components/mat3-nav-button/mat3-nav-button.component";
import { NavRailComponent } from "./components/nav-rail/nav-rail.component";
import { NavRailContainerComponent } from "./components/nav-rail-container/nav-rail-container.component";
import { WelcomeDialogComponent } from "./components/welcome-dialog/welcome-dialog.component";
import { WelcomePrerenderComponent } from "./components/welcome-prerender/welcome-prerender.component";
import { WhatsNewDialogComponent } from "./components/whats-new-dialog/whats-new-dialog.component";
import { WHATS_NEW_RELEASE, WHATS_NEW_STORAGE_KEY, welcomeScreenFor } from "./services/whats-new";
import { MatDialog } from "@angular/material/dialog";
import { isKnownUiLocalePrefix } from "./config/ui-locales";
import { MatSnackBar } from "@angular/material/snack-bar";
import { WebSite } from "schema-dts";
import { StructuredDataService } from "./services/structured-data.service";
import { StorageImage } from "../db/models/Media";
import { PlatformService } from "./services/platform.service";
// import { SelectLanguageDialogComponent } from "./components/select-language-dialog/select-language-dialog.component";
import { firstValueFrom } from "rxjs";
import { AnalyticsService } from "./services/analytics.service";
import { completedNavigations } from "./shared/completed-navigations";
import { ConsentService } from "./services/consent.service";
import {
  Capacitor,
  SystemBars,
  SystemBarType,
  SystemBarsStyle,
} from "@capacitor/core";
import { App } from "@capacitor/app";
import { SplashScreen } from "@capacitor/splash-screen";
import { BackHandlingService } from "./services/back-handling.service";
import { CheckInService } from "./services/check-in.service";
import { MatProgressSpinnerModule } from "@angular/material/progress-spinner";
import { CheckInFlowService } from "./services/check-in-flow.service";
import { SpotId } from "../db/schemas/SpotSchema";
import { MetaTagService } from "./services/meta-tag.service";
import { KeyboardService } from "./services/keyboard.service";
import { AppUpdateService } from "./services/app-update.service";
import { AppUpdateRequiredComponent } from "./components/app-update-required/app-update-required.component";
import type { ContentType } from "./resolvers/content.resolver";
import { APP_LINKS } from "./shared/app-links";
import { buildUnembeddedUrlFromHref } from "./shared/embedded-url";
import { loggableHref } from "./shared/loggable-href";
import { MapPerformanceProfilerService } from "./services/map-performance-profiler.service";
import { AppSettingsService } from "./services/app-settings.service";
import { ThemeService } from "./services/theme.service";
import type { Theme } from "./shared/theme";
import { UiLanguageService } from "./services/ui-language.service";
import { AppCheckFailureWarningService } from "./services/firebase/app-check-failure-warning.service";
import { trainingFeatureEnabled } from "./features/training-feature";
import { supportShopFeatureEnabled } from "./features/support-shop-feature";
import {
  desktopNavigationSlotCount,
  splitNavigationOverflow,
  type NavigationOverflow,
} from "./features/navbar-overflow";
import { MyEventContextService } from "./services/my-event-context.service";
import { NativeTabBarService } from "./services/native-tab-bar.service";
import { NotificationCenterService } from "./services/notification-center.service";
import { navigationAccessibleLabel } from "./components/mat3-nav-button/mat3-nav-button.component";
import { nativeTabBarOwnsNavigation } from "./features/native-tab-bar";

interface ButtonBase {
  id: string;
  name: string;
  icon: string;
  overflowPriority: number;
  image?: string;
  active?: boolean;
  liveIndicator?: boolean;
  /** Unread items behind this destination. */
  badgeCount?: number;
  /** Spoken name when it says more than `name` (live event, unread count). */
  ariaLabel?: string;
  alwaysVisible?: boolean;
}

interface LinkButton extends ButtonBase {
  link: string;
  function?: never;
}

interface FunctionButton extends ButtonBase {
  function: () => void;
  link?: never;
}

type NavbarButton = (LinkButton | FunctionButton) & {
  spacerBefore?: boolean;
};

type NavbarButtonConfig = NavbarButton[];

interface NavigationPerfEntry {
  startedAt: number;
  url: string;
  lastPhaseAt: number;
}

interface DesktopNavigationRailMeasurement {
  leadingHeightWithoutLanguage: number;
  languageFooterHeight: number;
  buttonStep: number;
}

type NavigationPerfDetails = Record<string, unknown>;

@Component({
  selector: "app-root",
  host: {
    "(window:resize)": "onResize()",
    "[class.has-floating-bottom-navigation]": "usesFloatingBottomNavigation()",
    "[class.has-navigation-rail]": "usesNavigationRail()",
    "[class.has-native-tab-bar]": "usesNativeTabBar()",
    "[class.immersive-map-route]": "isImmersiveMapRoute()",
    "[class.event-map-route]": "isEventMapRoute()",
  },
  templateUrl: "./app.component.html",
  styleUrls: ["./app.component.scss"],
  imports: [
    EmbedConsentGateComponent,
    BuildBannerComponent,
    NavigationProgressComponent,
    AppUpdateRequiredComponent,
    WelcomePrerenderComponent,
    FabMenuComponent,
    MatProgressSpinnerModule,
    NavRailContainerComponent,
    NavRailComponent,
    RouterLink,
    NavRailContentComponent,
    RouterOutlet,
    MatToolbar,
    MatMenu,
    MatMenuItem,
    MatIcon,
    Mat3NavButtonComponent,
    NgOptimizedImage,
    MatMenuModule,
    RouterModule,
    MatButtonModule,
    CdkScrollable,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  animations: [
    trigger("slideVertical", [
      transition(
        ":enter",
        [
          style({
            opacity: 0,
            transform: "translateY({{startPos}})",
          }),
          animate(
            "0.5s cubic-bezier(0.25, 0.8, 0.25, 1)",
            style({ opacity: 1, transform: "translateY(0)" }),
          ),
        ],
        { params: { startPos: "100%" } },
      ),
      transition(":leave", [
        animate(
          "0.3s ease-in",
          style({ opacity: 0, transform: "translateY({{startPos}})" }),
        ),
      ]),
    ]),
  ],
})
export class AppComponent implements OnInit, AfterViewInit {
  /** App paths (without locale) that carry the site identity structured data. */
  private static readonly SITE_IDENTITY_PATHS = new Set(["/", "/map", "/about", "/download"]);

  readonly dialog = inject(MatDialog);
  private _snackbar = inject(MatSnackBar);
  private _structuredDataService = inject(StructuredDataService);
  private _appRef = inject(ApplicationRef);
  private readonly _destroyRef = inject(DestroyRef);
  private readonly _document = inject(DOCUMENT);
  readonly responsive = inject(ResponsiveService);
  private readonly _platformService = inject(PlatformService);
  /** Created here so the theme follows the setting and the device from the start. */
  private readonly _theme = inject(ThemeService);
  private readonly _uiLanguageService = inject(UiLanguageService);

  // Inject AuthService immediately to ensure auth state restoration works
  private _authService = inject(AuthenticationService);
  public get authService(): AuthenticationService {
    return this._authService;
  }

  // Keep a reference to the injector captured during construction
  private _injector = inject(Injector);

  // Lazy inject StorageService to prevent automatic Firebase Storage initialization
  private _storageService: StorageService | null = null;
  public get storageService(): StorageService {
    if (!this._storageService) {
      // Use captured Injector to lazily resolve the service without calling inject() now
      this._storageService = this._injector.get(StorageService);
    }
    return this._storageService as StorageService;
  }

  private _backHandlingService = inject(BackHandlingService);
  private _keyboardService = inject(KeyboardService);
  /** Native builds only: newer-version notice and the minimum supported build. */
  readonly appUpdate = inject(AppUpdateService);
  private _appSettings = inject(AppSettingsService);
  private _mapProfiler = inject(MapPerformanceProfilerService);
  private _appCheckFailureWarning = inject(AppCheckFailureWarningService);
  private readonly earlyWelcomeContext = inject(EARLY_WELCOME_CONTEXT, { optional: true });
  public checkInService = inject(CheckInService);
  readonly myEventContext = inject(MyEventContextService);
  private readonly _notificationCenter = inject(NotificationCenterService);
  readonly checkInEnabled = environment.features.checkIns;
  private readonly _desktopNavigationRailMeasurement = signal<DesktopNavigationRailMeasurement | null>(
    null,
  );
  private _desktopNavigationRail?: HTMLElement;
  private _desktopNavigationFooter?: HTMLElement;
  private _desktopNavigationLayoutObserver?: ResizeObserver;
  private _desktopNavigationMeasurementFrame?: number;
  private _destroyed = false;
  private _deferredBackgroundServicesStarted = false;
  private _resolveAnalyticsReady!: () => void;
  private readonly _analyticsReadyPromise = new Promise<void>((resolve) => {
    this._resolveAnalyticsReady = resolve;
  });

  @ViewChild("desktopNavigationRail", { read: ElementRef })
  set desktopNavigationRail(element: ElementRef<HTMLElement> | undefined) {
    this._desktopNavigationRail = element?.nativeElement;
    this.observeDesktopNavigationLayout();
  }

  @ViewChild("desktopNavigationFooter", { read: ElementRef })
  set desktopNavigationFooter(element: ElementRef<HTMLElement> | undefined) {
    this._desktopNavigationFooter = element?.nativeElement;
    this.observeDesktopNavigationLayout();
  }

  constructor(
    public router: Router,
    private route: ActivatedRoute,
    private matIconRegistry: MatIconRegistry,
    private _analyticsService: AnalyticsService,
    private _consentService: ConsentService,
    private _metaTagService: MetaTagService,
  ) {
    this.matIconRegistry.setDefaultFontSetClass("material-symbols-rounded");
    // The server and the first client render both show the embed dialog, so
    // hydration matches; a stored choice then swaps in the content.
    afterNextRender(() => this._embedHydrated.set(true));

    this._destroyRef.onDestroy(() => {
      this._destroyed = true;
      this._desktopNavigationLayoutObserver?.disconnect();
      if (
        this._desktopNavigationMeasurementFrame !== undefined &&
        typeof window !== "undefined"
      ) {
        window.cancelAnimationFrame(this._desktopNavigationMeasurementFrame);
      }
    });
  }

  private readonly _embedHydrated = signal(false);
  /** Whether an embedded page may render its content (embed-consent.ts). */
  readonly embedContentReady = computed(
    () => this._embedHydrated() && this._consentService.hasConsent(),
  );

  /**
   * Another website framed a regular page, such as /map. The server cannot
   * know about the frame, so the page renders and hydrates first; services
   * still wait for consent, and the dialog then covers the page.
   */
  /** A regular page in a frame; its footer then links to the Privacy dialog. */
  readonly framedPage = computed(
    () => this._embedHydrated() && this._consentService.isEmbedded,
  );
  readonly framedPageGate = computed(
    () =>
      this._embedHydrated() &&
      this._consentService.isEmbedded &&
      !this._consentService.hasConsent(),
  );

  async openEmbedPrivacy(): Promise<void> {
    const { openEmbedPrivacyDialog } = await import(
      "./components/embedding/embed-privacy-dialog/embed-privacy-dialog.component"
    );
    openEmbedPrivacyDialog(this.dialog);
  }

  userId: string = "";
  policyAccepted: boolean = false;
  private _lastTrackedAuthUid: string | null = null;
  private _lastConsentState: boolean | null = null;
  private readonly _engagedPingEnabled = false;
  private _robotoFontLoadStarted = false;
  private readonly _navigationPerfEntries = new Map<
    number,
    NavigationPerfEntry
  >();
  private _activeNavigationPerfId: number | null = null;
  private _mapProfileEnabledFromDebug = false;
  private readonly _mapProfileSettingsEffect = effect(() => {
    if (this._appSettings.debugMode()) {
      this._mapProfileEnabledFromDebug = true;
      this._mapProfiler.enable({ verbose: true });
      return;
    }

    if (this._mapProfileEnabledFromDebug) {
      this._mapProfileEnabledFromDebug = false;
      this._mapProfiler.disable();
    }
  });

  readonly alainMode = this.responsive.alainMode;

  /**
   * Content density keeps the established 600/960px breakpoints. Navigation
   * instead follows the available viewport shape, so an unfolded phone can
   * use a rail without being treated as a desktop page everywhere else.
   */
  readonly navigationLayout = this.responsive.navigationLayout;
  private readonly _nativeTabBar = inject(NativeTabBarService);
  /**
   * On iPhone a native tab bar provides the navigation in every layout,
   * instead of the web bar, rail or Alain menu. Map panels still follow
   * `navigationLayout()`.
   */
  readonly usesNativeTabBar = computed(() =>
    nativeTabBarOwnsNavigation(
      this._nativeTabBar.available(),
      this.isEmbedded() === true,
      this.responsive.landscapePhone(),
    ),
  );
  /** The web Alain menu, unless the native tab bar replaces it. */
  readonly showsAlainMenu = computed(
    () => this.alainMode() && !this.usesNativeTabBar(),
  );
  readonly usesNavigationRail = computed(
    () => this.navigationLayout() === "rail" && !this.usesNativeTabBar(),
  );
  readonly usesFloatingBottomNavigation = computed(
    () => this.navigationLayout() === "bottom" && !this.usesNativeTabBar(),
  );

  readonly isServer = isPlatformServer(inject(PLATFORM_ID));

  /** True when running as a native iOS or Android app via Capacitor */
  isNativePlatform: boolean = Capacitor.isNativePlatform();

  isEmbedded: WritableSignal<boolean | null> = signal(null);

  onResize() {
    this.responsive.refreshViewport();
    this.scheduleDesktopNavigationMeasurement();
  }

  /** Mirrors the destinations and the route's selection into the native bar. */
  private readonly _nativeTabBarBinding = this._nativeTabBar.bind({
    destinations: () =>
      (this.navbarConfig() ?? []).map((button) => ({
        id: button.id,
        name: button.name,
        icon: button.icon,
        alwaysVisible: button.alwaysVisible,
        liveIndicator: button.liveIndicator,
        active:
          !!button.active ||
          (!!button.link && this.isNavbarLinkActive(button.link)),
      })),
    ownsNavigation: () => this.usesNativeTabBar(),
    moreTitle: () => this.moreNavigationLabel,
  });

  private readonly _nativeTabSelections = this._nativeTabBar.selections
    .pipe(takeUntilDestroyed())
    .subscribe((id) => this.onNavigationFabAction(id));

  private readonly trackNavigationMode = effect(() => {
    const alainMode = this.alainMode();
    if (typeof window !== "undefined") {
      untracked(() => this._analyticsService.trackEvent("Alain Mode Changed", {
        alainMode,
      }));
    }
  });

  async ngAfterViewInit() {
    await this.waitForInitialRenderState();
    await this.waitForNextPaint();
    await this.hideSplashScreens();
  }

  ngOnInit() {
    // Wire initial layout-affecting state before any deferred startup work.
    if (typeof window !== "undefined") {
      this.setEmbeddedStateFromUrl(window.location.pathname);
    } else {
      this.isEmbedded.set(false);
    }

    if (this.isNativePlatform && typeof window !== "undefined") {
      const platform = Capacitor.getPlatform();
      document.documentElement.classList.add("native-platform");
      document.documentElement.classList.add(`platform-${platform}`);

      // Detect if running on macOS (iOS app via "Designed for iPad" / Mac Catalyst)
      const isMacOSOrIPad =
        navigator.platform?.toLowerCase().includes("mac") ||
        navigator.userAgent?.toLowerCase().includes("macintosh") ||
        navigator.userAgent?.toLowerCase().includes("ipad");
      if (isMacOSOrIPad) {
        document.documentElement.classList.add("running-on-macos-or-ipad");
      }

      this.updateSystemBarsVisibility();

      // Listen for orientation changes to hide/show status bar.
      // Standard window.screen.orientation API works in Android WebView.
      if (screen && screen.orientation) {
        screen.orientation.addEventListener("change", () => {
          this.updateSystemBarsVisibility();
        });
      } else {
        // Fallback to resize event if orientation API not supported.
        window.addEventListener("resize", () => {
          this.updateSystemBarsVisibility();
        });
      }
    }

    this._keyboardService.init();
    this._mapProfiler.ensureInstalled();
    // Start required-update checks immediately on native (async, never blocks
    // splash) so a cached minimum-build block engages right away.
    this.appUpdate.start();
    this.installNavigationPerformanceLogging();

    this.router.events
      .pipe(filter((event) => event instanceof NavigationEnd))
      .subscribe((event: NavigationEnd) => {
        this.setEmbeddedStateFromUrl(event.url);
      });

    // Setup auth state listener immediately for session restoration
    // (This is now safe - only reCAPTCHA-triggering operations like sign-up require consent)
    this.setupAuthStateListener();

    this.maybeOpenInitialWelcomeDialog();

    // Register Universal Links / App Links and Android hardware back button
    // immediately so cold-start deep links and early back presses are never missed.
    if (typeof window !== "undefined") {
      void App.addListener("appUrlOpen", (event: any) => {
        const url = new URL(event.url);
        let path = url.pathname;

        // Check for OAuth callback from Chrome Custom Tabs
        if (path === "/oauth/callback" || path.endsWith("/oauth/callback")) {
          const hashParams = new URLSearchParams(url.hash.substring(1));
          const idToken = hashParams.get("id_token");

          if (idToken) {
            console.log("OAuth callback received, processing ID token...");
            this._injector.get(NgZone).run(() => {
              import("@capacitor/browser").then(({ Browser }) => {
                this._authService
                  .handleOAuthCallback(idToken)
                  .then(() => {
                    Browser.close();
                    this.router.navigateByUrl("/map");
                  })
                  .catch((err) => {
                    console.error("OAuth callback error:", err);
                    Browser.close();
                  });
              });
            });
            return;
          }
        }

        // Strip locale prefix if present (e.g. /fr/map -> /map)
        const segments = path.split("/");
        if (segments.length > 1 && isKnownUiLocalePrefix(segments[1])) {
          segments.splice(1, 1);
          path = segments.join("/");
        }

        const slug = path + url.search;

        if (slug) {
          this._injector.get(NgZone).run(() => {
            this.router.navigateByUrl(slug);
          });
        }
      });

      if (this.isNativePlatform) {
        void App.addListener("backButton", () => {
          this._injector.get(NgZone).run(() => {
            this._backHandlingService.handleBack();
          });
        });
      }

      // Defer analytics, push notifications, share ingestion, and age/review
      // background services until after the first frame paints so they never
      // compete with initial JS parsing, layout, or map tile loading.
      this._scheduleAfterFirstPaint(() => {
        this._startDeferredBackgroundServices();
      });
    } else {
      this._resolveAnalyticsReady();
    }


    // Track when consent is granted so we can correlate accepters vs non-accepters
    this._consentService.consentGranted$.subscribe((granted) => {
      try {
        const previousConsentState = this._lastConsentState;
        const consentChangedToGranted =
          previousConsentState === false && granted;
        this._lastConsentState = granted;

        if (granted) {
          void this.loadDeferredRobotoFonts();
          void this._appCheckFailureWarning.initializeAfterStartup(
            this.isImmersiveMapRoute() || this.isEventMapRoute() ? 20_000 : 0,
          );

          // set person + super-properties for consent so future events are labeled
          const version = this._consentService.CURRENT_TERMS_VERSION;
          if (consentChangedToGranted) {
            this._startDeferredBackgroundServices();
          }
          void this._analyticsReadyPromise.then(() => {
            if (this._destroyed) return;
            this._analyticsService.setConsentProperties(true, version);
            if (consentChangedToGranted) {
              this._analyticsService.trackEvent("Consent Granted", {
                source: "welcome_dialog_or_flow",
                accepted_version: version,
                is_user_action: false,
              });
            }
          });

          // If we're currently tracking engagement for a page, start sending pings
          if (this._engagement) {
            this._engagement.startPingsIfNeeded();
          }
        }
      } catch (err) {
        console.error("AppComponent: error tracking consent change", err);
      }
    });

    this.earlyWelcomeContext?.ready({
      accept: (choice) => {
        const early = choice.early || !this._analyticsService.isAvailable();
        if (!choice.analytics) this._analyticsService.announceSwitchOff(choice.early);
        // Queued before the consent events, so none of them follows a switch-off.
        void this._analyticsReadyPromise.then(() => {
          if (this._destroyed) return;
          this._analyticsService.recordWelcomeChoice(
            { ...choice, early }, this._consentService.CURRENT_TERMS_VERSION);
        });
        this._consentService.grantConsent();
      },
      track: (event) => this._analyticsService.trackWelcomeEvent(event),
    });

    // Manual pageview + engaged-time tracking, including an already completed landing navigation.

    // Engagement helper object to manage timers and handlers per-page
    this._engagement = {
      visibleStart: null as number | null,
      totalVisibleMs: 0,
      pingIntervalId: null as any,
      visibilityHandler: null as any,
      beforeUnloadHandler: null as any,
      pingIntervalMs: 15000,

      startPingsIfNeeded: () => {
        if (!this._engagedPingEnabled) return;
        // start periodic pings only if consent granted
        try {
          if (!this._consentService.hasConsent()) return;
          // Do not start pings during SSR where `document`/`window` are not available
          if (typeof document === "undefined" || typeof window === "undefined")
            return;
          if (this._engagement.pingIntervalId) return;
          this._engagement.pingIntervalId = setInterval(() => {
            try {
              if (document.visibilityState === "visible") {
                // increment by configured interval
                this._engagement.totalVisibleMs +=
                  this._engagement.pingIntervalMs;
                this._analyticsService.trackEvent("Engaged Ping", {
                  increment_seconds: Math.round(
                    this._engagement.pingIntervalMs / 1000,
                  ),
                  path: window.location ? window.location.pathname : "",
                  authenticated: this.isSignedIn(),
                  consent_granted: this._consentService.hasConsent(),
                  source: "engaged_ping",
                });
              }
            } catch (e) {
              console.error("Error during engaged ping", e);
            }
          }, this._engagement.pingIntervalMs);
        } catch (e) {
          console.error("Failed to start engagement pings", e);
        }
      },

      stopPings: () => {
        if (this._engagement.pingIntervalId) {
          clearInterval(this._engagement.pingIntervalId);
          this._engagement.pingIntervalId = null;
        }
      },

      cleanupHandlers: () => {
        try {
          if (
            typeof document !== "undefined" &&
            this._engagement.visibilityHandler
          ) {
            document.removeEventListener(
              "visibilitychange",
              this._engagement.visibilityHandler,
            );
            this._engagement.visibilityHandler = null;
          }
          if (
            typeof window !== "undefined" &&
            this._engagement.beforeUnloadHandler
          ) {
            window.removeEventListener(
              "beforeunload",
              this._engagement.beforeUnloadHandler,
            );
            this._engagement.beforeUnloadHandler = null;
          }
        } catch (e) {
          // ignore
        }
      },

      finalizeAndSend: (path?: string, closing = false) => {
        try {
          // accumulate any currently visible time
          const now = Date.now();
          if (this._engagement.visibleStart) {
            this._engagement.totalVisibleMs +=
              now - this._engagement.visibleStart;
            this._engagement.visibleStart = null;
          }

          const seconds = Math.round(this._engagement.totalVisibleMs / 1000);
          if (seconds > 0) {
            const currentPath =
              path ??
              (typeof window !== "undefined" ? window.location.pathname : "");
            this._analyticsService.trackEvent("Session Duration", {
              path: currentPath,
              duration_seconds: seconds,
              authenticated: this.isSignedIn(),
              consent_granted: this._consentService.hasConsent(),
              source: "manual",
            }, closing ? { transport: "sendBeacon" } : undefined);
          }

          // reset totals
          this._engagement.totalVisibleMs = 0;
          this._engagement.stopPings();
          this._engagement.cleanupHandlers();
        } catch (e) {
          console.error("Failed to finalize engagement", e);
        }
      },
    } as any;

    completedNavigations(this.router)
      .pipe(takeUntilDestroyed(this._destroyRef))
      .subscribe((nav) => {
        this.syncSiteStructuredData(nav.urlAfterRedirects);
        this.checkWelcomeDialogForCurrentRoute();

        // Pageviews must not wait for auth restoration: a visitor may leave first.
        try {
          const isBrowser =
            typeof window !== "undefined" && typeof document !== "undefined";

          const url = isBrowser
            ? window.location.href
            : nav.urlAfterRedirects;
          const authenticated = this.isSignedIn();
          const consentGranted = this._consentService.hasConsent();
          const acceptedVersion = isBrowser
            ? localStorage.getItem("acceptedVersion")
            : null;

          // finalize previous page's engagement before starting new
          this._engagement.finalizeAndSend();

          // Emit manual pageview using PostHog's standard $pageview event once
          // analytics finishes its deferred init, so the landing pageview, UTM
          // attribution, and QR sticker scans are never dropped or stripped early.
          if (!this.isNativePlatform) {
            const pathAfterRedirects = nav.urlAfterRedirects;
            void this._analyticsReadyPromise.then(() => {
              if (this._destroyed) return;
              const attribution =
                this._analyticsService.getCurrentAttributionProperties();
              this._analyticsService.trackEvent("$pageview", {
                path: pathAfterRedirects,
                current_url: url,
                ...attribution,
                authenticated: authenticated,
                consent_granted: consentGranted,
                accepted_version: acceptedVersion,
                source: "manual",
              });
              this._analyticsService.trackStickerScanFromCurrentUrl();
              this._analyticsService.cleanCurrentUtmParametersFromUrl();
            });
          }

          if (this.shouldSyncCanonicalFromNavigation()) {
            this._metaTagService.syncCanonicalAndHreflangForPath(
              nav.urlAfterRedirects,
            );
          }

          // Start new engagement tracking for this page (browser-only)
          if (isBrowser && document.visibilityState === "visible") {
            this._engagement.visibleStart = Date.now();
          } else {
            this._engagement.visibleStart = null;
          }

          // visibility handler (browser-only)
          if (isBrowser) {
            this._engagement.visibilityHandler = () => {
              if (document.visibilityState === "hidden") {
                if (this._engagement.visibleStart) {
                  this._engagement.totalVisibleMs +=
                    Date.now() - this._engagement.visibleStart;
                  this._engagement.visibleStart = null;
                }
              } else {
                this._engagement.visibleStart = Date.now();
              }
            };
            document.addEventListener(
              "visibilitychange",
              this._engagement.visibilityHandler,
            );

            // beforeunload handler to try and send final duration
            this._engagement.beforeUnloadHandler = () => {
              this._engagement.finalizeAndSend(nav.urlAfterRedirects, true);
            };
            window.addEventListener(
              "beforeunload",
              this._engagement.beforeUnloadHandler,
              { capture: false },
            );
          }

          // start periodic pings if consent already granted (browser-only)
          if (
            this._engagedPingEnabled &&
            this._consentService.hasConsent() &&
            isBrowser &&
            !this.isNativePlatform
          ) {
            this._engagement.startPingsIfNeeded();
          }
        } catch (e) {
          console.error("Failed to send manual pageview", e);
        }
      });
  }

  private setEmbeddedStateFromUrl(url: string) {
    this.isEmbedded.set(isEmbeddedPath(url));
  }

  private maybeOpenInitialWelcomeDialog(): void {
    if (typeof window === "undefined") {
      return;
    }

    this.checkWelcomeDialogForCurrentRoute();
  }


  /**
   * Site identity markup (WebSite, Organization, SoftwareApplication) belongs
   * on the home, map, About and Download pages. Google reads it from the home
   * page, and on every Spot page it only tied the app icon to random Spots in
   * Images.
   */
  private syncSiteStructuredData(url: string): void {
    const path = url.split(/[?#]/u)[0].replace(/\/$/u, "") || "/";
    const ids = ["website", "organization", "software-application"];
    if (!AppComponent.SITE_IDENTITY_PATHS.has(path)) {
      for (const id of ids) this._structuredDataService.removeStructuredData(id);
      return;
    }
    const website: WebSite = {
      "@type": "WebSite",
      name: StructuredDataService.BRAND_NAME,
      alternateName: [
        "pkspot.app",
        "PK Spot App",
        "Parkour Spot",
        "Parkour Spot App",
      ],
      url: StructuredDataService.BRAND_URL,
    };
    this._structuredDataService.addStructuredData("website", website);
    this._structuredDataService.addStructuredData(
      "organization",
      this._structuredDataService.generateOrganizationData(),
    );
    this._structuredDataService.addStructuredData(
      "software-application",
      this._structuredDataService.generateSoftwareApplicationData(),
    );
  }
  private checkWelcomeDialogForCurrentRoute(): void {
    // The early app owns this one dialog, including while hydration navigates.
    if (this.earlyWelcomeContext && !this._consentService.hasConsent()) return;
    if (typeof window === "undefined") {
      return;
    }

    try {
      const currentTermsVersion = this._consentService.CURRENT_TERMS_VERSION;
      const acceptedVersion = localStorage.getItem("acceptedVersion");
      this.policyAccepted = acceptedVersion === currentTermsVersion;
      const seenRelease = localStorage.getItem(WHATS_NEW_STORAGE_KEY);
      const screen = welcomeScreenFor(
        acceptedVersion,
        currentTermsVersion,
        seenRelease,
      );

      // Embedded pages keep their own per-site choice (embed-consent.ts).
      if (this.policyAccepted && !this._consentService.isEmbedded) {
        this._consentService.grantConsent();
      }
      if (!screen) return;

      const path = window.location.pathname;
      const isEmbedded =
        path.startsWith("/embedded") ||
        this.isEmbedded() === true ||
        window.self !== window.top;
      const isAcceptanceFree =
        this.getActiveRouteAcceptanceFree() || this.isAcceptanceFreePath(path);

      if (isAcceptanceFree) {
        this.dialog.openDialogs
          .filter(
            (dialogRef) =>
              dialogRef.componentInstance instanceof WelcomeDialogComponent ||
              dialogRef.componentInstance instanceof WhatsNewDialogComponent,
          )
          .forEach((dialogRef) => dialogRef.close(false));
        return;
      }

      if (isEmbedded || isBot() || this.dialog.openDialogs.length > 0) return;

      if (screen === "whats-new" || screen === "whats-new-consent") {
        const dialogRef = this.dialog.open(WhatsNewDialogComponent, {
          data: {
            consentVersion: screen === "whats-new-consent" ? currentTermsVersion : null,
            highlights: seenRelease !== WHATS_NEW_RELEASE,
          },
          hasBackdrop: true,
          disableClose: true,
          autoFocus: "dialog",
          width: "560px",
          maxWidth: "calc(100vw - 2rem)",
          maxHeight: "calc(100dvh - 2rem)",
        });
        dialogRef.afterClosed().subscribe((closed: boolean) => {
          if (closed && screen === "whats-new-consent") {
            this.policyAccepted = true;
            this._consentService.grantConsent();
          }
        });
        return;
      }

      const dialogRef = this.dialog.open(WelcomeDialogComponent, {
        ...WELCOME_DIALOG_OPTIONS,
        data: { version: currentTermsVersion },
      });

      dialogRef.afterClosed().subscribe((agreed: boolean) => {
        if (agreed) {
          this._consentService.grantConsent();
        }
      });
    } catch (e) {
      console.error("Error in welcome dialog check", e);
    }
  }

  private getActiveRouteAcceptanceFree(): boolean {
    let activeRoute = this.route;
    while (activeRoute.firstChild) {
      activeRoute = activeRoute.firstChild;
    }

    return activeRoute.snapshot.data["acceptanceFree"] === true;
  }

  private isAcceptanceFreePath(pathname: string): boolean {
    return isAcceptanceFreePath(pathname);
  }

  private stripLocalePrefix(pathname: string): string {
    return withoutLocalePrefix(pathname);
  }

  private shouldSyncCanonicalFromNavigation(): boolean {
    const contentType = this.getActiveRouteContentType();
    return !(
      contentType === "spot" ||
      contentType === "challenge" ||
      contentType === "spotEditHistory"
    );
  }

  private getActiveRouteContentType(): ContentType | null {
    let activeRoute = this.route;
    while (activeRoute.firstChild) {
      activeRoute = activeRoute.firstChild;
    }

    const content = activeRoute.snapshot.data["content"];
    if (typeof content !== "object" || content === null) {
      return null;
    }

    const contentType = (content as { contentType?: unknown }).contentType;
    return typeof contentType === "string"
      ? (contentType as ContentType)
      : null;
  }

  private async waitForInitialRenderState() {
    if (typeof window === "undefined") return;

    // Wait for the initial route and layout signals, NOT `appRef.isStable`:
    // background Firestore/Functions/AppCheck requests register PendingTasks
    // that otherwise pin `isStable` to false until the full timeout expires.
    const navTimeoutMs = this.isNativePlatform ? 500 : 1500;
    const authTimeoutMs = this.isNativePlatform ? 250 : 1500;
    const layoutTimeoutMs = this.isNativePlatform ? 300 : 1500;

    await Promise.all([
      this.withTimeout(this.waitForInitialNavigation(), navTimeoutMs),
      this.withTimeout(
        this.waitUntilSignal(() => this.authService.initialAuthStateResolved()),
        authTimeoutMs,
      ),
      this.withTimeout(
        this.waitUntilSignal(() => this.responsive.isInitialized()),
        layoutTimeoutMs,
      ),
      this.withTimeout(
        this.waitUntilSignal(() => this.isEmbedded() !== null),
        layoutTimeoutMs,
      ),
    ]);
  }

  private async waitForInitialNavigation(): Promise<void> {
    await firstValueFrom(completedNavigations(this.router));
  }

  private async waitForAppStable() {
    await firstValueFrom(
      this._appRef.isStable.pipe(filter((stable) => stable === true)),
    );
  }

  private waitUntilSignal(predicate: () => boolean): Promise<void> {
    if (predicate()) {
      return Promise.resolve();
    }

    return new Promise((resolve) => {
      const ref = effect(
        () => {
          if (predicate()) {
            ref.destroy();
            resolve();
          }
        },
        { injector: this._injector },
      );
      this._destroyRef.onDestroy(() => {
        ref.destroy();
        resolve();
      });
    });
  }

  private withTimeout(
    promise: Promise<void>,
    timeoutMs: number,
  ): Promise<void> {
    return new Promise((resolve) => {
      const timeoutId = setTimeout(resolve, timeoutMs);
      promise
        .catch((error) => {
          console.error("Initial render readiness check failed:", error);
        })
        .finally(() => {
          clearTimeout(timeoutId);
          resolve();
        });
    });
  }

  private waitForNextPaint(): Promise<void> {
    // No paint on the server — resolve immediately so SSR doesn't crash on
    // the missing `requestAnimationFrame` global.
    if (typeof requestAnimationFrame === "undefined") {
      return Promise.resolve();
    }
    return new Promise((resolve) => requestAnimationFrame(() => resolve()));
  }

  private async loadDeferredRobotoFonts(): Promise<void> {
    if (this._robotoFontLoadStarted || typeof document === "undefined") {
      return;
    }

    this._robotoFontLoadStarted = true;

    await this.withTimeout(this.waitForAppStable(), 3000);
    await this.waitForNextPaint();

    if (document.getElementById("pkspot-deferred-roboto-fonts")) {
      document.documentElement.classList.add("pkspot-roboto-loaded");
      return;
    }

    const fontStyle = document.createElement("style");
    fontStyle.id = "pkspot-deferred-roboto-fonts";
    fontStyle.textContent = `
@font-face {
  font-family: "Roboto";
  font-style: normal;
  font-weight: 100 900;
  font-display: swap;
  src: url("assets/fonts/Roboto/Roboto-Latin-Variable.woff2") format("woff2");
  unicode-range: U+0-24F, U+259, U+2BB-2BC, U+2C6, U+2DA, U+2DC, U+300-30C, U+1E00-1EFF, U+2000-206F, U+20A0-20CF, U+2100-214F, U+2190-2193, U+2212, U+2215, U+FEFF, U+FFFD;
}

@font-face {
  font-family: "Roboto";
  font-style: italic;
  font-weight: 100 900;
  font-display: swap;
  src: url("assets/fonts/Roboto/Roboto-Italic-Latin-Variable.woff2") format("woff2");
  unicode-range: U+0-24F, U+259, U+2BB-2BC, U+2C6, U+2DA, U+2DC, U+300-30C, U+1E00-1EFF, U+2000-206F, U+20A0-20CF, U+2100-214F, U+2190-2193, U+2212, U+2215, U+FEFF, U+FFFD;
}

html.pkspot-roboto-loaded body {
  font-family: "Roboto", Arial, sans-serif;
}
`;
    document.head.appendChild(fontStyle);

    try {
      await document.fonts?.load('400 1em "Roboto"');
    } catch (error) {
      console.warn("Roboto font load check failed", error);
    } finally {
      document.documentElement.classList.add("pkspot-roboto-loaded");
    }
  }

  private async hideSplashScreens() {
    if (typeof document !== "undefined") {
      const splash = document.getElementById("app-splash-screen");
      if (splash) {
        if (this.isNativePlatform) {
          // The native splash screen already covers the WebView; remove the
          // HTML splash immediately so it never plays a second fade-out.
          splash.remove();
        } else {
          splash.classList.add("splash-fade-out");
          setTimeout(() => {
            splash.remove();
          }, 300);
        }
      }
    }

    if (this.isNativePlatform) {
      // Android 12+ ignores `fadeOutDuration` on `hide()` and logs a warning;
      // it reads `launchFadeOutDuration` from capacitor.config.ts instead.
      if (Capacitor.getPlatform() === "ios") {
        await SplashScreen.hide({ fadeOutDuration: 150 });
      } else {
        await SplashScreen.hide();
        // Android 12 sets the bar icons of the app's XML theme when the splash
        // has faded out, and that one follows the device instead of the
        // setting. The plugin does not report that moment, so set them again:
        // right after the fade, and once more for slow devices.
        for (const delay of [250, 1000]) {
          setTimeout(() => this.updateSystemBarsStyle(this._theme.theme()), delay);
        }
      }
    }
  }

  private setupAuthStateListener() {
    // console.log("Setting up auth state listener with consent");

    this.authService.authState$.subscribe(
      (user) => {
        let isAuthenticated: boolean = false;
        if (user && user.uid) {
          this.userId = user.uid;
          try {
            const props: Record<string, unknown> = {};
            if (user?.data?.displayName) {
              props["display_name"] = user.data.displayName;
            }
            if (user?.email) {
              props["email"] = user.email;
            }
            if (Object.keys(props).length > 0) {
              this._analyticsService.setUserProperties(props);
            }
          } catch (e) {
            console.error("Failed to update analytics user properties", e);
          }
          isAuthenticated = true;
        } else {
          this.userId = "";
        }
        this.isSignedIn.set(isAuthenticated);
        this._ownUserId.set(user?.uid ?? "");

        if (user && user.uid) {
          this.shortUserDisplayName.set(
            // Get display name from Firestore user data if consent is granted
            user?.data?.displayName?.split(" ")[0] ?? undefined,
          );

          // Only access Firestore user data if consent is granted
          if (this._consentService.hasConsent()) {
            this.userPhoto.set(
              this.authService?.user?.data?.profilePicture?.getSrc(200) ??
                undefined,
            );
          } else {
            this.userPhoto.set(undefined);
          }
        } else {
          // User signed out - clear display name and photo
          this.shortUserDisplayName.set(undefined);
          this.userPhoto.set(undefined);
        }

        const currentAuthUid = user?.uid ?? null;
        if (currentAuthUid && this._lastTrackedAuthUid !== currentAuthUid) {
          this._lastTrackedAuthUid = currentAuthUid;
          void this._analyticsReadyPromise.then(() => {
            if (this._destroyed) return;
            this._analyticsService.trackEvent("User Authenticated", {
              authenticated: true,
              is_user_action: false,
            });
          });
        }
      },
      (error) => {
        console.error(error);
      },
    );

    // Listen for consent changes to update profile picture
    this._consentService.consentGranted$.subscribe((hasConsent) => {
      if (hasConsent && this.authService?.user?.data?.profilePicture) {
        this.userPhoto.set(
          this.authService.user.data.profilePicture.getSrc(200),
        );
      } else if (!hasConsent) {
        this.userPhoto.set(undefined);
      }
    });
  }

  /**
   * The system draws its bars over the page, so their icons need the contrast
   * of the page's theme, not of the device's.
   */
  private updateSystemBarsStyle(theme: Theme) {
    if (!this.isNativePlatform) return;
    // Named after the background: `Dark` means light icons.
    const style = theme === "light" ? SystemBarsStyle.Light : SystemBarsStyle.Dark;
    SystemBars.setStyle({ style }).catch((error) => {
      console.debug("SystemBars style update failed", error);
    });
  }

  private readonly _systemBarsStyleEffect = effect(() =>
    this.updateSystemBarsStyle(this._theme.theme()),
  );

  private updateSystemBarsVisibility() {
    // Logic to hide status bar in landscape mode on Android
    if (Capacitor.getPlatform() === "android") {
      const isLandscape = window.innerWidth > window.innerHeight;
      const visibilityUpdate = isLandscape
        ? SystemBars.hide({ bar: SystemBarType.StatusBar })
        : SystemBars.show({ bar: SystemBarType.StatusBar });

      visibilityUpdate.catch((error) => {
        console.debug("SystemBars visibility update failed", error);
      });
    }
  }

  /** Time spent without analytics is never counted, not even after switching them on. */
  private readonly _engagementWithoutAnalyticsEffect = effect(() => {
    this._analyticsService.switchedOff();
    if (!this._engagement) return;
    this._engagement.totalVisibleMs = 0;
    if (this._engagement.visibleStart) this._engagement.visibleStart = Date.now();
  });

  private readonly _mapGlassBlurSettingsEffect = effect(() => {
    if (typeof document === "undefined") {
      return;
    }

    const mapGlassBlur = this._appSettings.enableMapGlassBlur();
    document.documentElement.classList.toggle(
      "map-glass-blur-enabled",
      mapGlassBlur,
    );
    document.documentElement.classList.toggle(
      "map-glass-blur-disabled",
      !mapGlassBlur,
    );
  });

  // Map routes fill the viewport and scroll only inside their panels. A
  // document that can still scroll (even by a few pixels) gives iOS a second
  // scroller that competes with the bottom sheet's content for each swipe.
  private readonly _mapRouteDocumentScrollEffect = effect(() => {
    if (typeof document === "undefined") {
      return;
    }
    document.documentElement.classList.toggle(
      "map-route-active",
      this.isImmersiveMapRoute() || this.isEventMapRoute(),
    );
    // On another website a swipe or wheel over the event map scrolls that page.
    document.documentElement.classList.toggle(
      "embedded-map-route",
      this.isEventMapRoute() && this.currentNavUrl().startsWith("/embedded/"),
    );
  });

  private _scheduleAfterFirstPaint(task: () => void): void {
    let cancelled = false;
    let frameId: number | undefined;
    let timerId: ReturnType<typeof setTimeout> | undefined;
    this._destroyRef.onDestroy(() => {
      cancelled = true;
      if (frameId !== undefined) cancelAnimationFrame(frameId);
      if (timerId !== undefined) clearTimeout(timerId);
    });

    const run = () => {
      if (cancelled) return;
      timerId = setTimeout(() => {
        if (!cancelled) task();
      }, 0);
    };

    if (typeof requestAnimationFrame === "function") {
      frameId = requestAnimationFrame(run);
    } else {
      run();
    }
  }

  private _startDeferredBackgroundServices(): void {
    if (this._destroyed || this._deferredBackgroundServicesStarted) return;
    // Framed pages must not touch storage or external origins before consent.
    if (this._consentService.isEmbedded && !this._consentService.hasConsent()) {
      return;
    }
    this._deferredBackgroundServicesStarted = true;

    void this._analyticsService
      .init()
      .catch((error) => {
        console.error("Analytics initialization failed", error);
      })
      .finally(() => {
        this._resolveAnalyticsReady();
      });

    if (this.isNativePlatform) {
      void import("./services/native-map-share.service").then(
        ({ NativeMapShareService }) => {
          if (this._destroyed) return;
          void this._injector.get(NativeMapShareService).initialize();
        },
      );
      void import("./media-ingestion/native-photo-share.service").then(
        ({ NativePhotoShareService }) => {
          if (this._destroyed) return;
          void this._injector
            .get(NativePhotoShareService)
            .initialize()
            .catch(() => console.warn("Photo sharing initialization failed"));
        },
      );
      void import("./reviews/store-review.service").then(
        ({ StoreReviewService }) => {
          if (this._destroyed) return;
          this._injector.get(StoreReviewService);
        },
      );
    }

    void import("./services/push-notifications.service").then(
      ({ PushNotificationsService }) => {
        if (this._destroyed) return;
        void this._injector
          .get(PushNotificationsService)
          .initialize()
          .catch((error) => {
            console.warn("Push notification initialization failed", error);
          });
      },
    );
    void import("./services/account-locale.service").then(
      ({ AccountLocaleService }) => {
        if (this._destroyed) return;
        this._injector.get(AccountLocaleService);
      },
    );
    void import("./services/age-declaration-prompt.service").then(
      ({ AgeDeclarationPromptService }) => {
        if (this._destroyed) return;
        this._injector.get(AgeDeclarationPromptService);
      },
    );
    void Promise.all([
      import("./services/age-eligibility.service"),
      import("./services/age-assurance.service"),
    ]).then(([{ AgeEligibilityService }, { AgeAssuranceService }]) => {
      if (this._destroyed) return;
      const ageEligibility = this._injector.get(AgeEligibilityService);
      const ageAssurance = this._injector.get(AgeAssuranceService);
      this.authService.authState$
        .pipe(takeUntilDestroyed(this._destroyRef))
        .subscribe((authUser) => {
          // Sign-in or web session start: fresh region evidence for 18+ access.
          ageEligibility.refreshOnSignIn();
          if (authUser?.uid) {
            void ageAssurance.syncNativeAgePolicyForCurrentUser();
          }
        });
    });
  }

  private installNavigationPerformanceLogging(): void {
    if (
      !this.isNativePlatform ||
      typeof window === "undefined" ||
      (environment.production && !this._appSettings.debugMode())
    ) {
      return;
    }

    this.router.events.subscribe((event) => {
      const now = performance.now();

      if (event instanceof NavigationStart) {
        this._activeNavigationPerfId = event.id;
        this._navigationPerfEntries.set(event.id, {
          startedAt: now,
          lastPhaseAt: now,
          url: event.url,
        });
        this.logNavigationPerformance(event.id, "NavigationStart", {
          url: event.url,
          trigger: event.navigationTrigger,
          restoredState: event.restoredState,
        });
        return;
      }

      if (
        event instanceof RouteConfigLoadStart ||
        event instanceof RouteConfigLoadEnd
      ) {
        this.logNavigationPerformance(
          this._activeNavigationPerfId ?? -1,
          this.getNavigationPerformancePhase(event),
          {
            routePath: event.route.path,
          },
        );
        return;
      }

      if (
        event instanceof RoutesRecognized ||
        event instanceof GuardsCheckStart ||
        event instanceof GuardsCheckEnd ||
        event instanceof ResolveStart ||
        event instanceof ResolveEnd ||
        event instanceof NavigationEnd ||
        event instanceof NavigationCancel ||
        event instanceof NavigationError
      ) {
        this.logNavigationPerformance(
          event.id,
          this.getNavigationPerformancePhase(event),
          {
            url: "url" in event ? event.url : undefined,
            urlAfterRedirects:
              "urlAfterRedirects" in event
                ? event.urlAfterRedirects
                : undefined,
            reason:
              event instanceof NavigationCancel ? event.reason : undefined,
            error:
              event instanceof NavigationError
                ? this.summarizeNavigationError(event.error)
                : undefined,
          },
        );

        if (
          event instanceof NavigationEnd ||
          event instanceof NavigationCancel ||
          event instanceof NavigationError
        ) {
          this._navigationPerfEntries.delete(event.id);
          if (this._activeNavigationPerfId === event.id) {
            this._activeNavigationPerfId = null;
          }
        }
      }
    });

    this.installNavigationClickLogging();
    this.installLongTaskLogging();
  }

  private getNavigationPerformancePhase(
    event:
      | RoutesRecognized
      | GuardsCheckStart
      | GuardsCheckEnd
      | ResolveStart
      | ResolveEnd
      | RouteConfigLoadStart
      | RouteConfigLoadEnd
      | NavigationEnd
      | NavigationCancel
      | NavigationError,
  ): string {
    if (event instanceof RoutesRecognized) return "RoutesRecognized";
    if (event instanceof GuardsCheckStart) return "GuardsCheckStart";
    if (event instanceof GuardsCheckEnd) return "GuardsCheckEnd";
    if (event instanceof ResolveStart) return "ResolveStart";
    if (event instanceof ResolveEnd) return "ResolveEnd";
    if (event instanceof RouteConfigLoadStart) return "RouteConfigLoadStart";
    if (event instanceof RouteConfigLoadEnd) return "RouteConfigLoadEnd";
    if (event instanceof NavigationEnd) return "NavigationEnd";
    if (event instanceof NavigationCancel) return "NavigationCancel";
    return "NavigationError";
  }

  private logNavigationPerformance(
    navigationId: number,
    phase: string,
    details: NavigationPerfDetails = {},
  ): void {
    const now = performance.now();
    const entry = this._navigationPerfEntries.get(navigationId);
    const sinceStartMs = entry ? Math.round(now - entry.startedAt) : 0;
    const sincePreviousMs = entry ? Math.round(now - entry.lastPhaseAt) : 0;

    if (entry) {
      entry.lastPhaseAt = now;
    }

    this.writeNavigationPerformanceLog("info", {
      navigationId,
      phase,
      sinceStartMs,
      sincePreviousMs,
      ...details,
    });
  }

  private writeNavigationPerformanceLog(
    level: "info" | "warn",
    details: NavigationPerfDetails,
  ): void {
    const message = `[NavPerf] ${this.stringifyNavigationPerformanceDetails(details)}`;
    if (level === "warn") {
      console.warn(message);
      return;
    }

    console.info(message);
  }

  private stringifyNavigationPerformanceDetails(
    details: NavigationPerfDetails,
  ): string {
    return Object.entries(details)
      .filter(([, value]) => value !== undefined)
      .map(
        ([key, value]) =>
          `${key}=${this.stringifyNavigationPerformanceValue(value)}`,
      )
      .join(" ");
  }

  private stringifyNavigationPerformanceValue(value: unknown): string {
    if (typeof value === "string") {
      return JSON.stringify(value);
    }
    if (
      typeof value === "number" ||
      typeof value === "boolean" ||
      value === null
    ) {
      return String(value);
    }

    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }

  private installNavigationClickLogging(): void {
    const logClick = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) {
        return;
      }

      const anchor = target.closest("a");
      const element = anchor ?? target.closest("button");
      if (!element) {
        return;
      }

      this.writeNavigationPerformanceLog("info", {
        phase: event.eventPhase === Event.CAPTURING_PHASE ? "Click" : "ClickHandled",
        tagName: element.tagName.toLowerCase(),
        href: loggableHref(anchor?.getAttribute("href")),
        target: anchor?.getAttribute("target") ?? undefined,
        text: element.textContent?.trim().slice(0, 80) ?? "",
        path: window.location.pathname,
        button: event.button,
        ctrlKey: event.ctrlKey,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        metaKey: event.metaKey,
        defaultPrevented: event.defaultPrevented,
        isTrusted: event.isTrusted,
      });
    };

    // Capture records the input even if propagation stops. The bubble record
    // shows whether RouterLink prevented the anchor's document navigation.
    document.addEventListener("click", logClick, { capture: true });
    document.addEventListener("click", logClick);
  }

  private installLongTaskLogging(): void {
    const performanceObserver = (
      window as {
        PerformanceObserver?: typeof PerformanceObserver;
      }
    ).PerformanceObserver;
    if (!performanceObserver) {
      return;
    }

    try {
      const observer = new performanceObserver((list) => {
        for (const entry of list.getEntries()) {
          this.writeNavigationPerformanceLog("warn", {
            phase: "LongTask",
            startTimeMs: Math.round(entry.startTime),
            durationMs: Math.round(entry.duration),
            path: window.location.pathname,
          });
        }
      });
      observer.observe({ entryTypes: ["longtask"] });
    } catch (error) {
      console.debug("[NavPerf] LongTask observer unavailable", error);
    }
  }

  private summarizeNavigationError(error: unknown): string {
    if (error instanceof Error) {
      return `${error.name}: ${error.message}`;
    }

    return String(error);
  }

  logUserOut() {
    if (!this.authService) {
      console.error("AuthService not available");
      return;
    }
    if (!this.authService.isSignedIn) {
      console.error("User is not signed in");
      return;
    }

    this.authService
      .logUserOut()
      .then(() => {
        // Successfully logged out
        this._snackbar.open("You were successfully signed out!", "OK", {
          duration: 2000,
          horizontalPosition: "center",
          verticalPosition: "bottom",
        });
      })
      .catch((err) => {
        // There was an error logging out.
        this._snackbar.open(
          "Error, there was a problem signing out!",
          "Dismiss",
          {
            duration: 5000,
            horizontalPosition: "center",
            verticalPosition: "bottom",
          },
        );
      });
  }

  /**
   * Returns the current URL minus '/embedded' if present.
   * Used to open the actual site that was embedded.
   */
  getUnembeddedUrl(): string {
    if (typeof window === "undefined") return "https://pkspot.app";
    return buildUnembeddedUrlFromHref(window.location.href);
  }

  /**
   * Navigate to the account page with the current URL as the return URL.
   */
  navigateToAccount() {
    const returnUrl = this.router.url;
    this.router.navigate(["/account"], { queryParams: { returnUrl } });
  }

  shortUserDisplayName = signal<string | undefined>(undefined);
  userPhoto = signal<string | undefined>(undefined);
  isSignedIn = signal(false);
  /** The signed-in person's id, so only their own /u/ page marks Profile active. */
  private readonly _ownUserId = signal("");
  // Subscribe during construction. Analytics initialization can outlive the
  // initial navigation; missing that event leaves the map shell at zero height.
  readonly currentNavUrl = toSignal(
    this.router.events.pipe(
      filter((event): event is NavigationEnd => event instanceof NavigationEnd),
      map((event) => event.urlAfterRedirects),
    ),
    // The router reports "/" until its first navigation ends. Read the address
    // bar so hydration keeps the server's route classes and layout meanwhile.
    { initialValue: inject(Location).path() },
  );
  readonly isImmersiveMapRoute = computed(() =>
    /^\/map(?:[/?]|$)/.test(this.currentNavUrl()),
  );

  readonly isEventMapRoute = computed(() =>
    /^\/(?:embedded\/)?events\/[^/?]+\/map(?:[/?]|$)/.test(this.currentNavUrl()),
  );

  // Engagement tracking state (initialized in ngOnInit)
  private _engagement: any = null;

  private readonly _checkInFlow = inject(CheckInFlowService);
  readonly checkInPending = this._checkInFlow.pending;

  spotCheckIn(spotId: SpotId, spotName: string | null): void {
    void this._checkInFlow.checkIn(spotId, spotName);
  }

  hasUserProfilePicture = computed(() => {
    return this.isSignedIn() && !!this.userPhoto();
  });

  userProfilePictureUrl = computed(() => {
    return this.userPhoto() || "";
  });

  openPKSpotinAppStore() {
    this._platformService.openPKSpotinAppStore("navbar");
  }

  navbarConfig = computed<NavbarButtonConfig | undefined>(() => {
    const signedIn = this.isSignedIn();
    const shortUserDisplayName = this.shortUserDisplayName();
    const userPhoto = this.userPhoto();
    const currentNavUrl = this.currentNavUrl();
    const ownUserId = this._ownUserId();
    const isCompact = !this.usesNavigationRail();
    const isOnMobileWeb = this.isMobileAppStoreBrowser();

    const buttons: NavbarButtonConfig = [
      {
        id: "map",
        name: $localize`:Map navbar button label|A very short label for the navbar map label@@map_label:Map`,
        link: "/map",
        icon: "map",
        overflowPriority: 0,
      },
    ];
    if (trainingFeatureEnabled) {
      buttons.push({
        id: "train",
        name: $localize`:Train navbar button label|A very short label for training planning@@train.nav:Train`,
        link: "/train",
        icon: "steps",
        overflowPriority: 1,
      });
    }

    const eventsName = $localize`:Events navbar button label|A very short label for the navbar events page button@@events_label:Events`;
    buttons.push({
      id: "events",
      name: eventsName,
      link: "/events",
      icon: "event",
      overflowPriority: 2,
      liveIndicator: this.myEventContext.hasLiveEvent(),
      ariaLabel: this.myEventContext.hasLiveEvent()
        ? navigationAccessibleLabel(eventsName, true, 0)
        : undefined,
    });

    if (!isCompact) {
      buttons.push({
        id: "language",
        spacerBefore: true,
        name: $localize`:@@2826581353496868063:Language`,
        function: () => this._uiLanguageService.changeLanguage(),
        icon: "language",
        overflowPriority: 3,
      });
    }

    if (supportShopFeatureEnabled) {
      buttons.push({
        id: "shop",
        name: $localize`:Shop navbar button label|A very short label for the PK Spot shop@@shop.nav:Shop`,
        link: "/shop",
        icon: "shopping_bag",
        overflowPriority: 4,
      });
    }

    // Signed-in phones give the last slot to notifications, which people
    // check daily; About moves to the profile menu there. Signed-out visitors
    // and the desktop rail keep About.
    if (signedIn && isCompact) {
      const unread = this._notificationCenter.unreadCount();
      // A short label: "Notifications" is cut off in the five-slot phone bar.
      const name = $localize`:Notifications navbar button label|A very short label that fits the phone navigation bar@@navigation.notifications:Inbox`;
      buttons.push({
        id: "notifications",
        name,
        link: "/notifications",
        icon: "notifications",
        overflowPriority: 5,
        badgeCount: unread,
        ariaLabel: unread > 0 ? navigationAccessibleLabel(name, false, unread) : undefined,
      });
    } else {
      // About is lowest priority, so More absorbs it before primary navigation.
      buttons.push({
        id: "about",
      name: $localize`:About page navbar button label|A very short label for the navbar about page button@@about_page_label:About`,
        link: "/about",
        icon: "info",
        overflowPriority: 5,
      });
    }

    // Compact navigation routes lower-priority destinations through More, so
    // administrators retain access without crowding out the primary actions.
    if (this.authService.isAdmin()) {
      buttons.push({
        id: "moderation",
        name: $localize`:Moderation navbar button label|A very short label for the admin moderation page button@@moderation_label:Moderation`,
        link: "/moderation",
        icon: "gavel",
        overflowPriority: 6,
      });
    }

    if (isOnMobileWeb) {
      buttons.push({
        id: "get-app",
        name: $localize`:Get App navbar button label|A very short label for the navbar get app button@@get_app_label:Get App`,
        function: () => this.openPKSpotinAppStore(),
        icon: "mobile_border",
        overflowPriority: 7,
      });
    }

    buttons.push({
      id: "account",
      spacerBefore: !isCompact,
      name: signedIn
        ? shortUserDisplayName || $localize`Profile`
        : $localize`:@@login.nav_label:Account`,
      ...(signedIn
        ? {
            // Straight to the shareable page: /profile would render the
            // profile, then redirect and render it again (a visible flicker).
            link: ownUserId ? `/u/${ownUserId}` : "/profile",
            icon: "person",
            overflowPriority: 8,
            alwaysVisible: true,
            image: userPhoto || "",
            // Another athlete's profile is not "your" Profile tab.
            active:
              currentNavUrl.startsWith("/profile") ||
              (!!ownUserId &&
                (currentNavUrl === `/u/${ownUserId}` ||
                  currentNavUrl.startsWith(`/u/${ownUserId}/`) ||
                  currentNavUrl.startsWith(`/u/${ownUserId}?`))),
          }
        : {
            function: () => this.navigateToAccount(),
            icon: "manage_accounts",
            overflowPriority: 8,
            alwaysVisible: true,
            active:
              currentNavUrl.startsWith("/account") ||
              currentNavUrl.startsWith("/sign-in"),
          }),
    });

    return buttons;
  });

  readonly navigationMenuLabel = $localize`Navigation`;
  readonly navigationFabActions = computed<readonly FabMenuAction[]>(() =>
    (this.navbarConfig() ?? []).map((button) => ({
      id: button.id,
      label: button.name,
      icon: button.icon,
      image: button.image,
      outlineIcon: this.isOutlineIcon(button.icon),
    })),
  );

  onNavigationFabAction(id: string): void {
    const button = this.navbarConfig()?.find((button) => button.id === id);
    if (button?.link) void this.router.navigateByUrl(button.link);
    else button?.function?.();
  }

  readonly navbarOverflow = computed(() => {
    const navigationLayout = this.navigationLayout();

    return splitNavigationOverflow(
      this.navbarConfig() ?? [],
      navigationLayout === "rail"
        ? desktopNavigationSlotCount(
            this.navbarConfig() ?? [],
            (navigation) =>
              this.getDesktopLeadingSlotCount(
                navigation,
                this._desktopNavigationRailMeasurement(),
              ),
          )
        : 5,
      navigationLayout === "bottom"
        ? this.mobileVisibleDestinationCount()
        : Number.POSITIVE_INFINITY,
    );
  });
  readonly mobileVisibleDestinationCount = computed(() => {
    const width = this.responsive.viewportWidth();

    if (width === null || width >= 520) return 4;
    if (width >= 390) return 3;
    if (width >= 320) return 2;
    return 1;
  });
  readonly visibleNavbarButtons = computed(() => this.navbarOverflow().visible);
  readonly overflowNavbarButtons = computed(
    () => this.navbarOverflow().overflow,
  );
  readonly desktopLeadingNavbarButtons = computed(() =>
    this.visibleNavbarButtons().filter(
      (button) => !button.spacerBefore && !button.alwaysVisible,
    ),
  );
  readonly desktopTrailingNavbarButtons = computed(() =>
    this.visibleNavbarButtons().filter(
      (button) => button.spacerBefore || button.alwaysVisible,
    ),
  );
  readonly mobileLeadingNavbarButtons = computed(() =>
    this.visibleNavbarButtons().filter((button) => !button.alwaysVisible),
  );
  readonly mobileTrailingNavbarButtons = computed(() =>
    this.visibleNavbarButtons().filter((button) => button.alwaysVisible),
  );
  readonly hasNavbarOverflow = computed(
    () => this.overflowNavbarButtons().length > 0,
  );
  /** Moves keyboard focus past the navigation to the page content. */
  skipToMainContent(event: Event): void {
    event.preventDefault();
    const main = this._document?.getElementById("main-content");
    if (!main) return;
    const target = main.querySelector<HTMLElement>("h1, [role='main'], main") ?? main;
    if (target !== main && !target.hasAttribute("tabindex")) {
      target.setAttribute("tabindex", "-1");
    }
    target.focus();
  }

  /** Appended to a navigation link's name while one of its events is live. */
  readonly moreNavigationLabel = $localize`:More navbar button label|A very short label that opens overflow navigation@@more.nav:More`;
  readonly overflowNavigationActive = computed(() =>
    this.overflowNavbarButtons().some(
      (button) =>
        !!button.active ||
        (!!button.link && this.isNavbarLinkActive(button.link)),
    ),
  );

  private observeDesktopNavigationLayout(): void {
    this._desktopNavigationLayoutObserver?.disconnect();

    const rail = this._desktopNavigationRail?.querySelector<HTMLElement>(
      ".nav-rail",
    );
    const footer = this._desktopNavigationFooter;
    if (!rail || !footer || typeof ResizeObserver === "undefined") return;

    this._desktopNavigationLayoutObserver = new ResizeObserver(() =>
      this.scheduleDesktopNavigationMeasurement(),
    );
    this._desktopNavigationLayoutObserver.observe(rail);
    this._desktopNavigationLayoutObserver.observe(footer);
    this.scheduleDesktopNavigationMeasurement();
  }

  private scheduleDesktopNavigationMeasurement(): void {
    if (
      this._desktopNavigationMeasurementFrame !== undefined ||
      typeof window === "undefined"
    ) {
      return;
    }

    this._desktopNavigationMeasurementFrame = window.requestAnimationFrame(() => {
      this._desktopNavigationMeasurementFrame = undefined;
      this.measureDesktopNavigationLayout();
    });
  }

  private measureDesktopNavigationLayout(): void {
    if (!this.usesNavigationRail()) return;

    const rail = this._desktopNavigationRail?.querySelector<HTMLElement>(
      ".nav-rail",
    );
    const footer = this._desktopNavigationFooter;
    const firstLeadingButton = rail?.querySelector<HTMLElement>(
      "[data-desktop-leading-navigation]",
    );
    if (!rail || !footer || !firstLeadingButton) return;

    const railRect = rail.getBoundingClientRect();
    const footerRect = footer.getBoundingClientRect();
    const buttonRect = firstLeadingButton.getBoundingClientRect();
    const railStyle = getComputedStyle(rail);
    const railGap = Number.parseFloat(railStyle.rowGap);
    const railPaddingBottom = Number.parseFloat(railStyle.paddingBottom);
    const buttonStep =
      buttonRect.height + (Number.isFinite(railGap) ? railGap : 0);
    if (railRect.height <= 0 || buttonStep <= 0) return;

    const footerGap = Number.parseFloat(getComputedStyle(footer).rowGap);
    const footerButton = footer.querySelector<HTMLElement>(
      "[data-desktop-trailing-navigation]",
    );
    if (!footerButton) return;

    const languageFooterButton = footer.querySelector<HTMLElement>(
      '[data-navigation-id="language"]',
    );
    const languageFooterHeight =
      footerButton.getBoundingClientRect().height +
      (Number.isFinite(footerGap) ? footerGap : 0);
    const footerHeightWithoutLanguage =
      footerRect.height - (languageFooterButton ? languageFooterHeight : 0);
    const nextMeasurement = {
      leadingHeightWithoutLanguage:
        railRect.bottom -
        (Number.isFinite(railPaddingBottom) ? railPaddingBottom : 0) -
        footerHeightWithoutLanguage -
        buttonRect.top,
      languageFooterHeight,
      buttonStep,
    };
    const currentMeasurement = this._desktopNavigationRailMeasurement();
    if (
      !currentMeasurement ||
      currentMeasurement.leadingHeightWithoutLanguage !==
        nextMeasurement.leadingHeightWithoutLanguage ||
      currentMeasurement.languageFooterHeight !==
        nextMeasurement.languageFooterHeight ||
      currentMeasurement.buttonStep !== nextMeasurement.buttonStep
    ) {
      this._desktopNavigationRailMeasurement.set(nextMeasurement);
    }
  }

  private getDesktopLeadingSlotCount(
    navigation: NavigationOverflow<NavbarButton>,
    measurement: DesktopNavigationRailMeasurement | null,
  ): number {
    if (!measurement) return this.navbarConfig()?.length ?? 0;

    const languageIsVisible = navigation.visible.some(
      (button) => button.spacerBefore && !button.alwaysVisible,
    );
    const leadingHeight =
      measurement.leadingHeightWithoutLanguage -
      (languageIsVisible ? measurement.languageFooterHeight : 0);
    return Math.max(
      0,
      Math.floor((leadingHeight + 0.5) / measurement.buttonStep),
    );
  }

  private isNavbarLinkActive(link: string): boolean {
    const currentUrl = this.currentNavUrl();
    return currentUrl === link || currentUrl.startsWith(`${link}/`);
  }

  private isMobileAppStoreBrowser(): boolean {
    return this._platformService.isMobileAppStoreBrowser();
  }

  isOutlineIcon(icon: string): boolean {
    return icon.endsWith("_border");
  }
}
