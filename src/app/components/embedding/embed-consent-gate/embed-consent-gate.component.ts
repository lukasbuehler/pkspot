import { isPlatformServer, PlatformLocation } from "@angular/common";
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  Injector,
  LOCALE_ID,
  makeStateKey,
  PendingTasks,
  PLATFORM_ID,
  signal,
  TransferState,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatIconModule } from "@angular/material/icon";
import { environment } from "../../../../environments/environment.default";
import { LocaleCode } from "../../../../db/models/Interfaces";
import { ConsentService } from "../../../services/consent.service";
import {
  EmbedContentRef,
  embedContentRef,
  embeddingSiteName,
  embeddingSiteOrigin,
  frameStorage,
} from "../../../shared/embed-consent";
import { buildUnembeddedUrlFromHref } from "../../../shared/embedded-url";

/** The content name, looked up while the server renders this page. */
const CONTENT_NAME_KEY = makeStateKey<string | null>("embed-consent-content-name");

/**
 * The click-to-load dialog of an embedded page. Until the visitor loads the
 * content, the page contacts nothing but PK Spot's hosting: the server renders
 * only this dialog, and the content name comes with the page.
 */
@Component({
  selector: "app-embed-consent-gate",
  imports: [MatButtonModule, MatIconModule],
  templateUrl: "./embed-consent-gate.component.html",
  styleUrl: "./embed-consent-gate.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EmbedConsentGateComponent {
  private readonly consent = inject(ConsentService);
  private readonly location = inject(PlatformLocation);
  private readonly transferState = inject(TransferState);
  private readonly injector = inject(Injector);
  private readonly locale = inject<LocaleCode>(LOCALE_ID);

  readonly content: EmbedContentRef = embedContentRef(
    this.location.pathname,
    this.location.search,
  );
  readonly contentName = signal<string | null>(
    this.transferState.get(CONTENT_NAME_KEY, null),
  );
  /** Read after hydration, because the server cannot know the embedding site. */
  readonly siteName = signal<string | null>(null);
  readonly remembered = signal(true);
  /**
   * The app has no event replay, so a click before hydration would be lost.
   * The button stays disabled until it works.
   */
  readonly interactive = signal(false);

  readonly openUrl = buildUnembeddedUrlFromHref(
    environment.baseUrl + this.location.pathname + this.location.search,
  );
  readonly privacyPolicyUrl = buildUnembeddedUrlFromHref(
    environment.baseUrl + this.location.pathname.replace(/\/embedded(\/.*)?$/, "/privacy-policy"),
    { includeEmbedCtaUtm: false },
  );

  readonly title = computed(() => {
    const name = this.contentName();
    switch (this.content.kind) {
      case "map":
        return $localize`:@@embedConsent.title.map:Parkour Spot map`;
      case "event":
      case "event-map":
        return name ?? $localize`:@@embedConsent.title.event:Parkour event`;
      case "events":
        return $localize`:@@embedConsent.title.events:Parkour events`;
      case "community":
        return name
          ? $localize`:@@embedConsent.title.community:Parkour in ${name}:name:`
          : $localize`:@@embedConsent.title.communityFallback:Parkour community`;
      case "spots":
        return this.content.count === 1 && name
          ? name
          : $localize`:@@embedConsent.title.spots:${this.content.count}:count: Spots`;
      default:
        return $localize`:@@embedConsent.title.selection:Spots and events`;
    }
  });

  readonly eyebrow = computed(() => {
    switch (this.content.kind) {
      case "map":
      case "event-map":
        return $localize`:@@embedConsent.eyebrow.map:PK Spot map`;
      case "event":
        return $localize`:@@embedConsent.eyebrow.event:PK Spot event`;
      case "events":
        return $localize`:@@embedConsent.eyebrow.events:PK Spot event calendar`;
      default:
        return $localize`:@@embedConsent.eyebrow.default:Embedded from PK Spot`;
    }
  });

  readonly icon = computed(() => {
    switch (this.content.kind) {
      case "event":
      case "events":
        return "event";
      case "community":
        return "groups";
      case "spots":
      case "selection":
        return "location_on";
      default:
        return "map";
    }
  });

  readonly loadLabel = computed(() => {
    if (this.content.showsMap) return $localize`:@@embedConsent.load.map:Load map`;
    switch (this.content.kind) {
      case "event":
        return $localize`:@@embedConsent.load.event:Load event`;
      case "events":
        return $localize`:@@embedConsent.load.events:Load events`;
      case "spots":
        return $localize`:@@embedConsent.load.spots:Load Spots`;
      default:
        return $localize`:@@embedConsent.load.content:Load content`;
    }
  });

  constructor() {
    if (isPlatformServer(inject(PLATFORM_ID))) {
      inject(PendingTasks).run(() => this.lookUpContentName());
    }
    afterNextRender(() => {
      const origin = embeddingSiteOrigin(window);
      this.siteName.set(embeddingSiteName(origin));
      this.remembered.set(origin !== null && frameStorage(window) !== null);
      this.interactive.set(true);
    });
  }

  load(): void {
    this.consent.grantEmbedConsent();
  }

  /**
   * Runs on the server only, where reading Firestore involves no visitor
   * browser. The browser takes the name from the transferred state and never
   * fetches it before the visitor loads the content.
   */
  private async lookUpContentName(): Promise<void> {
    const { id, kind } = this.content;
    if (!id) return;
    let name: string | null = null;
    try {
      if (kind === "event" || kind === "event-map") {
        const { EventsService } = await import("../../../services/firebase/firestore/events.service");
        const event = await this.injector.get(EventsService).getEventBySlugOrId(id);
        name = event?.published && event.visibility === "public" ? event.name : null;
      } else if (kind === "community") {
        const { LandingPagesService } = await import("../../../services/firebase/firestore/landing-pages.service");
        const page = await this.injector.get(LandingPagesService).getCommunityPage(id);
        name = page && !page.notFound ? page.displayName : null;
      } else if (kind === "spots") {
        const { SpotSelectionDataService } = await import("../../../services/spot-selection-data.service");
        const spot = await this.injector.get(SpotSelectionDataService).resolve(id, this.locale);
        name = spot.name() || null;
      }
    } catch (error) {
      console.warn("EmbedConsentGate: could not name the embedded content", error);
    }
    name = name?.trim().slice(0, 120) || null;
    this.transferState.set(CONTENT_NAME_KEY, name);
    this.contentName.set(name);
  }
}
