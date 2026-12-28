import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  CUSTOM_ELEMENTS_SCHEMA,
  ElementRef,
  Inject,
  OnDestroy,
  PLATFORM_ID,
  ViewChild,
  inject,
  signal,
  computed,
  effect,
  input,
  output,
} from "@angular/core";
import { MatButtonModule, MatIconButton } from "@angular/material/button";
import { MatIcon } from "@angular/material/icon";
import {
  MatDialogRef,
  MAT_DIALOG_DATA,
  MatDialog,
  MatDialogModule,
} from "@angular/material/dialog";
import { StorageService } from "../../services/firebase/storage.service";

// Swiper
import Swiper from "swiper";
import { Navigation, Pagination, Zoom } from "swiper/modules";

import { isPlatformBrowser, NgOptimizedImage } from "@angular/common";
import {
  AnyMedia,
  ExternalImage,
  ExternalVideo,
  StorageImage,
  StorageVideo,
} from "../../../db/models/Media";
import { MediaReportDialogComponent } from "../../media-report-dialog/media-report-dialog.component";
import { MatProgressSpinnerModule } from "@angular/material/progress-spinner";
import { MapsApiService } from "../../services/maps-api.service";
import { isFirstPartyStorageUrl } from "../../utils/first-party-media-url";
import { hostedMediaCredit } from "./media-credit";
import { ExternalMediaPreferencesService } from "../../services/external-media-preferences.service";
import { YoutubePlayerComponent } from "../youtube-player/youtube-player.component";
import type { PendingMediaPreview } from "../../services/firebase/firestore/media-upload-status.service";

export type ImgCarouselImageFit = "cover" | "contain";

/** Photos are mostly landscape; used until an image has loaded its real size. */
const DEFAULT_IMAGE_ASPECT_RATIO = 4 / 3;

export interface ImgCarouselTrailingPhoto {
  src: string;
  attribution: string | null;
}

/** Matches the 4:3 size the Google Place photo is requested at. */
const TRAILING_PHOTO_ASPECT_RATIO = 4 / 3;

@Component({
  selector: "app-img-carousel",
  imports: [
    YoutubePlayerComponent,
    NgOptimizedImage,
    MatProgressSpinnerModule,
    MatButtonModule,
    MatIconButton,
    MatIcon,
  ],
  templateUrl: "./img-carousel.component.html",
  styleUrl: "./img-carousel.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ImgCarouselComponent implements AfterViewInit, OnDestroy {
  /** What the photos show, usually the Spot or event name. */
  readonly imageDescription = input("PK Spot");
  /**
   * One alt text per media item. Numbering tells screen-reader users the
   * photos apart instead of repeating the same name for every photo.
   */
  readonly imageAlts = computed(() => {
    const name = this.imageDescription();
    const total = this.media()?.length ?? 0;
    if (total <= 1) return [name];
    return Array.from(
      { length: total },
      (_, i) =>
        $localize`:@@media.image_alt_numbered:${name}:name:, photo ${i + 1}:index: of ${total}:total:`,
    );
  });
  /** Names the keyboard button over each photo, e.g. "Open Lindenhof, photo 1 of 3". */
  readonly openPhotoLabels = computed(() =>
    this.imageAlts().map(
      (alt) => $localize`:@@img_carousel.open_photo:Open ${alt}:photo: full screen`,
    ),
  );
  readonly trailingPhotoAlt = computed(
    () =>
      $localize`:@@media.google_photo_alt:${this.imageDescription()}:name: on Google Maps`,
  );
  readonly muteVideoLabel = $localize`:@@media.video_mute:Mute video`;
  readonly unmuteVideoLabel = $localize`:@@media.video_unmute:Unmute video`;
  readonly trailingPhotoAspectRatio = TRAILING_PHOTO_ASPECT_RATIO;
  media = input<AnyMedia[] | undefined>();
  processingMedia = input<PendingMediaPreview[]>([]);
  /**
   * A third-party photo shown after the Spot's own media, such as the linked
   * Google Place photo. It is never stored, opened in the viewer or reported.
   */
  trailingPhoto = input<ImgCarouselTrailingPhoto | null>(null);
  spotId = input<string | undefined>();
  reportContext = input<"spot" | "event" | "media">("media");
  reportTargetId = input<string | undefined>();

  /** Tracks images that failed to load and are being retried */
  imageLoadErrors = signal<Set<number>>(new Set());
  /** Tracks storage images whose resized variant failed and should use the original object. */
  originalFallbackIndices = signal<Set<number>>(new Set());
  /** Tracks storage images whose original object failed and should use the extension failed copy. */
  failedCopyFallbackIndices = signal<Set<number>>(new Set());

  imageFits = input<readonly ImgCarouselImageFit[]>([]);
  imageBackgroundColors = input<readonly (string | null | undefined)[]>([]);

  /** Tracks the retry count for each image index */
  private retryCountMap = new Map<number, number>();
  private readonly MAX_RETRIES = 10;
  private readonly RETRY_DELAY_MS = 3000;

  /** Tracks indices of images that should be hidden (e.g. broken external images) */
  hiddenIndices = signal<Set<number>>(new Set());

  mediaRemove = output<AnyMedia>();
  imageAspectRatios = signal<Map<number, number>>(new Map());
  previewTrackWidth = signal(1);
  canScrollLeft = signal(false);
  canScrollRight = signal(false);
  videoMuted = signal(true);
  private readonly temporaryExternalMediaDurationMs = 60 * 60 * 1000;
  private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
  private readonly mediaPreferences = inject(ExternalMediaPreferencesService);
  readonly externalMediaPreference = this.mediaPreferences.external;
  readonly viewerOpen = signal(false);
  readonly youtubeIds = computed(() => (this.media() ?? []).map((item) => item instanceof ExternalVideo ? item.youtubeId : null));
  /** Per item: the "External media" link, else the credit of a hosted photo. */
  readonly mediaSourceLinks = computed(() =>
    (this.media() ?? []).map((item) => {
      const externalUrl = this.getExternalSourceUrl(item);
      if (externalUrl) return { external: true, url: externalUrl, label: null };
      const credit = hostedMediaCredit(item);
      return credit ? { external: false, ...credit } : null;
    }),
  );

  hasBlockedExternalMedia = computed(() =>
    (this.media() ?? []).some(
      (mediaObj, index) =>
        this.isExternalMedia(mediaObj) &&
        this.isPreviewMedia(mediaObj) &&
        !this.hiddenIndices().has(index) &&
        !mediaObj.isReported &&
        !this.isExternalMediaAllowed(mediaObj),
    ),
  );

  mapsApiService = inject(MapsApiService);
  private resizeAnimationFrame: number | null = null;
  private previewResizeObserver: ResizeObserver | null = null;
  private autoplayIntersectionObserver: IntersectionObserver | null = null;
  private readonly autoplayVideos = new Map<number, HTMLVideoElement>();
  private readonly videoCurrentTimes = new Map<number, number>();
  private previewPointerStartX = 0;
  private previewPointerStartY = 0;
  private previewPointerStartScrollLeft = 0;
  private hasPreviewPointerStart = false;
  private readonly previewClickMoveThresholdPx = 6;
  private readonly previewGapPx = 10;
  private readonly containedImageDefaultBackground =
    "var(--mat-sys-surface-container-highest)";
  readonly scrollLeftLabel = $localize`:@@media.scroll_left:Previous photos`;
  readonly scrollRightLabel = $localize`:@@media.scroll_right:Next photos`;

  @ViewChild("previewViewport")
  private previewViewport: ElementRef<HTMLElement> | undefined;

  @ViewChild("previewScroller")
  private previewScroller: ElementRef<HTMLElement> | undefined;

  constructor(
    public dialog: MatDialog,
    public storageService: StorageService,
  ) {
    effect(() => {
      this.processingMedia();
      this.trailingPhoto();
      this.media();
      this.externalMediaPreference();
      this.queuePreviewResize();
    });
  }

  ngAfterViewInit(): void {
    if (
      typeof ResizeObserver !== "undefined" &&
      this.previewViewport?.nativeElement
    ) {
      this.previewResizeObserver = new ResizeObserver(() => {
        this.queuePreviewResize();
      });
      this.previewResizeObserver.observe(this.previewViewport.nativeElement);
    }
    if (typeof IntersectionObserver !== "undefined") {
      this.autoplayIntersectionObserver = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            const video = entry.target as HTMLVideoElement;
            if (entry.isIntersecting && entry.intersectionRatio >= 0.35) {
              void video.play().catch(() => {
                // Muted autoplay can still be blocked on some platforms.
              });
            } else {
              video.pause();
            }
          }
        },
        { threshold: [0, 0.35, 0.7] },
      );
    }
    this.queuePreviewResize();
  }

  ngOnDestroy(): void {
    if (this.resizeAnimationFrame !== null) {
      cancelAnimationFrame(this.resizeAnimationFrame);
    }
    this.previewResizeObserver?.disconnect();
    this.autoplayIntersectionObserver?.disconnect();
    this.autoplayVideos.clear();
  }

  /**
   * Called when an image fails to load.
   * For StorageImages, this likely means the resized version isn't ready yet.
   */
  onImageError(event: Event, index: number, mediaObj: AnyMedia): void {
    if (mediaObj instanceof StorageImage) {
      if (this.failedCopyFallbackIndices().has(index)) {
        console.warn(
          `All storage fallbacks failed for image at index ${index}`,
        );
        this.hiddenIndices.update((set) => {
          const newSet = new Set(set);
          newSet.add(index);
          return newSet;
        });
        return;
      }

      if (this.originalFallbackIndices().has(index)) {
        this.failedCopyFallbackIndices.update((set) => {
          const newSet = new Set(set);
          newSet.add(index);
          return newSet;
        });
        this.imageLoadErrors.update((set) => {
          const newSet = new Set(set);
          newSet.delete(index);
          return newSet;
        });
        mediaObj.isProcessing.set(false);
        return;
      }

      const currentRetries = this.retryCountMap.get(index) ?? 0;
      if (currentRetries >= this.MAX_RETRIES) {
        console.warn(
          `Max retries reached for resized image at index ${index}; falling back to original`,
        );
        this.originalFallbackIndices.update((set) => {
          const newSet = new Set(set);
          newSet.add(index);
          return newSet;
        });
        this.imageLoadErrors.update((set) => {
          const newSet = new Set(set);
          newSet.delete(index);
          return newSet;
        });
        mediaObj.isProcessing.set(false);
        return;
      }

      // Mark this image as having an error (shows spinner)
      mediaObj.isProcessing.set(true);
      this.imageLoadErrors.update((set) => {
        const newSet = new Set(set);
        newSet.add(index);
        return newSet;
      });

      // Schedule a retry
      this.retryCountMap.set(index, currentRetries + 1);
      setTimeout(() => {
        this.retryImage(index, mediaObj);
      }, this.RETRY_DELAY_MS);
    } else if (mediaObj instanceof ExternalImage) {
      if (mediaObj.userId === "streetview") {
        this.mediaRemove.emit(mediaObj);
      }

      // For any broken external image, hide it.
      this.hiddenIndices.update((set) => {
        const newSet = new Set(set);
        newSet.add(index);
        return newSet;
      });
    }
  }

  /**
   * Retries loading an image by resetting its error state.
   */
  private retryImage(index: number, mediaObj: StorageImage): void {
    // Clear the error to trigger a reload
    this.imageLoadErrors.update((set) => {
      const newSet = new Set(set);
      newSet.delete(index);
      return newSet;
    });
  }

  /**
   * Called when an image successfully loads.
   */
  onImageLoad(event: Event, index: number, mediaObj: AnyMedia): void {
    if (mediaObj instanceof StorageImage) {
      mediaObj.isProcessing.set(false);
    }
    const image = event.currentTarget as HTMLImageElement;
    if (image.naturalWidth > 0 && image.naturalHeight > 0) {
      const aspectRatio = image.naturalWidth / image.naturalHeight;
      this.imageAspectRatios.update((ratios) => {
        const next = new Map(ratios);
        next.set(index, aspectRatio);
        return next;
      });
      const container = image.closest<HTMLElement>(".spot-img-container");
      container?.style.setProperty("--image-aspect-ratio", String(aspectRatio));
      this.queuePreviewResize();
    }
    this.retryCountMap.delete(index);
    this.imageLoadErrors.update((set) => {
      const newSet = new Set(set);
      newSet.delete(index);
      return newSet;
    });
  }

  onVideoMetadataLoaded(event: Event, index: number): void {
    const video = event.currentTarget as HTMLVideoElement;
    video.muted = this.videoMuted();
    const savedTime = this.videoCurrentTimes.get(index);
    if (savedTime !== undefined && Number.isFinite(savedTime)) {
      video.currentTime = Math.min(savedTime, video.duration || savedTime);
    }
    if (video.videoWidth > 0 && video.videoHeight > 0) {
      const aspectRatio = video.videoWidth / video.videoHeight;
      this.imageAspectRatios.update((ratios) => {
        const next = new Map(ratios);
        next.set(index, aspectRatio);
        return next;
      });
      const container = video.closest<HTMLElement>(".spot-img-container");
      container?.style.setProperty("--image-aspect-ratio", String(aspectRatio));
      this.queuePreviewResize();
    }
    this.registerAutoplayVideo(index, video);
  }

  onPreviewVideoTimeUpdate(event: Event, index: number): void {
    const video = event.currentTarget as HTMLVideoElement;
    if (Number.isFinite(video.currentTime)) {
      this.videoCurrentTimes.set(index, video.currentTime);
    }
  }

  private registerAutoplayVideo(index: number, video: HTMLVideoElement): void {
    const current = this.autoplayVideos.get(index);
    if (current === video) {
      return;
    }
    if (current) {
      this.autoplayIntersectionObserver?.unobserve(current);
      current.pause();
    }
    this.autoplayVideos.set(index, video);
    this.autoplayIntersectionObserver?.observe(video);
  }

  /**
   * Returns true if the image at the given index is currently being processed/loading.
   */
  isImageProcessing(index: number, mediaObj: AnyMedia): boolean {
    if (mediaObj instanceof StorageImage) {
      return (
        mediaObj.isProcessing() &&
        !this.originalFallbackIndices().has(index) &&
        !this.failedCopyFallbackIndices().has(index)
      );
    }
    return false;
  }

  getImageSrc(index: number, mediaObj: AnyMedia): string {
    if (mediaObj instanceof StorageImage) {
      if (this.failedCopyFallbackIndices().has(index)) {
        return mediaObj.getFailedOriginalSrc();
      }
      if (this.originalFallbackIndices().has(index)) {
        return mediaObj.getOriginalSrc();
      }
    }

    return mediaObj.getPreviewImageSrc();
  }

  isPreviewMedia(mediaObj: AnyMedia): boolean {
    return mediaObj instanceof ExternalVideo || mediaObj.type === "image";
  }

  shouldShowPreviewMedia(mediaObj: AnyMedia, index: number): boolean {
    return (
      this.isPreviewMedia(mediaObj) &&
      !this.hiddenIndices().has(index) &&
      !mediaObj.isReported &&
      (!this.isExternalMedia(mediaObj) || this.isExternalMediaAllowed(mediaObj))
    );
  }

  shouldShowExternalMediaGate(mediaObj: AnyMedia, index: number): boolean {
    const domain = this.getExternalMediaDomain(mediaObj);
    return (
      this.isExternalMedia(mediaObj) &&
      this.isPreviewMedia(mediaObj) &&
      !this.hiddenIndices().has(index) &&
      !mediaObj.isReported &&
      domain !== null &&
      !this.isExternalMediaAllowed(mediaObj) &&
      index === this.getFirstBlockedExternalMediaIndexForDomain(domain)
    );
  }

  isExternalVideo(mediaObj: AnyMedia): mediaObj is ExternalVideo {
    return mediaObj instanceof ExternalVideo;
  }

  allowExternalMediaDomain(mediaObj: AnyMedia): void {
    this.allowExternalMediaDomainWithDuration(mediaObj, null);
  }

  allowExternalMediaDomainTemporarily(mediaObj: AnyMedia): void {
    this.allowExternalMediaDomainWithDuration(
      mediaObj,
      Date.now() + this.temporaryExternalMediaDurationMs,
    );
  }

  private allowExternalMediaDomainWithDuration(
    mediaObj: AnyMedia,
    expiresAt: number | null,
  ): void {
    const domain = this.getExternalMediaDomain(mediaObj);
    if (!domain) {
      return;
    }
    const preference = this.externalMediaPreference();
    const temporaryAllowedDomains = { ...(preference.temporaryAllowedDomains ?? {}) };
    if (expiresAt === null) delete temporaryAllowedDomains[domain];
    else temporaryAllowedDomains[domain] = expiresAt;
    this.mediaPreferences.setExternal({
      ...preference,
      allowedDomains: expiresAt === null && !preference.allowedDomains.includes(domain)
        ? [...preference.allowedDomains, domain] : preference.allowedDomains,
      temporaryAllowedDomains,
    });
    this.queuePreviewResize();
  }

  allowAllExternalMedia(): void {
    const next = {
      ...this.externalMediaPreference(),
      allowAll: true,
    };
    this.mediaPreferences.setExternal(next);
    this.queuePreviewResize();
  }

  getExternalMediaSourceLabel(mediaObj?: AnyMedia): string | null {
    const externalMediaObj =
      mediaObj && this.isExternalMedia(mediaObj)
        ? mediaObj
        : (this.media() ?? []).find((item) => this.isExternalMedia(item));
    if (!externalMediaObj) {
      return null;
    }
    return (
      externalMediaObj.attributionText ||
      externalMediaObj.attribution?.author ||
      externalMediaObj.attribution?.title ||
      this.getExternalMediaDomain(externalMediaObj)
    );
  }

  getExternalMediaDomainLabel(mediaObj: AnyMedia): string | null {
    return this.getExternalMediaDomain(mediaObj);
  }

  getTemporaryExternalMediaExpiry(mediaObj: AnyMedia): number | null {
    const domain = this.getExternalMediaDomain(mediaObj);
    if (!domain) {
      return null;
    }
    return (
      this.externalMediaPreference().temporaryAllowedDomains?.[domain] ?? null
    );
  }

  private isExternalMediaAllowed(mediaObj: AnyMedia): boolean {
    const domain = this.getExternalMediaDomain(mediaObj);
    if (!domain) {
      return false;
    }
    const preference = this.externalMediaPreference();
    const temporaryExpiry = preference.temporaryAllowedDomains?.[domain];
    return (
      preference.allowAll ||
      preference.allowedDomains.includes(domain) ||
      (typeof temporaryExpiry === "number" && temporaryExpiry > Date.now())
    );
  }

  private getFirstBlockedExternalMediaIndexForDomain(domain: string): number {
    return (this.media() ?? []).findIndex(
      (mediaObj, index) =>
        this.isExternalMedia(mediaObj) &&
        this.isPreviewMedia(mediaObj) &&
        this.getExternalMediaDomain(mediaObj) === domain &&
        !this.hiddenIndices().has(index) &&
        !mediaObj.isReported &&
        !this.isExternalMediaAllowed(mediaObj),
    );
  }

  private getExternalMediaDomain(mediaObj: AnyMedia): string | null {
    if (!this.isExternalMedia(mediaObj)) {
      return null;
    }
    return this.getUrlDomain(mediaObj.src);
  }

  /**
   * Source link for media loaded from another site. Photos PK Spot hosts,
   * including imported ones, are not external; they show their credit
   * through hostedMediaCredit instead.
   */
  getExternalSourceUrl(mediaObj: AnyMedia): string | null {
    if (
      !(mediaObj instanceof ExternalImage || mediaObj instanceof ExternalVideo) ||
      mediaObj.userId === "streetview" ||
      isFirstPartyStorageUrl(mediaObj.src)
    ) {
      return null;
    }
    return (
      mediaObj.sourcePageUrl ||
      mediaObj.attribution?.source_url ||
      this.getRemoteUrl(mediaObj.src)
    );
  }

  getReferrerPolicyForMedia(mediaObj: AnyMedia): "no-referrer" | null {
    return mediaObj.userId === "streetview" ? null : "no-referrer";
  }

  imageClick(index: number) {
    const mediaObj = this.media()?.[index];
    if (!mediaObj || !this.shouldShowPreviewMedia(mediaObj, index)) {
      return;
    }
    this.openImageViewer(index);
  }

  onExternalSourceClick(event: MouseEvent): void {
    event.stopPropagation();
  }

  onExternalMediaGateCardClick(event: MouseEvent): void {
    event.preventDefault();
    event.stopPropagation();
  }

  togglePreviewVideoMuted(event: MouseEvent): void {
    event.preventDefault();
    event.stopPropagation();
    this.videoMuted.update((muted) => !muted);
    this.syncPreviewVideosMuted();
  }

  onPreviewScroll(): void {
    this.queuePreviewResize();
  }

  scrollPreview(direction: "left" | "right"): void {
    const scroller = this.previewScroller?.nativeElement;
    if (!scroller) {
      return;
    }

    const distance = Math.max(scroller.clientWidth * 0.72, 180);
    const maxScrollLeft = this.getMaxPreviewScrollLeft(this.previewTrackWidth());
    const currentScrollLeft = this.getBoundedScrollLeft(
      scroller.scrollLeft,
      maxScrollLeft,
    );
    const targetScrollLeft = this.getBoundedScrollLeft(
      currentScrollLeft + (direction === "right" ? distance : -distance),
      maxScrollLeft,
    );

    scroller.scrollTo({
      left: targetScrollLeft,
      behavior: "smooth",
    });
  }

  onPreviewClick(event: MouseEvent): void {
    const scroller = this.previewScroller?.nativeElement;
    const movedSincePointerDown =
      this.hasPreviewPointerStart &&
      (Math.abs(event.clientX - this.previewPointerStartX) >
        this.previewClickMoveThresholdPx ||
        Math.abs(event.clientY - this.previewPointerStartY) >
          this.previewClickMoveThresholdPx ||
        Math.abs(
          (scroller?.scrollLeft ?? this.previewPointerStartScrollLeft) -
            this.previewPointerStartScrollLeft,
        ) > this.previewClickMoveThresholdPx);
    this.hasPreviewPointerStart = false;

    if (movedSincePointerDown) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    const viewport = this.previewViewport?.nativeElement;
    if (!viewport) {
      return;
    }

    const clickX = event.clientX;
    let closestIndex: number | null = null;
    let closestDistance = Number.POSITIVE_INFINITY;

    for (const item of Array.from(
      viewport.querySelectorAll<HTMLElement>(".spot-img-container"),
    )) {
      const index = Number(item.dataset["mediaIndex"]);
      if (!Number.isFinite(index)) {
        continue;
      }

      const rect = item.getBoundingClientRect();
      const distance = Math.abs(rect.left + rect.width / 2 - clickX);
      if (distance < closestDistance) {
        closestDistance = distance;
        closestIndex = index;
      }
    }

    if (closestIndex !== null) {
      this.imageClick(closestIndex);
    }
  }

  onPreviewPointerDown(event: PointerEvent): void {
    const scroller = this.previewScroller?.nativeElement;
    if (!scroller || event.button !== 0) {
      return;
    }

    this.hasPreviewPointerStart = true;
    this.previewPointerStartX = event.clientX;
    this.previewPointerStartY = event.clientY;
    this.previewPointerStartScrollLeft = scroller.scrollLeft;
  }

  getImageAspectRatio(index: number): string {
    return String(this.youtubeIds()[index] ? 16 / 9 : this.imageAspectRatios().get(index) ?? DEFAULT_IMAGE_ASPECT_RATIO);
  }

  getImagePreviewFit(index: number): ImgCarouselImageFit {
    return this.imageFits()[index] ?? "cover";
  }

  getImagePreviewBackgroundColor(index: number): string | null {
    if (this.getImagePreviewFit(index) !== "contain") {
      return null;
    }

    return (
      this.imageBackgroundColors()[index] ??
      this.containedImageDefaultBackground
    );
  }

  openImageViewer(index: number = 0) {
    const previewVideo = this.autoplayVideos.get(index);
    const previewVideoParent = previewVideo?.parentNode ?? null;
    const previewVideoNextSibling = previewVideo?.nextSibling ?? null;
    if (previewVideo) {
      this.autoplayIntersectionObserver?.unobserve(previewVideo);
    }
    this.viewerOpen.set(true);
    const dialogRef = this.dialog.open(SwiperDialogComponent, {
      data: {
        media: this.media(),
        imageAlts: this.imageAlts(),
        index: index,
        spotId: this.spotId(),
        reportContext: this.reportContext(),
        reportTargetId: this.reportTargetId() ?? this.spotId(),
        initialVideoMuted: this.videoMuted(),
        initialVideoTime:
          previewVideo?.currentTime ?? this.videoCurrentTimes.get(index),
        reusedVideoElement: previewVideo,
        reusedVideoParent: previewVideoParent,
        reusedVideoNextSibling: previewVideoNextSibling,
      },
      hasBackdrop: true,
      maxWidth: "95vw",
      maxHeight: "95vh",
      panelClass: "dialog",
      ariaLabel: $localize`:@@img_carousel.viewer_label:Photo viewer`,
    });

    dialogRef.afterClosed().subscribe((result) => {
      this.viewerOpen.set(false);
      if (previewVideo && previewVideoParent) {
        previewVideo.removeAttribute("controls");
        previewVideo.classList.remove("swiper-video");
        previewVideo.style.position = "";
        previewVideo.style.inset = "";
        previewVideo.style.width = "";
        previewVideo.style.height = "";
        previewVideo.style.maxWidth = "";
        previewVideo.style.maxHeight = "";
        previewVideo.style.objectFit = "";
        previewVideoParent.insertBefore(previewVideo, previewVideoNextSibling);
        this.autoplayIntersectionObserver?.observe(previewVideo);
      }
      if (typeof result?.videoMuted === "boolean") {
        this.videoMuted.set(result.videoMuted);
        this.syncPreviewVideosMuted();
      }
      if (
        typeof result?.mediaIndex === "number" &&
        typeof result?.videoCurrentTime === "number"
      ) {
        this.videoCurrentTimes.set(result.mediaIndex, result.videoCurrentTime);
        const video = this.autoplayVideos.get(result.mediaIndex);
        if (video) {
          video.currentTime = Math.min(
            result.videoCurrentTime,
            video.duration || result.videoCurrentTime,
          );
        }
      }
      if (result?.reportedMediaIndex !== undefined) {
        console.log(
          "Hiding reported media at index",
          result.reportedMediaIndex,
        );
        this.hiddenIndices.update((set) => {
          const newSet = new Set(set);
          newSet.add(result.reportedMediaIndex);
          return newSet;
        });
      }
    });
  }

  private syncPreviewVideosMuted(): void {
    const muted = this.videoMuted();
    for (const video of this.autoplayVideos.values()) {
      video.muted = muted;
    }
  }

  private isExternalMedia(
    mediaObj: AnyMedia,
  ): mediaObj is ExternalImage | ExternalVideo {
    return !(mediaObj instanceof ExternalVideo && mediaObj.youtubeId) && (
      mediaObj instanceof ExternalImage ||
      mediaObj instanceof ExternalVideo
    ) && mediaObj.userId !== "streetview" &&
      this.getRemoteUrl(mediaObj.src) !== null &&
      !isFirstPartyStorageUrl(mediaObj.src);
  }


  private getUrlDomain(url: string | null): string | null {
    const remoteUrl = this.getRemoteUrl(url);
    if (!remoteUrl || !this.isBrowser) {
      return null;
    }
    try {
      return new URL(remoteUrl).hostname.replace(/^www\./, "");
    } catch {
      return null;
    }
  }

  private getRemoteUrl(url: string | null): string | null {
    if (!url) {
      return null;
    }
    try {
      const parsed = new URL(url);
      return parsed.protocol === "http:" || parsed.protocol === "https:"
        ? parsed.toString()
        : null;
    } catch {
      return null;
    }
  }

  private queuePreviewResize(): void {
    if (typeof requestAnimationFrame !== "function") {
      return;
    }

    if (this.resizeAnimationFrame !== null) {
      cancelAnimationFrame(this.resizeAnimationFrame);
    }

    this.resizeAnimationFrame = requestAnimationFrame(() => {
      this.resizeAnimationFrame = null;
      this.resizePreviewItems();
    });
  }

  private resizePreviewItems(): void {
    const viewport = this.previewViewport?.nativeElement;
    const scroller = this.previewScroller?.nativeElement;
    if (!viewport || !scroller) {
      return;
    }

    const viewportRect = viewport.getBoundingClientRect();
    const viewportWidth = viewportRect.width;
    const viewportHeight = viewportRect.height;
    const layout = this.getPreviewLayout(viewportWidth, viewportHeight);
    const scrollLeft = this.getBoundedScrollLeft(
      scroller.scrollLeft,
      this.getMaxPreviewScrollLeft(layout.trackWidth),
    );
    let virtualLeft = layout.startInset;

    this.previewTrackWidth.set(layout.trackWidth);
    this.updatePreviewScrollState(layout.trackWidth);

    for (const item of Array.from(
      viewport.querySelectorAll<HTMLElement>(".spot-img-container"),
    )) {
      const aspectRatio = Number(
        item.style.getPropertyValue("--image-aspect-ratio"),
      );
      const fullWidth = item.classList.contains("youtube-preview")
        ? this.getYoutubePreviewWidth(viewportWidth, viewportHeight)
        : item.classList.contains("external-media-gate-card")
          ? this.getExternalMediaGateFullWidth(viewportWidth)
          : this.getPreviewFullWidth(viewportWidth, viewportHeight, aspectRatio);
      const virtualItemLeft = virtualLeft - scrollLeft;
      const virtualItemRight = virtualItemLeft + fullWidth;
      const visualLeft = Math.max(0, virtualItemLeft);
      const visualRight = Math.min(viewportWidth, virtualItemRight);
      const visualWidth = Math.max(0, visualRight - visualLeft);

      item.style.width = `${visualWidth}px`;
      item.style.left = `${visualLeft}px`;
      item.style.opacity = visualWidth > 0 ? "1" : "0";
      item.style.zIndex = "";

      const frame = item.querySelector<HTMLElement>(".spot-img-frame");
      if (frame) {
        if (item.classList.contains("contained-preview")) {
          frame.style.width = `${fullWidth}px`;
          frame.style.left = `${virtualItemLeft - visualLeft}px`;
        } else {
          frame.style.width = "";
          frame.style.left = "";
        }
      }

      virtualLeft += fullWidth + this.previewGapPx;
    }
  }

  private updatePreviewScrollState(trackWidth?: number): void {
    const scroller = this.previewScroller?.nativeElement;
    if (!scroller) {
      this.canScrollLeft.set(false);
      this.canScrollRight.set(false);
      return;
    }

    const scrollWidth = trackWidth ?? scroller.scrollWidth;
    const maxScrollLeft = this.getMaxPreviewScrollLeft(scrollWidth);
    const scrollLeft = this.getBoundedScrollLeft(
      scroller.scrollLeft,
      maxScrollLeft,
    );
    const tolerance = 4;

    this.canScrollLeft.set(scrollLeft > tolerance);
    this.canScrollRight.set(scrollLeft < maxScrollLeft - tolerance);
  }

  private getMaxPreviewScrollLeft(trackWidth: number): number {
    const scroller = this.previewScroller?.nativeElement;
    if (!scroller) {
      return 0;
    }

    return Math.max(trackWidth - scroller.clientWidth, 0);
  }

  private getBoundedScrollLeft(scrollLeft: number, maxScrollLeft: number): number {
    return Math.max(0, Math.min(scrollLeft, maxScrollLeft));
  }

  private getPreviewLayout(
    viewportWidth: number,
    viewportHeight: number,
  ): { startInset: number; trackWidth: number } {
    const mediaItems = this.media() ?? [];
    const processingItems = this.processingMedia();
    const widths: number[] = [];

    for (let index = 0; index < mediaItems.length; index++) {
      const mediaObj = mediaItems[index];
      if (
        !this.isPreviewMedia(mediaObj) ||
        (this.isExternalMedia(mediaObj) &&
          !this.isExternalMediaAllowed(mediaObj) &&
          index !==
            this.getFirstBlockedExternalMediaIndexForDomain(
              this.getExternalMediaDomain(mediaObj) ?? "",
            )) ||
        this.hiddenIndices().has(index) ||
        mediaObj.isReported
      ) {
        continue;
      }

      widths.push(
        this.youtubeIds()[index]
          ? this.getYoutubePreviewWidth(viewportWidth, viewportHeight)
          : this.shouldShowExternalMediaGate(mediaObj, index)
          ? this.getExternalMediaGateFullWidth(viewportWidth)
          : this.getPreviewFullWidth(
              viewportWidth,
              viewportHeight,
              Number(this.getImageAspectRatio(index)),
            ),
      );
    }

    for (let index = 0; index < processingItems.length; index++) {
      widths.push(
        this.getPreviewFullWidth(
          viewportWidth,
          viewportHeight,
          this.imageAspectRatios().get(mediaItems.length + index) ??
            DEFAULT_IMAGE_ASPECT_RATIO,
        ),
      );
    }

    if (this.trailingPhoto()) {
      widths.push(
        this.getPreviewFullWidth(
          viewportWidth,
          viewportHeight,
          TRAILING_PHOTO_ASPECT_RATIO,
        ),
      );
    }

    if (widths.length === 0) {
      return { startInset: 0, trackWidth: 1 };
    }

    const contentWidth =
      widths.reduce((total, width) => total + width, 0) +
      this.previewGapPx * (widths.length - 1);

    return {
      startInset: 0,
      trackWidth: Math.max(1, contentWidth),
    };
  }

  private getYoutubePreviewWidth(viewportWidth: number, viewportHeight: number): number {
    return Math.min(viewportWidth, Math.max(320, (viewportHeight - 36) * 16 / 9));
  }

  private getPreviewFullWidth(
    viewportWidth: number,
    viewportHeight: number,
    aspectRatio: number,
  ): number {
    const imageAspectRatio = Number.isFinite(aspectRatio)
      ? aspectRatio
      : DEFAULT_IMAGE_ASPECT_RATIO;
    const naturalWidth = viewportHeight * imageAspectRatio;
    const maxWidth = Math.min(420, viewportWidth * 0.76);
    return Math.max(112, Math.min(naturalWidth, maxWidth));
  }

  private getExternalMediaGateFullWidth(viewportWidth: number): number {
    return Math.max(200, Math.min(300, viewportWidth * 0.72));
  }
}

interface SwiperDialogData {
  media?: AnyMedia[];
  /** Alt text per item of `media`, in the same order. */
  imageAlts?: string[];
  index?: number;
  spotId?: string;
  reportContext?: "spot" | "event" | "media";
  reportTargetId?: string;
  initialVideoMuted?: boolean;
  initialVideoTime?: number;
  reusedVideoElement?: HTMLVideoElement;
  reusedVideoParent?: ParentNode | null;
  reusedVideoNextSibling?: ChildNode | null;
}

interface SwiperDialogResult {
  reportedMediaIndex?: number;
  mediaIndex?: number;
  videoMuted?: boolean;
  videoCurrentTime?: number;
}

@Component({
  selector: "swiper-dialog",
  template: `
    <div id="swiper" class="swiper w-100">
      <div class="swiper-wrapper">
        @for (mediaObj of getDialogMedia(); track $index) {
          @if (isDialogMedia(mediaObj)) {
            <div class="swiper-slide">
              <div class="swiper-zoom-container">
                <div class="swiper-img-container">
                  @if (youtubeVideoIds()[$index]) {
                    <app-youtube-player [src]="mediaObj.baseSrc" [active]="activeSlideIndex() === $index" />
                  } @else if (mediaObj.type === "video") {
                    @if (isReusedVideoMedia(mediaObj)) {
                      <div
                        class="swiper-video-reuse-host"
                        [attr.data-media-index]="
                          getOriginalMediaIndexFromDialogIndex($index)
                        "
                      ></div>
                    } @else {
                      <video
                        class="swiper-video"
                        [src]="getVideoSrc(mediaObj)"
                        controls
                        playsinline
                        [muted]="videoMuted()"
                        [attr.referrerpolicy]="
                          getReferrerPolicyForMedia(mediaObj)
                        "
                        (loadedmetadata)="onSwiperVideoLoaded($event, $index)"
                        (timeupdate)="onSwiperVideoTimeUpdate($event, $index)"
                        (volumechange)="onSwiperVideoVolumeChange($event)"
                      ></video>
                    }
                  } @else {
                    <img
                      ngSrc="{{ getSrc(mediaObj) }}"
                      [alt]="dialogAlts()[$index]"
                      fill
                      [attr.referrerpolicy]="
                        getReferrerPolicyForMedia(mediaObj)
                      "
                    />
                  }
                </div>
              </div>
            </div>
          }
        }
      </div>
      <!-- pagination -->
      <div class="swiper-pagination"></div>

      <!-- navigation buttons -->
      <div class="swiper-button-prev"></div>
      <div class="swiper-button-next"></div>

      <!-- scrollbar -->
      <!-- <div class="swiper-scrollbar"></div> -->

      <div class="swiper-top-left-actions">
        @if (getActiveExternalSourceUrl(); as sourceUrl) {
          <a
            mat-stroked-button
            class="swiper-external-source"
            [href]="sourceUrl"
            target="_blank"
            rel="noopener noreferrer"
          >
            <mat-icon>open_in_new</mat-icon>
            <span i18n="@@img_carousel.external_source">External source</span>
          </a>
        } @else if (getActiveCreditSourceUrl(); as creditUrl) {
          <a
            mat-stroked-button
            class="swiper-external-source"
            [href]="creditUrl"
            target="_blank"
            rel="noopener noreferrer"
          >
            <mat-icon>open_in_new</mat-icon>
            <span i18n="@@img_carousel.photo_source">Photo source</span>
          </a>
        }
        @if (canReportCurrentMedia()) {
          <button
            mat-stroked-button
            type="button"
            class="swiper-report-button"
            (click)="onReportClick()"
          >
            <mat-icon>flag</mat-icon>
            <span i18n="@@img_carousel.report_photo">Report photo</span>
          </button>
        }
      </div>
      @if (getActiveAttributionText(); as attributionText) {
        <div
          style="position: absolute; right: 10px; bottom: 10px; z-index: 1; color: white; background-color: #000000b0; border-radius: 12px; padding: 6px 10px; max-width: 70%;"
          class="mat-body-small"
        >
          {{ attributionText }}
        </div>
      }
      <button
        mat-icon-button
        style="display: flex; position: absolute; top: 10px; right: 10px; z-index: 1; color: white; background-color: #00000080;"
        aria-label="Close"
        i18n-aria-label="@@img_carousel.close_viewer"
        (click)="onNoClick()"
      >
        <mat-icon>close</mat-icon>
      </button>
    </div>
  `,
  imports: [
    MatDialogModule,
    MatButtonModule,
    MatIconButton,
    MatIcon,
    YoutubePlayerComponent,
    NgOptimizedImage,
  ],
  styles: [
    `
      :host {
        display: flex;
        aspect-ratio: 1;
        width: 100%;
        height: 100%;
      }

      /* On the photo in both themes. */
      .swiper-button-prev,
      .swiper-button-next {
        color: white;
      }

      .swiper-zoom-container {
        display: flex;
        justify-content: center;
        align-items: center;
        width: 100%;
        height: 100%;
      }

      .swiper-img-container {
        position: relative;
        width: 100%;
        height: 100%;

        > img {
          object-fit: contain;
        }

        > .swiper-video,
        > .swiper-video-reuse-host {
          width: 100%;
          height: 100%;
          object-fit: contain;
        }

        > .swiper-video-reuse-host {
          display: block;

          > video {
            width: 100%;
            height: 100%;
            object-fit: contain;
          }
        }
      }

      .swiper-top-left-actions {
        position: absolute;
        top: 10px;
        left: 10px;
        z-index: 2;
        display: flex;
        align-items: center;
        gap: 8px;
        max-width: calc(100% - 68px);
      }

      .swiper-external-source {
        min-width: 0;
        max-width: min(320px, 100%);
        /* Dark backing on a photo in both themes, so the text stays light. */
        color: var(--mat-sys-primary-fixed-dim);
        border-color: color-mix(
          in srgb,
          var(--mat-sys-primary-fixed-dim) 42%,
          transparent
        );
        background: color-mix(in srgb, var(--mat-sys-shadow) 70%, transparent);
        backdrop-filter: blur(12px) saturate(1.3);
        -webkit-backdrop-filter: blur(12px) saturate(1.3);

        span {
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
      }

      .swiper-report-button {
        --mat-icon-button-hover-state-layer-opacity: 0;
        --mat-icon-button-focus-state-layer-opacity: 0;
        --mat-icon-button-pressed-state-layer-opacity: 0;

        flex: 0 0 auto;
        color: white;
        background: color-mix(in srgb, var(--mat-sys-shadow) 58%, transparent);
        backdrop-filter: blur(12px) saturate(1.3);
        -webkit-backdrop-filter: blur(12px) saturate(1.3);
      }
    `,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
})
export class SwiperDialogComponent implements AfterViewInit, OnDestroy {
  swiper: Swiper | undefined;
  isBroswer: boolean = false;
  activeSlideIndex = signal<number>(0);
  videoMuted = signal(true);
  private readonly videoCurrentTimes = new Map<number, number>();
  private reusedVideoElement: HTMLVideoElement | undefined;

  canReportCurrentMedia = computed(() => {
    const media = this.getActiveMedia();
    if (!media) return false;
    // Hide report button for Street View media
    return media.userId !== "streetview";
  });

  dialog = inject(MatDialog);
  private readonly mediaPreferences = inject(ExternalMediaPreferencesService);

  constructor(
    public dialogRef: MatDialogRef<SwiperDialogComponent, SwiperDialogResult>,
    @Inject(MAT_DIALOG_DATA) public data: SwiperDialogData,
    @Inject(PLATFORM_ID) platformId: Object,
    public storageService: StorageService,
  ) {
    dialogRef.disableClose = true;
    dialogRef.backdropClick().subscribe(() => this.onNoClick());
    dialogRef.keydownEvents().subscribe((event) => {
      if (event.key === "Escape") {
        this.onNoClick();
      }
    });

    this.isBroswer = isPlatformBrowser(platformId);
    this.videoMuted.set(data.initialVideoMuted ?? true);
    if (
      data.index !== undefined &&
      data.initialVideoTime !== undefined &&
      Number.isFinite(data.initialVideoTime)
    ) {
      this.videoCurrentTimes.set(data.index, data.initialVideoTime);
    }
  }

  getSrc(mediaObj: AnyMedia): string {
    if (mediaObj instanceof StorageImage) {
      return mediaObj.getSrc(800);
    } else if (mediaObj instanceof ExternalImage) {
      if (mediaObj.userId === "streetview") {
        return mediaObj.src.replace(/size=\d+x\d+/i, "size=800x800");
      }
      return mediaObj.src;
    }
    return mediaObj.getPreviewImageSrc();
  }

  getVideoSrc(mediaObj: AnyMedia): string {
    if (mediaObj instanceof StorageVideo || mediaObj instanceof ExternalVideo) {
      return mediaObj.getVideoSrc();
    }
    return "";
  }

  getReferrerPolicyForMedia(mediaObj: AnyMedia): "no-referrer" | null {
    return mediaObj.userId === "streetview" ? null : "no-referrer";
  }

  getActiveMedia(): AnyMedia | undefined {
    const activeIndex = this.activeSlideIndex();
    const media = this.getDialogMedia();
    return media[activeIndex];
  }

  onSwiperVideoLoaded(event: Event, index: number): void {
    const video = event.currentTarget as HTMLVideoElement;
    const originalIndex = this.getOriginalMediaIndexFromDialogIndex(index);
    video.muted = this.videoMuted();
    const savedTime = this.videoCurrentTimes.get(originalIndex);
    if (savedTime !== undefined && Number.isFinite(savedTime)) {
      video.currentTime = Math.min(savedTime, video.duration || savedTime);
    }
  }

  onSwiperVideoTimeUpdate(event: Event, index: number): void {
    const video = event.currentTarget as HTMLVideoElement;
    if (Number.isFinite(video.currentTime)) {
      this.videoCurrentTimes.set(
        this.getOriginalMediaIndexFromDialogIndex(index),
        video.currentTime,
      );
    }
  }

  onSwiperVideoVolumeChange(event: Event): void {
    const video = event.currentTarget as HTMLVideoElement;
    this.videoMuted.set(video.muted);
  }

  getActiveExternalSourceUrl(): string | null {
    const active = this.getActiveMedia();
    if (
      !active ||
      !(active instanceof ExternalImage || active instanceof ExternalVideo)
    ) {
      return null;
    }
    if (active.userId === "streetview") {
      return null;
    }
    return (
      active.sourcePageUrl ||
      active.attribution?.source_url ||
      this.getRemoteUrl(active.src)
    );
  }

  /** Source page of an imported photo that PK Spot hosts. */
  getActiveCreditSourceUrl(): string | null {
    const active = this.getActiveMedia();
    return active ? (hostedMediaCredit(active)?.url ?? null) : null;
  }

  getActiveAttributionText(): string | null {
    const active = this.getActiveMedia();
    if (
      !active ||
      (!(active instanceof ExternalImage || active instanceof ExternalVideo) &&
        !hostedMediaCredit(active))
    ) {
      return null;
    }
    const parts = [
      active.attribution?.title,
      active.attribution?.author,
      active.attributionText,
      active.attribution?.license,
    ].filter((p) => !!p);
    if (parts.length === 0) {
      return null;
    }
    return parts.join(" · ");
  }

  ngAfterViewInit() {
    if (this.isBroswer) {
      const media = this.getDialogMedia();

      // Find the initial slide index corresponding to the passed original index
      let initialSlide = 0;
      if (this.data.index !== undefined && this.data.media) {
        const targetMedia = this.data.media[this.data.index];
        initialSlide = media.indexOf(targetMedia);
        if (initialSlide === -1) initialSlide = 0;
      }

      this.swiper = new Swiper(".swiper", {
        modules: [Navigation, Pagination, Zoom],

        direction: "horizontal",
        loop: false,
        observer: true,
        observeParents: true,
        autoplay: false,
        initialSlide: initialSlide, // Use mapped index

        pagination: {
          el: ".swiper-pagination",
          clickable: true,
          dynamicBullets: false,
        },

        navigation: {
          nextEl: ".swiper-button-next",
          prevEl: ".swiper-button-prev",
          enabled: true,
        },

        zoom: {
          maxRatio: 3,
          minRatio: 1,
          toggle: false,
        },
      });

      // Update active slide index when swiper slide changes
      this.swiper?.on("slideChange", () => {
        this.activeSlideIndex.set(this.swiper?.activeIndex ?? 0);
      });

      // Set initial index
      this.activeSlideIndex.set(initialSlide);
      this.attachReusedVideoElement();
    }
  }

  ngOnDestroy(): void {
    if (!this.reusedVideoElement) {
      return;
    }
    this.reusedVideoElement.removeEventListener(
      "timeupdate",
      this.onReusedVideoTimeUpdate,
    );
    this.reusedVideoElement.removeEventListener(
      "volumechange",
      this.onReusedVideoVolumeChange,
    );
  }

  onNoClick(): void {
    this.dialogRef.close(this.getVideoSyncResult());
  }

  onReportClick(): void {
    const activeIndex = this.activeSlideIndex();

    const media = this.getDialogMedia();
    const mediaItem = media[activeIndex];

    if (!mediaItem) {
      console.warn("Could not find media item to report");
      return;
    }

    // Find original index in the full media list
    const originalIndex = this.data.media?.indexOf(mediaItem) ?? -1;

    const mediaDialogRef = this.dialog.open(MediaReportDialogComponent, {
      data: {
        media: mediaItem,
        spotId: this.data.spotId,
        context: this.data.reportContext,
        targetId: this.data.reportTargetId,
        reason: "",
        comment: "",
      },
    });

    mediaDialogRef.afterClosed().subscribe((result) => {
      if (result === true) {
        // Report was submitted successfully
        // Close the swiper dialog and pass back the reported index (original)
        this.dialogRef.close({
          ...this.getVideoSyncResult(),
          reportedMediaIndex: originalIndex,
        });
      }
    });
  }

  private getVideoSyncResult(): SwiperDialogResult {
    this.captureReusedVideoState();
    const activeIndex = this.activeSlideIndex();
    const media = this.getDialogMedia();
    const mediaItem = media[activeIndex];
    const originalIndex = this.data.media?.indexOf(mediaItem) ?? activeIndex;

    return {
      mediaIndex: originalIndex,
      videoMuted: this.videoMuted(),
      videoCurrentTime: this.videoCurrentTimes.get(originalIndex),
    };
  }

  getOriginalMediaIndexFromDialogIndex(index: number): number {
    const mediaItem = this.getDialogMedia()[index];
    return this.data.media?.indexOf(mediaItem) ?? index;
  }

  isReusedVideoMedia(mediaObj: AnyMedia): boolean {
    return (
      !!this.data.reusedVideoElement &&
      this.data.index !== undefined &&
      this.data.media?.[this.data.index] === mediaObj
    );
  }

  private attachReusedVideoElement(): void {
    const reusedVideo = this.data.reusedVideoElement;
    if (!reusedVideo || this.data.index === undefined) {
      return;
    }

    const host = document.querySelector<HTMLElement>(
      `.swiper-video-reuse-host[data-media-index="${this.data.index}"]`,
    );
    if (!host) {
      return;
    }

    this.reusedVideoElement = reusedVideo;
    reusedVideo.classList.add("swiper-video");
    reusedVideo.setAttribute("controls", "");
    reusedVideo.style.position = "absolute";
    reusedVideo.style.inset = "0";
    reusedVideo.style.width = "100%";
    reusedVideo.style.height = "100%";
    reusedVideo.style.maxWidth = "100%";
    reusedVideo.style.maxHeight = "100%";
    reusedVideo.style.objectFit = "contain";
    reusedVideo.muted = this.videoMuted();
    reusedVideo.addEventListener("timeupdate", this.onReusedVideoTimeUpdate);
    reusedVideo.addEventListener(
      "volumechange",
      this.onReusedVideoVolumeChange,
    );
    host.appendChild(reusedVideo);
  }

  private readonly onReusedVideoTimeUpdate = (): void => {
    this.captureReusedVideoState();
  };

  private readonly onReusedVideoVolumeChange = (): void => {
    if (this.reusedVideoElement) {
      this.videoMuted.set(this.reusedVideoElement.muted);
    }
  };

  private captureReusedVideoState(): void {
    if (!this.reusedVideoElement || this.data.index === undefined) {
      return;
    }
    this.videoMuted.set(this.reusedVideoElement.muted);
    if (Number.isFinite(this.reusedVideoElement.currentTime)) {
      this.videoCurrentTimes.set(
        this.data.index,
        this.reusedVideoElement.currentTime,
      );
    }
  }

  isDialogMedia(mediaObj: AnyMedia): boolean {
    if (!(mediaObj instanceof ExternalVideo || mediaObj.type === "image")) {
      return false;
    }
    return !this.isBlockedExternalDialogMedia(mediaObj);
  }

  getDialogMedia(): AnyMedia[] {
    return this.dialogMedia();
  }

  readonly dialogMedia = computed(() => this.data.media?.filter((media) => this.isDialogMedia(media)) ?? []);
  /** Alt text for each shown item, matched back to its place in `data.media`. */
  readonly dialogAlts = computed(() => {
    const alts = this.data.imageAlts ?? [];
    const media = this.data.media ?? [];
    return this.dialogMedia().map(
      (item) => alts[media.indexOf(item)] ?? $localize`:@@img_carousel.photo_alt_fallback:Photo`,
    );
  });
  readonly youtubeVideoIds = computed(() => this.dialogMedia().map((media) => media instanceof ExternalVideo ? media.youtubeId : null));

  private isBlockedExternalDialogMedia(mediaObj: AnyMedia): boolean {
    if (mediaObj instanceof ExternalVideo && mediaObj.youtubeId) return false;
    if (
      !(
        (mediaObj instanceof ExternalImage ||
          mediaObj instanceof ExternalVideo) &&
        mediaObj.userId !== "streetview" &&
        !isFirstPartyStorageUrl(mediaObj.src)
      )
    ) {
      return false;
    }

    const domain = this.getRemoteDomain(mediaObj.src);
    if (!domain) {
      return false;
    }
    const preference = this.mediaPreferences.external();
    const temporaryExpiry = preference?.temporaryAllowedDomains?.[domain];
    return !(
      preference?.allowAll ||
      preference?.allowedDomains?.includes(domain) ||
      (typeof temporaryExpiry === "number" && temporaryExpiry > Date.now())
    );
  }

  private getRemoteDomain(url: string): string | null {
    const remoteUrl = this.getRemoteUrl(url);
    if (!remoteUrl) {
      return null;
    }
    return new URL(remoteUrl).hostname.replace(/^www\./, "");
  }

  private getRemoteUrl(url: string): string | null {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return null;
      }
      return parsed.toString();
    } catch {
      return null;
    }
  }
}
