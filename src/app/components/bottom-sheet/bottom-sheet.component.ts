import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  output,
  input,
  OnDestroy,
  Renderer2,
  effect,
  inject,
  signal,
  ViewChild,
} from "@angular/core";
import {
  ReleaseVelocityTracker,
  eventTime,
  restingOffsetAfterRelease,
  snapEasing,
} from "./sheet-release";

/** Where the sheet rests: peeking, covering half of its area, or fully open. */
export type BottomSheetStop = "closed" | "half" | "open";

/**
 * Share of the sheet's own height that the half stop leaves hidden. A sheet
 * starts below a search field, so showing a little more than half of it
 * covers half of the screen.
 */
export const HALF_STOP_HIDDEN_FRACTION = 0.45;

@Component({
  selector: "app-bottom-sheet",
  templateUrl: "./bottom-sheet.component.html",
  styleUrls: ["./bottom-sheet.component.scss"],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BottomSheetComponent implements AfterViewInit, OnDestroy {
  readonly isAtTopChange = output<boolean>();
  /**
   * How far the sheet has left its peek: 0 = closed, 1 = at the first stop
   * above it (the half stop, or fully open without one) and anywhere higher.
   * Content that only fits a raised sheet follows this.
   */
  readonly openProgressChange = output<number>();
  /**
   * How far the sheet covers what sits above its half stop: 0 up to the half
   * stop, 1 = fully open. Without a half stop this equals the open progress.
   */
  readonly coverProgressChange = output<number>();
  /** The stop the sheet rests at or is moving to. */
  readonly stopChange = output<BottomSheetStop>();
  /** Height the sheet shows at its half stop, or null when it has none. */
  readonly halfHeightChange = output<number | null>();

  /**
   * Whether the sheet also rests halfway, like a place sheet in a maps app:
   * map above, content below. The stop is skipped on screens so short that
   * it would sit at or below the peek.
   */
  readonly halfStop = input(false);
  /** The stop the sheet starts at. Read once, when the sheet first lays out. */
  readonly initialStop = input<BottomSheetStop>("closed");
  /**
   * An element around the sheet that receives `--sheet-lift` on every frame:
   * how far the sheet's top edge is above its peek, in px, up to the half
   * stop. Controls beside the sheet ride on it, so they move with the sheet
   * instead of jumping when it comes to rest; above the half stop the sheet
   * covers them. Stays 0px without a half stop.
   */
  readonly liftHost = input<HTMLElement | null>(null);
  /**
   * The elements that read `--sheet-lift`, inside the lift host. While a
   * finger or a snap moves the sheet, the lift is written to these instead of
   * the host: a custom property on the host restyles everything below it (the
   * whole map) on every frame. The host receives the value when the sheet
   * comes to rest. Asked for once per gesture or snap.
   *
   * A snap lays them out at its end and shifts them back. A target whose size
   * depends on the lift as well needs `data-sheet-lift-size`: it gets the lift
   * of every frame instead.
   */
  readonly liftTargets = input<(() => readonly HTMLElement[]) | null>(null);

  /**
   * Moves the sheet one stop up; from fully open, one stop down.
   */
  public toggle() {
    const sheetEl = this.bottomSheet?.nativeElement;
    if (!sheetEl) return;
    this.measureSheet(sheetEl);
    const half = this.getHalfOffset(sheetEl);
    if (half === null) {
      if (this.isOpen()) {
        this.minimize();
      } else {
        this.maximize();
      }
      return;
    }
    this.snapTo(this.restingStop === "closed" || this.restingStop === "open" ? "half" : "open");
  }

  /** Moves the sheet to a stop. A missing half stop falls back to closed. */
  public snapTo(stop: BottomSheetStop) {
    const sheetEl = this.bottomSheet?.nativeElement;
    if (!sheetEl) return;
    this.catchUpWithSnap();
    this.measureSheet(sheetEl);
    this.animateToPosition(sheetEl, this.currentOffset, this.offsetForStop(stop, sheetEl));
  }

  /**
   * Maximizes the sheet to the top.
   */
  public maximize() {
    if (!this.bottomSheet?.nativeElement) return;
    this.catchUpWithSnap();
    this.measureSheet(this.bottomSheet.nativeElement);
    this.animateToPosition(this.bottomSheet.nativeElement, this.currentOffset, 0);
  }

  /**
   * Minimizes the sheet to the peek height.
   */
  public minimize() {
    if (!this.bottomSheet?.nativeElement) return;
    this.catchUpWithSnap();
    this.measureSheet(this.bottomSheet.nativeElement);
    const alwaysVisible = this.getAlwaysVisible(this.bottomSheet.nativeElement);
    this.animateToPosition(this.bottomSheet.nativeElement, this.currentOffset, alwaysVisible);
  }

  public isOpen(): boolean {
    // Considered open if more than halfway up
    const sheetEl = this.bottomSheet?.nativeElement;
    if (!sheetEl) return false;
    const alwaysVisible = this.getAlwaysVisible(sheetEl);
    return this.drawnOffset() < alwaysVisible / 2;
  }

  /**
   * Height of the visible portion when the sheet is closed.
   * This controls how much of the sheet "peeks" above the bottom.
   * Default: 90px
   */
  closedHeight = input<number>(90);

  private hostEl = inject(ElementRef);

  constructor() {
    // Keep the CSS custom property in sync with the input value
    effect(() => {
      this.hostEl.nativeElement.style.setProperty(
        "--bottom-sheet-closed-height",
        `${this.closedHeight()}px`,
      );
    });
    // The half stop appears and disappears with its input and the peek height.
    effect(() => {
      this.halfStop();
      this.closedHeight();
      const sheetEl = this.bottomSheet?.nativeElement;
      if (!sheetEl || this.lastHalfHeight === undefined) return;
      this.emitHalfHeight(sheetEl);
      // The controls' own animation still goes by the old stops.
      this.catchUpWithSnap();
      this.endCompositedSnap();
      // Progress and lift are measured against the stops: report them anew.
      this.emitSheetState(this.currentOffset, this.getAlwaysVisible(sheetEl));
    });
  }

  // One frame: a snap starts moving in its first frame, without a pause.
  private readonly firstFrameMs = 16;
  // A press that moved the sheet: the click that follows it is not a tap.
  private draggedSincePress = false;
  // Where a snap was heading when a finger caught the moving sheet.
  private pausedSnapTarget: number | null = null;
  // The ease-out opening looks finished well before it ends. A touch within
  // this distance of the top completes it, so the content scrolls at once.
  private readonly openSnapDistance = 48;
  private readonly minDragDistance = 10;
  // How far a swipe that began sideways on a row must go up or down, and
  // further than sideways, before it moves the sheet after all.
  private readonly sidewaysEscapeDistance = 24;
  // WebKit can report fractional offsets or negative rubber-band overscroll.
  private readonly scrollEdgeTolerance = 1;

  isContentAtTop = signal<boolean>(false);

  @ViewChild("bottomSheet", { static: true }) bottomSheet?:
    | ElementRef<HTMLElement>
    | undefined;
  @ViewChild("handleRegion", { static: true }) handleRegion?:
    | ElementRef<HTMLElement>
    | undefined;
  @ViewChild("contentEl", { static: true }) contentRef?:
    | ElementRef<HTMLElement>
    | undefined;

  private renderer = inject(Renderer2);
  private contentElement?: HTMLElement;
  private destroyListeners: (() => void)[] = [];
  private activePointerId: number | null = null;
  private activeTouchId: number | null = null;
  private lastEmittedProgressBand = -1;
  private lastEmittedCoverBand = -1;
  private lastLift = -1;
  private lastLiftHost: HTMLElement | null = null;
  private lastIsAtTop: boolean | null = null;
  // Track current offset internally to avoid reading offsetTop (layout thrashing)
  private currentOffset = 0;
  private readonly dragExcludeSelector =
    "input, select, textarea, [contenteditable='true'], [data-drag-exclude], [data-sheet-drag='false']";
  private readonly horizontalScrollSelector = "[data-horizontal-scroll]";
  private resizeObserver: ResizeObserver | null = null;
  private lastRecordedHeight = 0;
  private mutationObserver: MutationObserver | null = null;
  private layoutRecalculationFrameId: number | null = null;
  private animationFrameId: number | null = null;
  private animationTarget: number | null = null;

  // ─── Shared drag helpers ───────────────────────────────────────────

  // The sheet's height, read after layout changes and when a gesture or a
  // snap starts. Frames in between use this copy: reading clientHeight right
  // after writing the transform and the CSS variables forces a synchronous
  // restyle and layout on every frame.
  private sheetHeight: number | null = null;

  private measureSheet(sheetEl: HTMLElement): number {
    this.sheetHeight = sheetEl.clientHeight;
    return this.sheetHeight;
  }

  private heightOf(sheetEl: HTMLElement): number {
    return this.sheetHeight ?? this.measureSheet(sheetEl);
  }

  private getAlwaysVisible(sheetEl: HTMLElement): number {
    return Math.max(this.heightOf(sheetEl) - this.closedHeight(), 0);
  }

  /** Offset of the half stop, or null when the sheet has none. */
  private getHalfOffset(sheetEl: HTMLElement): number | null {
    if (!this.halfStop()) return null;
    const half = this.heightOf(sheetEl) * HALF_STOP_HIDDEN_FRACTION;
    return half < this.getAlwaysVisible(sheetEl) ? half : null;
  }

  private offsetForStop(stop: BottomSheetStop, sheetEl: HTMLElement): number {
    if (stop === "open") return 0;
    const closed = this.getAlwaysVisible(sheetEl);
    return stop === "half" ? (this.getHalfOffset(sheetEl) ?? closed) : closed;
  }

  private stopForOffset(offset: number, sheetEl: HTMLElement): BottomSheetStop {
    if (offset <= 0) return "open";
    return offset === this.getHalfOffset(sheetEl) ? "half" : "closed";
  }

  private restingStop: BottomSheetStop = "closed";
  private lastHalfHeight: number | null | undefined;

  private emitHalfHeight(sheetEl: HTMLElement): void {
    const half = this.getHalfOffset(sheetEl);
    const height = half === null ? null : this.heightOf(sheetEl) - half;
    if (height === this.lastHalfHeight) return;
    this.lastHalfHeight = height;
    this.halfHeightChange.emit(height);
  }

  private setRestingStop(stop: BottomSheetStop): void {
    if (this.restingStop === stop) return;
    this.restingStop = stop;
    this.stopChange.emit(stop);
  }

  private isGestureOrAnimationActive(): boolean {
    return (
      this.animationTarget !== null ||
      this.activePointerId !== null ||
      this.activeTouchId !== null
    );
  }

  /**
   * Recalculates the sheet's position after a layout change (e.g., auth state change affecting navbar).
   * This ensures the sheet stays properly positioned when the available space changes.
   */
  private recalculateSheetPosition(sheetEl: HTMLElement): void {
    const newHeight = this.measureSheet(sheetEl);
    const newAlwaysVisible = Math.max(newHeight - this.closedHeight(), 0);
    this.emitHalfHeight(sheetEl);

    // If size hasn't changed, no need to recalculate
    if (newAlwaysVisible === this.lastRecordedHeight) {
      return;
    }

    const oldAlwaysVisible = this.lastRecordedHeight;
    this.lastRecordedHeight = newAlwaysVisible;
    // The browser's animations go by the old size, also when the snap keeps
    // its target: the top stays at 0 while the half stop moves or disappears.
    this.catchUpWithSnap();
    this.endCompositedSnap();

    // A snap under way was aimed at the stop's place in the old size: aim it
    // at the same stop again. A finger on the sheet keeps the sheet.
    if (
      this.animationTarget !== null &&
      this.activePointerId === null &&
      this.activeTouchId === null
    ) {
      const target = this.offsetForStop(this.restingStop, sheetEl);
      if (target !== this.animationTarget) {
        this.animateToPosition(sheetEl, Math.min(this.currentOffset, newAlwaysVisible), target);
        return;
      }
    }

    // A sheet resting halfway keeps covering half of its new height.
    if (this.restingStop === "half" && !this.isGestureOrAnimationActive()) {
      const half = this.getHalfOffset(sheetEl);
      if (half === null) this.setRestingStop("closed");
      const offset = half ?? newAlwaysVisible;
      this.currentOffset = offset;
      sheetEl.style.transform = `translateY(${offset}px)`;
      this.emitSheetState(offset, newAlwaysVisible);
      return;
    }

    // Calculate the offset change (difference in available space)
    const offsetDelta = newAlwaysVisible - oldAlwaysVisible;

    // If sheet is closed, update the offset by the delta
    // If sheet is open (currentOffset = 0), keep it open
    if (this.currentOffset > 0) {
      // Sheet is closed or partially open - shift by the delta
      const newOffset = Math.max(
        0,
        Math.min(this.currentOffset + offsetDelta, newAlwaysVisible),
      );
      this.currentOffset = newOffset;
      sheetEl.style.transform = `translateY(${newOffset}px)`;
      this.emitSheetState(newOffset, newAlwaysVisible);
    } else {
      // Sheet is fully open - keep it open
      sheetEl.style.transform = `translateY(0px)`;
      this.emitSheetState(0, newAlwaysVisible);
    }
  }

  private checkScrollableUp(
    target: HTMLElement | null,
    sheetEl: HTMLElement,
  ): boolean {
    // Use tracked offset instead of reading offsetTop
    if (this.currentOffset !== 0) return false;
    let el = target;
    while (el) {
      if (el === sheetEl) break;
      if (
        el.clientHeight !== 0 &&
        el.scrollHeight > el.clientHeight + 2 &&
        el.scrollTop > this.scrollEdgeTolerance
      ) {
        return true;
      }
      el = el.parentElement;
    }
    return false;
  }

  /**
   * Checks if any scrollable ancestor can scroll down (content below viewport)
   */
  private checkScrollableDown(
    target: HTMLElement | null,
    sheetEl: HTMLElement,
  ): boolean {
    if (this.currentOffset !== 0) return false;
    let el = target;
    while (el) {
      if (el === sheetEl) break;
      if (
        el.clientHeight !== 0 &&
        el.scrollHeight > el.clientHeight + 2 &&
        el.scrollTop < el.scrollHeight - el.clientHeight - 2
      ) {
        return true;
      }
      el = el.parentElement;
    }
    return false;
  }

  /**
   * Determines the target position based on velocity or distance.
   * @param velocity - Release velocity in pixels per millisecond (positive = down, negative = up)
   * @param currentOffset - Current top offset of the sheet
   * @param alwaysVisible - The height that remains visible when sheet is "closed"
   */
  private calculateTargetOffset(
    velocity: number,
    currentOffset: number,
    alwaysVisible: number,
    halfOffset: number | null,
    startOffset: number,
  ): { targetOffset: number; overflowY: "scroll" | "hidden" } {
    // Stops from fully open (0) down to the peek.
    const stops =
      halfOffset === null ? [0, alwaysVisible] : [0, halfOffset, alwaysVisible];
    const targetOffset = restingOffsetAfterRelease(velocity, currentOffset, stops, startOffset);
    return { targetOffset, overflowY: targetOffset === 0 ? "scroll" : "hidden" };
  }

  private animateToPosition(
    sheetEl: HTMLElement,
    fromOffset: number,
    targetOffset: number,
    releaseVelocity = 0,
  ): void {
    this.cancelAnimation();
    // A new snap replaces one a finger is holding; see `pauseSnap`.
    this.pausedSnapTarget = null;
    if (this.contentElement) {
      this.contentElement.style.overflowY =
        targetOffset === 0 ? "scroll" : "hidden";
    }

    const distance = targetOffset - fromOffset;
    const { durationMs, power } = snapEasing(releaseVelocity, distance);
    // A sheet that leaves the top shows its content from the start again:
    // below the top it cannot be scrolled back.
    const scroller = targetOffset === 0 ? null : this.contentElement;
    const scrollStart = scroller?.scrollTop ?? 0;
    if (scrollStart > 0) this.cancelScrollInertia();
    let start: number | null = null;
    this.animationTarget = targetOffset;
    this.setRestingStop(this.stopForOffset(targetOffset, sheetEl));

    const easedAt = (elapsed: number) =>
      1 - Math.pow(1 - Math.min(Math.max(elapsed / durationMs, 0), 1), power);

    const step = (timestamp: number) => {
      if (start === null) {
        start = timestamp - this.firstFrameMs;
        this.startCompositedSnap(sheetEl, start, durationMs, {
          offsetAfter: (elapsed) => fromOffset + distance * easedAt(elapsed),
          scrollAfter: (elapsed) => (scrollStart > 0 ? scrollStart * (1 - easedAt(elapsed)) : null),
        });
      }
      const timeProgress = Math.min(timestamp - start, durationMs);
      const eased = easedAt(timeProgress);
      const current = fromOffset + distance * eased;

      this.currentOffset = current;
      sheetEl.style.transform = `translateY(${current}px)`;
      if (scroller && scrollStart > 0) scroller.scrollTop = scrollStart * (1 - eased);
      // Read anew each time: the sheet can get a new height during the snap.
      this.emitSheetState(current, this.getAlwaysVisible(sheetEl));

      if (timeProgress < durationMs) {
        this.animationFrameId = window.requestAnimationFrame(step);
      } else {
        this.animationFrameId = null;
        this.animationTarget = null;
        this.currentOffset = targetOffset;
        sheetEl.style.transform = `translateY(${targetOffset}px)`;
        this.endCompositedSnap();
        this.syncContentOverflow();
        this.emitSheetState(targetOffset, this.getAlwaysVisible(sheetEl));
      }
    };
    this.animationFrameId = window.requestAnimationFrame(step);
  }

  /** The browser's own animations of the snap under way, and where it is. */
  private compositedSnap: {
    animations: Animation[];
    /** Lift targets with an animation of their own: the loop leaves them alone. */
    shiftedTargets: ReadonlySet<HTMLElement>;
    offsetAt: (now: number) => number;
    /** Where the content is scrolled to, or null when the snap leaves it. */
    scrollAt: (now: number) => number | null;
  } | null = null;

  /**
   * Lets the browser's compositor draw the snap. The frame loop above still
   * decides everything and writes the same positions, but it stalls while the
   * page is busy, and a selected Spot renders its details exactly while the
   * sheet rises. The compositor keeps the sheet moving meanwhile.
   */
  private startCompositedSnap(
    sheetEl: HTMLElement,
    start: number,
    durationMs: number,
    path: {
      offsetAfter: (elapsed: number) => number;
      scrollAfter: (elapsed: number) => number | null;
    },
  ): void {
    if (typeof sheetEl.animate !== "function") return;
    const steps = Math.ceil(durationMs / 12);
    const offsets = Array.from({ length: steps + 1 }, (_, index) =>
      path.offsetAfter((durationMs * index) / steps),
    );
    const animate = (element: Element, shifts: number[], property: "transform" | "translate") => {
      const animation = element.animate(
        shifts.map((shift) =>
          property === "transform"
            ? { transform: `translateY(${shift}px)` }
            : { translate: `0 ${shift}px` },
        ),
        // Held at its end until the loop has caught up and removes it.
        { duration: durationMs, fill: "forwards" },
      );
      animation.startTime = start;
      return animation;
    };
    const animations = [animate(sheetEl, offsets, "transform")];

    // What rides on the sheet has to keep up with it, or a busy page would let
    // the sheet slide over the controls. They are laid out at the end of the
    // snap once and shifted back to where the sheet is: the compositor can
    // draw a shift, but not `bottom: calc(... + var(--sheet-lift))`. A control
    // with its own `animate.leave` needs a wrapper around it: Angular waits for
    // the longest animation of the element, which would be this one.
    const alwaysVisible = this.getAlwaysVisible(sheetEl);
    const lifts = offsets.map((offset) => this.liftAt(offset, alwaysVisible));
    const finalLift = lifts[lifts.length - 1];
    const targets = lifts.some((lift) => lift !== finalLift)
      ? (this.movingLiftTargets() ?? []).filter((target) => !target.hasAttribute("data-sheet-lift-size"))
      : [];
    // A target without a box of its own passes the lift to its children. All
    // styles are read before the first write, which would invalidate them.
    const boxes = targets.flatMap((target) =>
      getComputedStyle(target).display === "contents" ? Array.from(target.children) : [target],
    );
    for (const target of targets) target.style.setProperty("--sheet-lift", `${finalLift}px`);
    for (const box of boxes) {
      animations.push(animate(box, lifts.map((lift) => finalLift - lift), "translate"));
    }

    this.compositedSnap = {
      animations,
      shiftedTargets: new Set(targets),
      offsetAt: (now) => path.offsetAfter(now - start),
      scrollAt: (now) => path.scrollAfter(now - start),
    };
  }

  private endCompositedSnap(): void {
    if (!this.compositedSnap) return;
    const { animations, shiftedTargets } = this.compositedSnap;
    this.compositedSnap = null;
    for (const animation of animations) animation.cancel();
    const sheetEl = this.bottomSheet?.nativeElement;
    // Without their animation the lift targets would sit at the snap's end.
    if (shiftedTargets.size > 0 && sheetEl) {
      this.lastTargetLift = null;
      this.writeLift(this.liftAt(this.currentOffset, this.getAlwaysVisible(sheetEl)));
    }
  }

  /**
   * Takes over the position the compositor shows, which is ahead of the last
   * frame of the loop when the page was busy. Before anything stops or
   * redirects a snap, so the sheet does not jump back.
   */
  private catchUpWithSnap(): void {
    const sheetEl = this.bottomSheet?.nativeElement;
    if (!sheetEl || !this.compositedSnap) return;
    const now = performance.now();
    this.currentOffset = this.compositedSnap.offsetAt(now);
    sheetEl.style.transform = `translateY(${this.currentOffset}px)`;
    const scrollTop = this.compositedSnap.scrollAt(now);
    if (scrollTop !== null && this.contentElement) this.contentElement.scrollTop = scrollTop;
    this.emitSheetState(this.currentOffset, this.getAlwaysVisible(sheetEl));
  }

  /** Where the sheet is on the screen, also between two frames of the loop. */
  private drawnOffset(): number {
    return this.compositedSnap?.offsetAt(performance.now()) ?? this.currentOffset;
  }

  /**
   * Holds a moving sheet still under the finger that touches it. Such a
   * press is a catch: its click does not also count as a tap on the sheet.
   */
  private pauseSnap(): void {
    if (this.animationTarget === null) return;
    // The end of an ease-out looks finished: a press there is an ordinary
    // press on a resting sheet, and the last few px complete on their own.
    if (Math.abs(this.animationTarget - this.currentOffset) <= this.openSnapDistance) return;
    this.pausedSnapTarget = this.animationTarget;
    this.cancelAnimation();
    this.draggedSincePress = true;
  }

  /** Lets a held sheet finish its snap when the press was not a drag. */
  private resumePausedSnap(sheetEl: HTMLElement): void {
    const target = this.pausedSnapTarget;
    this.pausedSnapTarget = null;
    if (target === null || target === this.currentOffset) return;
    this.animateToPosition(sheetEl, this.currentOffset, target);
  }

  private cancelAnimation(): void {
    if (this.animationFrameId !== null) {
      window.cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }
    this.endCompositedSnap();
    this.animationTarget = null;
  }

  /** Completes an opening that has nearly reached the top. */
  private finishNearlyOpen(sheetEl: HTMLElement): void {
    if (this.animationTarget !== 0 || this.currentOffset > this.openSnapDistance) return;
    this.cancelAnimation();
    this.currentOffset = 0;
    sheetEl.style.transform = "translateY(0px)";
    this.syncContentOverflow();
    this.emitSheetState(0, this.getAlwaysVisible(sheetEl));
  }

  private syncContentOverflow(): void {
    if (!this.contentElement) return;
    this.contentElement.style.overflowY =
      this.currentOffset === 0 ? "scroll" : "hidden";
  }

  // ─── Lifecycle ─────────────────────────────────────────────────────

  ngAfterViewInit(): void {
    const sheetEl = this.bottomSheet?.nativeElement;
    if (!sheetEl) {
      return;
    }

    this.addListener(sheetEl, "dragstart", (event: Event) => {
      (event as DragEvent).preventDefault();
    });

    if (this.handleRegion) {
      this.renderer.setStyle(
        this.handleRegion.nativeElement,
        "touch-action",
        "none",
      );
    }

    this.contentElement =
      (this.contentRef?.nativeElement as HTMLElement | undefined) ??
      (sheetEl.lastElementChild as HTMLElement | undefined);

    if (this.contentElement) {
      // Start with scroll disabled since sheet is closed
      this.contentElement.style.overflowY = "hidden";
      this.addListener(this.contentElement, "scroll", () => {
        if (!this.contentElement) return;
        this.isContentAtTop.set(
          this.contentElement.scrollTop <= this.scrollEdgeTolerance,
        );
      });
      this.isContentAtTop.set(
        this.contentElement.scrollTop <= this.scrollEdgeTolerance,
      );
    }

    // Defer height calculation to next microtask to ensure layout is fully computed
    // This prevents the sheet from starting 10px too high due to incomplete measurements at init
    Promise.resolve().then(() => {
      const height = this.measureSheet(sheetEl);
      const alwaysVisibleHeight = Math.max(height - this.closedHeight(), 0);
      this.lastRecordedHeight = alwaysVisibleHeight;
      // Start at the peek, or halfway when the parent asks for it.
      const startOffset =
        this.initialStop() === "closed"
          ? alwaysVisibleHeight
          : this.offsetForStop(this.initialStop(), sheetEl);
      this.setRestingStop(this.stopForOffset(startOffset, sheetEl));
      this.emitHalfHeight(sheetEl);
      this.currentOffset = startOffset;
      sheetEl.style.transform = `translateY(${startOffset}px)`;
      // Reveal the sheet now that it's properly positioned (prevents flicker on Safari)
      sheetEl.style.opacity = "1";
      this.syncContentOverflow();
      this.emitSheetState(startOffset, alwaysVisibleHeight);
    });

    // Set up ResizeObserver to handle layout changes (e.g., when nav bar appears/disappears)
    // This handles cases where the page layout changes after initial render (e.g., auth state changes)
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => {
        this.recalculateSheetPosition(sheetEl);
      });
      this.resizeObserver.observe(sheetEl, { box: "border-box" });
    }

    if (typeof window === "undefined") {
      return;
    }

    // Also listen to window resize in case ResizeObserver doesn't catch it
    // (e.g., when parent layout changes due to CSS or nav bar appearance)
    const handleWindowResize = () => {
      this.recalculateSheetPosition(sheetEl);
    };
    this.addListener(window as any, "resize", handleWindowResize);

    // Watch only the direct layout host. The map page contains a very active
    // Google Maps subtree; observing descendants here would turn internal map
    // style/class churn into repeated sheet layout reads.
    if (typeof MutationObserver !== "undefined" && sheetEl.parentElement) {
      this.mutationObserver = new MutationObserver((records) => {
        // The sheet writes --sheet-open-progress on this host on every frame
        // of a drag; only other changes can move the layout.
        if (records.every((record) => BottomSheetComponent.isOwnProgressWrite(record))) return;
        this.scheduleSheetPositionRecalculation(sheetEl);
      });
      this.mutationObserver.observe(sheetEl.parentElement, {
        childList: true,
        attributes: true,
        attributeFilter: ["class", "style"],
        attributeOldValue: true,
      });
    }

    const startDrag = (event: PointerEvent) => {
      if (typeof window === "undefined") return;
      if (!this.contentElement) return;
      if (this.activePointerId !== null) return;

      this.activePointerId = event.pointerId;

      let lastY = event.pageY;
      this.catchUpWithSnap();
      this.measureSheet(sheetEl);
      const alwaysVisible = this.getAlwaysVisible(sheetEl);
      let hasPointerCapture = false;
      const isScrollableUp = this.checkScrollableUp(
        event.target as HTMLElement,
        sheetEl,
      );

      let shiftY = event.clientY - this.currentOffset;
      const initialY = event.clientY;
      const initialX = event.clientX;
      const isHorizontalScrollTarget =
        event.target instanceof Element &&
        event.target.closest(this.horizontalScrollSelector) !== null;
      const releaseVelocity = new ReleaseVelocityTracker();
      releaseVelocity.reset(eventTime(event), event.pageY);
      let hasDragged = false;
      let dragStartOffset = this.currentOffset;
      // The sheet stays put while a mouse drags over open, scrolled content.
      let sheetMoved = false;
      this.draggedSincePress = false;
      this.pauseSnap();

      // Prevent content scrolling during drag if sheet is not fully open.
      this.syncContentOverflow();

      const moveAt = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== this.activePointerId) return;

        const pageY = moveEvent.pageY;
        releaseVelocity.add(eventTime(moveEvent), pageY);

        if (!hasDragged) {
          const deltaX = Math.abs(moveEvent.clientX - initialX);
          const deltaY = Math.abs(moveEvent.clientY - initialY);
          if (isHorizontalScrollTarget && deltaX > this.minDragDistance && deltaX > deltaY) {
            removePointerMove();
            removePointerUp();
            removePointerCancel();
            this.activePointerId = null;
            this.resumePausedSnap(sheetEl);
            return;
          }
          if (Math.abs(pageY - initialY) <= this.minDragDistance) return;

          this.catchUpWithSnap();
          this.cancelAnimation();
          this.pausedSnapTarget = null;
          shiftY = initialY - this.currentOffset;
          dragStartOffset = this.currentOffset;
          hasDragged = true;
          this.draggedSincePress = true;
          if (!hasPointerCapture) {
            try {
              sheetEl.setPointerCapture(this.activePointerId!);
              hasPointerCapture = true;
            } catch {
              /* ignore */
            }
          }
        }

        moveEvent.preventDefault();

        if (pageY - shiftY >= 0 && isScrollableUp) {
          this.contentElement!.style.overflowY = "scroll";
          return;
        }

        lastY = pageY;
        sheetMoved = true;

        let newTop = Math.max(0, Math.min(pageY - shiftY, alwaysVisible));
        this.currentOffset = newTop;
        this.contentElement!.style.overflowY =
          newTop === 0 ? "scroll" : "hidden";
        sheetEl.style.transform = `translateY(${newTop}px)`;
        this.emitSheetState(newTop, alwaysVisible);
      };

      const stopDrag = (stopEvent: PointerEvent) => {
        if (stopEvent.pointerId !== this.activePointerId) return;

        removePointerMove();
        removePointerUp();
        removePointerCancel();

        if (hasPointerCapture) {
          try {
            sheetEl.releasePointerCapture(this.activePointerId);
          } catch {
            /* ignore */
          }
        }

        if (!hasDragged || !sheetMoved) {
          this.syncContentOverflow();
          this.activePointerId = null;
          this.resumePausedSnap(sheetEl);
          return;
        }

        // Velocity in px/ms (positive = down, negative = up). A cancelled
        // gesture has no momentum.
        const velocity =
          stopEvent.type === "pointerup" ? releaseVelocity.velocityAt(eventTime(stopEvent)) : 0;

        const offset = this.currentOffset;
        const { targetOffset, overflowY } = this.calculateTargetOffset(
          velocity,
          offset,
          alwaysVisible,
          this.getHalfOffset(sheetEl),
          dragStartOffset,
        );
        this.contentElement!.style.overflowY = overflowY;
        this.animateToPosition(sheetEl, offset, targetOffset, velocity);
        this.activePointerId = null;
      };

      const removePointerMove = this.renderer.listen(
        "document",
        "pointermove",
        moveAt,
      );
      const removePointerUp = this.renderer.listen(
        "document",
        "pointerup",
        stopDrag,
      );
      const removePointerCancel = this.renderer.listen(
        "document",
        "pointercancel",
        stopDrag,
      );
    };

    const handlePointerDown = (event: PointerEvent) => {
      // Skip touch - handled separately with native touch events for smooth dragging
      if (event.pointerType === "touch") {
        return;
      }
      if (!this.shouldStartDrag(event, sheetEl)) {
        return;
      }
      startDrag(event);
    };

    this.addListener(sheetEl, "pointerdown", (event) => {
      handlePointerDown(event as PointerEvent);
    });

    if (this.handleRegion) {
      this.addListener(
        this.handleRegion.nativeElement,
        "pointerdown",
        (event) => {
          event.stopPropagation();
          handlePointerDown(event as PointerEvent);
        },
      );
    }

    // Touch events - use native events with {passive: false} to enable preventDefault
    this.setupTouchHandling(sheetEl);

    // Click on handle to toggle
    if (this.handleRegion) {
      this.addListener(this.handleRegion.nativeElement, "click", (event) => {
        // Only toggle if we didn't just drag. The click of a mouse drag
        // arrives after the drag has ended.
        if (this.draggedSincePress) {
          this.draggedSincePress = false;
          return;
        }
        if (this.activePointerId === null && this.activeTouchId === null) {
          this.toggle();
        }
      });
    }

    // Click on content to expand if it's minimized (optional, maybe user only wants handle?)
    // User requested: "make my actual custom bottom sheet i use slide up when a user presses on the handle or it when it's closed"
    // So if it's closed (peeking), clicking the content should open it.
    // BUT: clicking on buttons/interactive elements should work without expanding
    if (this.contentElement) {
      this.addListener(this.contentElement, "click", (event) => {
        // If closed and not dragging, check if we should open it. A sheet
        // resting halfway already shows its content, so a tap there only
        // reaches what was tapped.
        if (this.draggedSincePress) {
          this.draggedSincePress = false;
          return;
        }
        if (
          !this.isOpen() &&
          this.restingStop !== "half" &&
          this.activePointerId === null &&
          this.activeTouchId === null
        ) {
          // Check if the click was on a button, link, or element with data-no-expand attribute
          // In those cases, don't expand - let the click action through
          const target = event.target as HTMLElement | null;
          if (target) {
            const interactiveElement = target.closest(
              "button, a, [data-no-expand], mat-icon-button, [mat-button], [mat-flat-button], [mat-stroked-button], [mat-icon-button]",
            );
            if (interactiveElement) {
              // Let the button/link click through without expanding
              return;
            }
          }
          this.snapTo(this.getHalfOffset(sheetEl) === null ? "open" : "half");
        }
      });
    }
  }

  private setupTouchHandling(sheetEl: HTMLElement): void {
    let lastY = 0;
    let shiftY = 0;
    let initialX = 0;
    let initialY = 0;
    const releaseVelocity = new ReleaseVelocityTracker();
    let hasDragged = false;
    let isHorizontalScrollTarget = false;
    // The gesture is scrolling a horizontal row, such as photos or chips.
    let scrollsSideways = false;
    let wasScrolling = false;
    let dragStartY = 0;
    let dragStartOffset = 0;
    let alwaysVisible = 0;
    let removeTouchMove: (() => void) | null = null;
    let removeTouchEnd: (() => void) | null = null;
    let removeTouchCancel: (() => void) | null = null;
    let removeTargetListeners: (() => void) | null = null;
    const stopListening = () => {
      removeTouchMove?.();
      removeTouchEnd?.();
      removeTouchCancel?.();
      removeTargetListeners?.();
      removeTouchMove = removeTouchEnd = removeTouchCancel = removeTargetListeners = null;
    };
    // Track original touch target to dispatch touchcancel when drag starts
    let originalTarget: HTMLElement | null = null;
    let originalTouch: Touch | null = null;
    // The gesture began on the content of the fully open sheet. iOS hands
    // such a gesture to the content's own scroller from the first move, so
    // every move is non-cancelable. That scroller is clipped at the top
    // (overscroll-behavior: none) and the content-can-scroll checks below
    // leave real scrolling native, so a pull-down there moves nothing else
    // and the sheet may follow the finger, as it did in 1.1.5.
    let startedInOpenContent = false;
    // The swipe began sideways on a row and then turned up or down. The row
    // keeps the browser's sideways pan, so the moves cannot be cancelled, but
    // that pan moves nothing vertically and the sheet may follow the finger.
    let tookOverFromRow = false;
    // Whether vertical movement can only be meant for the sheet; see
    // sheetOwnsVerticalMoves. Null until a move that cannot be cancelled asks.
    let ownsVerticalMoves: boolean | null = null;
    let startedBelowTop = false;
    /**
     * Whether the sheet may follow a move that it cannot cancel. A browser
     * sends such moves when it already pans something, but also simply when
     * the page was too busy to answer the first one in time. Ignoring them
     * made whole swipes disappear while a Spot was rendering.
     */
    const mayFollowUncancelable = () => {
      if (startedInOpenContent || tookOverFromRow) return true;
      ownsVerticalMoves ??=
        startedBelowTop && !!originalTarget && this.sheetOwnsVerticalMoves(originalTarget);
      return ownsVerticalMoves;
    };
    // Cancelling a move also cancels native scrolling for the rest of the
    // gesture. At the top of open content the first move is reserved for the
    // sheet before its direction is clear, and a finger that rests for a
    // moment often starts with a small downward jitter. If the gesture then
    // turns into a scroll, the content is scrolled here instead of freezing.
    let nativeScrollCancelled = false;
    let manualScrollVelocity = 0;
    let lastMoveTime = 0;

    const handleTouchStart = (event: TouchEvent) => {
      // The finger that just landed; another one may be panning the map.
      const touch = event.changedTouches[0];
      if (!touch) return;
      if (this.activeTouchId !== null) {
        // A second finger does not take over the gesture. But when the first
        // finger is gone and its end was never delivered, that gesture is
        // over: without this, the sheet would ignore every later touch.
        // (Chromium reuses identifiers, so a new touch can carry the old one.)
        const stillDown =
          touch.identifier !== this.activeTouchId &&
          this.findTouch(event.touches, this.activeTouchId) !== null;
        if (stillDown) return;
        stopListening();
        this.activeTouchId = null;
      }
      if (!this.contentElement) return;
      this.cancelScrollInertia();

      const target = event.target as HTMLElement | null;
      if (target && this.isDragExcludedTarget(target)) return;
      if (target && !sheetEl.contains(target)) return;

      this.catchUpWithSnap();
      this.finishNearlyOpen(sheetEl);
      this.draggedSincePress = false;
      this.pauseSnap();
      this.activeTouchId = touch.identifier;
      originalTarget = target;
      originalTouch = touch;
      startedInOpenContent =
        this.currentOffset === 0 && !!target && this.contentElement.contains(target);
      lastY = touch.clientY;
      initialX = touch.clientX;
      initialY = touch.clientY;
      lastMoveTime = eventTime(event);
      releaseVelocity.reset(lastMoveTime, touch.clientY);
      dragStartY = touch.clientY;
      wasScrolling = false;
      nativeScrollCancelled = false;
      manualScrollVelocity = 0;
      shiftY = touch.clientY - this.currentOffset;
      hasDragged = false;
      scrollsSideways = false;
      tookOverFromRow = false;
      ownsVerticalMoves = null;
      startedBelowTop = this.currentOffset > 0;
      isHorizontalScrollTarget =
        target?.closest(this.horizontalScrollSelector) !== null;
      this.measureSheet(sheetEl);
      alwaysVisible = this.getAlwaysVisible(sheetEl);

      // Prevent content scrolling during drag if sheet is not fully open.
      this.syncContentOverflow();

      // The browser keeps sending a touch to the element it began on, even
      // after a re-render has taken that element out of the page (a Spot that
      // finishes loading, a list that refreshes). Those events no longer
      // reach the document, so listen on the element itself as well.
      if (target) {
        const whenDetached = (handler: (event: TouchEvent) => void) => (event: TouchEvent) => {
          // Not the cancellation the sheet itself sends to release a button.
          if (!target.isConnected && !this.dispatchingTouchCancel) handler(event);
        };
        const removers = [
          this.addTouchListener(target, "touchmove", whenDetached(handleTouchMove), { passive: false }),
          this.addTouchListener(target, "touchend", whenDetached(handleTouchEnd), { passive: false }),
          this.addTouchListener(target, "touchcancel", whenDetached(handleTouchEnd), { passive: true }),
        ];
        removeTargetListeners = () => removers.forEach((remove) => remove());
      }

      // Attach move/end listeners to document so we receive events even if
      // touch started on a button or other interactive element
      removeTouchMove = this.addTouchListener(
        document.documentElement,
        "touchmove",
        handleTouchMove,
        { passive: false },
      );
      removeTouchEnd = this.addTouchListener(
        document.documentElement,
        "touchend",
        handleTouchEnd,
        // Not passive: a tap that slid off the sheet is cancelled there.
        { passive: false },
      );
      removeTouchCancel = this.addTouchListener(
        document.documentElement,
        "touchcancel",
        handleTouchEnd,
        { passive: true },
      );
    };

    const handleTouchMove = (event: TouchEvent) => {
      const touch = this.findTouch(event.changedTouches, this.activeTouchId);
      if (!touch) return;

      const pageY = touch.clientY;
      const absDeltaX = Math.abs(touch.clientX - initialX);
      const absDeltaY = Math.abs(touch.clientY - initialY);
      const deltaY = pageY - lastY;
      lastY = pageY;
      const now = eventTime(event);
      const moveDuration = Math.max(now - lastMoveTime, 1);
      lastMoveTime = now;
      releaseVelocity.add(now, pageY);

      if (!hasDragged) {
        if (!wasScrolling && isHorizontalScrollTarget) {
          if (!scrollsSideways && absDeltaX >= absDeltaY) {
            // A px or two sideways is no decision yet.
            if (absDeltaX <= this.minDragDistance) return;
            scrollsSideways = true;
            this.resumePausedSnap(sheetEl);
          }
          if (scrollsSideways) {
            // The row scrolls natively. A thumb moves in an arc, though: a
            // swipe that starts sideways and then clearly goes up or down is
            // meant for the sheet. The movement so far does not count, only
            // enough of it to be past the drag threshold already.
            if (absDeltaY <= absDeltaX || absDeltaY < this.sidewaysEscapeDistance) return;
            scrollsSideways = false;
            isHorizontalScrollTarget = false;
            tookOverFromRow = true;
            dragStartY = pageY - Math.sign(touch.clientY - initialY) * (this.minDragDistance + 1);
            // Drifting while the row scrolled is no flick of the sheet.
            releaseVelocity.reset(now, pageY);
          }
        }

        // Keep observing native scrolling: a finger can reach the top during
        // this press. Use current offsets and direction, not the touchstart state.
        if (this.currentOffset === 0) {
          if (deltaY === 0) return;
          const canScroll =
            (deltaY > 0 && this.checkScrollableUp(originalTarget, sheetEl)) ||
            (deltaY < 0 && this.checkScrollableDown(originalTarget, sheetEl));
          if (canScroll) {
            wasScrolling = true;
            if (nativeScrollCancelled && event.cancelable) {
              event.preventDefault();
              const scroller = this.findScroller(originalTarget, sheetEl, deltaY < 0);
              if (scroller) {
                scroller.scrollTop -= deltaY;
                manualScrollVelocity =
                  0.8 * (-deltaY / moveDuration) + 0.2 * manualScrollVelocity;
              }
            }
            return;
          }
          if (wasScrolling) {
            // Only a deliberate downward pull at the top can close the sheet.
            // Rebase at the boundary so prior scrolling adds no jump or velocity.
            if (deltaY <= 0 || this.checkScrollableUp(originalTarget, sheetEl)) {
              return;
            }
            dragStartY = pageY;
            releaseVelocity.reset(now, pageY);
            wasScrolling = false;
          }
        }

        // Chromium decides native scroll ownership on the first move, before
        // our visual drag threshold, so reserve sheet gestures immediately.
        // A move we cannot cancel is skipped, not treated as lost: WebKit
        // dispatches the first move of a fast flick as non-cancelable and the
        // rest as cancelable, while Chromium keeps every later move of a
        // natively scrolled gesture non-cancelable, so the sheet never claims it.
        if (!event.cancelable) {
          if (!mayFollowUncancelable()) return;
          // The browser may be panning a row sideways: leave it to that.
          if (startedBelowTop && absDeltaX >= absDeltaY) return;
        }
        if (event.cancelable) {
          event.preventDefault();
          nativeScrollCancelled = true;
        }
        if (Math.abs(pageY - dragStartY) <= this.minDragDistance) return;

        this.catchUpWithSnap();
        this.cancelAnimation();
        this.pausedSnapTarget = null;
        shiftY = dragStartY - this.currentOffset;
        dragStartOffset = this.currentOffset;
        hasDragged = true;

        // Cancel the touch on the original target (e.g., button) so it releases
        // its pressed state and doesn't capture the swipe gesture
        if (originalTarget && originalTouch) {
          this.dispatchTouchCancel(originalTarget, originalTouch);
          originalTarget = null;
          originalTouch = null;
        }
      }

      // Never move the sheet alongside a gesture the browser may be using to
      // move something else; see startedInOpenContent for the safe exception.
      if (!event.cancelable && !mayFollowUncancelable()) {
        handleTouchEnd(event);
        return;
      }
      if (event.cancelable) event.preventDefault();

      let newTop = Math.max(0, Math.min(pageY - shiftY, alwaysVisible));
      this.currentOffset = newTop;
      this.contentElement!.style.overflowY = newTop === 0 ? "scroll" : "hidden";
      sheetEl.style.transform = `translateY(${newTop}px)`;
      this.emitSheetState(newTop, alwaysVisible);
    };

    const handleTouchEnd = (event: TouchEvent) => {
      const touch = this.findTouch(event.changedTouches, this.activeTouchId);
      if (!touch) return;

      stopListening();

      if (!hasDragged) {
        // The browser clicks whatever lies under the lifting finger. A tap
        // that began on the sheet and slid a few px off its edge would press
        // a map control there (the map's credits sit right above the sheet).
        if (event.type === "touchend" && event.cancelable) {
          const under = document.elementFromPoint?.(touch.clientX, touch.clientY);
          if (under && !sheetEl.contains(under)) event.preventDefault();
        }
        // Finish a manually scrolled gesture with a short momentum glide.
        if (nativeScrollCancelled && wasScrolling && event.type === "touchend") {
          const scroller = this.findScroller(originalTarget, sheetEl, manualScrollVelocity > 0);
          if (scroller) this.startScrollInertia(scroller, manualScrollVelocity);
        }
        this.syncContentOverflow();
        this.activeTouchId = null;
        originalTarget = null;
        originalTouch = null;
        this.resumePausedSnap(sheetEl);
        // A snap that ended while the finger was still down wrote its state
        // for a moving sheet; see writeOpenProgress.
        if (this.animationTarget === null) this.emitSheetState(this.currentOffset, alwaysVisible);
        return;
      }

      // Velocity in px/ms (positive = down, negative = up). A cancelled
      // gesture has no momentum.
      const velocity =
        event.type === "touchend" ? releaseVelocity.velocityAt(eventTime(event)) : 0;

      const offset = this.currentOffset;
      const { targetOffset, overflowY } = this.calculateTargetOffset(
        velocity,
        offset,
        alwaysVisible,
        this.getHalfOffset(sheetEl),
        dragStartOffset,
      );
      this.contentElement!.style.overflowY = overflowY;
      this.animateToPosition(sheetEl, offset, targetOffset, velocity);
      this.activeTouchId = null;
      originalTarget = null;
      originalTouch = null;
    };

    this.destroyListeners.push(() => {
      stopListening();
      this.activeTouchId = null;
    });

    this.addTouchListener(sheetEl, "touchstart", handleTouchStart, {
      passive: true,
    });

    if (this.handleRegion) {
      this.addTouchListener(
        this.handleRegion.nativeElement,
        "touchstart",
        (event: TouchEvent) => {
          event.stopPropagation();
          handleTouchStart(event);
        },
        { passive: true },
      );
    }
  }

  /**
   * Below the top, the sheet and its content leave the browser only sideways
   * panning (see emitSheetState), so vertical movement belongs to the sheet.
   * The exception is a vertical scroller of its own inside the content: the
   * browser may be scrolling that one.
   */
  private sheetOwnsVerticalMoves(target: HTMLElement): boolean {
    let el: HTMLElement | null = target;
    while (el && el !== this.contentElement && el !== this.hostEl.nativeElement) {
      if (
        el.scrollHeight > el.clientHeight + 2 &&
        /^(auto|scroll)$/.test(getComputedStyle(el).overflowY)
      ) {
        return false;
      }
      el = el.parentElement;
    }
    return true;
  }

  /** The innermost scroller under the target that can still scroll that way. */
  private findScroller(
    target: HTMLElement | null,
    sheetEl: HTMLElement,
    down: boolean,
  ): HTMLElement | null {
    let el = target;
    while (el && el !== sheetEl) {
      if (el.clientHeight !== 0 && el.scrollHeight > el.clientHeight + 2) {
        const canMove = down
          ? el.scrollTop < el.scrollHeight - el.clientHeight - 2
          : el.scrollTop > this.scrollEdgeTolerance;
        if (canMove) return el;
      }
      el = el.parentElement;
    }
    return null;
  }

  private scrollInertiaFrameId: number | null = null;

  /** Decelerates a manual scroll; velocity is in scrollTop pixels per ms. */
  private startScrollInertia(scroller: HTMLElement, velocity: number): void {
    this.cancelScrollInertia();
    if (Math.abs(velocity) < 0.05) return;
    let last = 0;
    const step = (time: number) => {
      const elapsed = last ? Math.min(time - last, 32) : 16;
      last = time;
      const before = scroller.scrollTop;
      scroller.scrollTop = before + velocity * elapsed;
      velocity *= Math.pow(0.95, elapsed / 16);
      // Stop when slow or when an edge stops the scroller.
      if (Math.abs(velocity) < 0.02 || scroller.scrollTop === before) {
        this.scrollInertiaFrameId = null;
        return;
      }
      this.scrollInertiaFrameId = window.requestAnimationFrame(step);
    };
    this.scrollInertiaFrameId = window.requestAnimationFrame(step);
  }

  private cancelScrollInertia(): void {
    if (this.scrollInertiaFrameId !== null) {
      window.cancelAnimationFrame(this.scrollInertiaFrameId);
      this.scrollInertiaFrameId = null;
    }
  }

  private findTouch(touches: TouchList, id: number | null): Touch | null {
    if (id === null) return null;
    for (let i = 0; i < touches.length; i++) {
      if (touches[i].identifier === id) {
        return touches[i];
      }
    }
    return null;
  }

  private addTouchListener(
    target: HTMLElement,
    eventName: string,
    handler: (event: TouchEvent) => void,
    options: AddEventListenerOptions,
  ): () => void {
    target.addEventListener(eventName, handler as EventListener, options);
    const remove = () =>
      target.removeEventListener(eventName, handler as EventListener, options);
    if (eventName === "touchstart") {
      this.destroyListeners.push(remove);
    }
    return remove;
  }

  /**
   * Dispatches a synthetic touchcancel event to the target element.
   * This is used to release buttons and other interactive elements from their
   * pressed state when a drag gesture is detected, preventing them from
   * capturing the swipe.
   */
  private dispatchTouchCancel(target: HTMLElement, originalTouch: Touch): void {
    this.dispatchingTouchCancel = true;
    try {
      // Create a synthetic touchcancel event with bubbles: false to prevent
      // it from being caught by our own document-level touchcancel listener
      const touchCancelEvent = new TouchEvent("touchcancel", {
        bubbles: false,
        cancelable: false,
        touches: [],
        targetTouches: [],
        changedTouches: [originalTouch],
      });
      target.dispatchEvent(touchCancelEvent);
    } catch {
      // TouchEvent constructor may not be available in all browsers
      // In that case, just blur the element to release focus/active state
      if (
        target instanceof HTMLButtonElement ||
        target instanceof HTMLAnchorElement
      ) {
        target.blur();
      }
    } finally {
      this.dispatchingTouchCancel = false;
    }
  }

  private dispatchingTouchCancel = false;

  ngOnDestroy(): void {
    this.cancelAnimation();
    this.lastLiftHost?.style.removeProperty("--sheet-lift");
    for (const target of this.liftTargetsInUse ?? []) target.style.removeProperty("--sheet-lift");
    this.releaseProgressTargets();
    this.cancelScrollInertia();
    this.destroyListeners.forEach((fn) => fn());
    this.destroyListeners = [];
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    if (this.mutationObserver) {
      this.mutationObserver.disconnect();
      this.mutationObserver = null;
    }
    if (this.layoutRecalculationFrameId !== null) {
      window.cancelAnimationFrame(this.layoutRecalculationFrameId);
      this.layoutRecalculationFrameId = null;
    }
  }

  private scheduleSheetPositionRecalculation(sheetEl: HTMLElement): void {
    if (this.layoutRecalculationFrameId !== null) {
      return;
    }

    this.layoutRecalculationFrameId = window.requestAnimationFrame(() => {
      this.layoutRecalculationFrameId = null;
      this.recalculateSheetPosition(sheetEl);
    });
  }

  private shouldStartDrag(event: PointerEvent, sheetEl: HTMLElement): boolean {
    if (this.activePointerId !== null) {
      return false;
    }

    if (event.pointerType === "mouse" && event.button !== 0) {
      return false;
    }

    const target = event.target instanceof HTMLElement ? event.target : null;

    if (target && this.isHandleTarget(target)) {
      return true;
    }

    if (target && this.isDragExcludedTarget(target)) {
      return false;
    }

    if (target && !sheetEl.contains(target)) {
      return false;
    }

    return true;
  }

  private isHandleTarget(target: HTMLElement): boolean {
    return !!this.handleRegion?.nativeElement.contains(target);
  }

  private isDragExcludedTarget(target: HTMLElement): boolean {
    return target.closest(this.dragExcludeSelector) !== null;
  }

  private addListener(
    target: HTMLElement,
    eventName: string,
    handler: (event: Event) => void,
  ) {
    const remove = this.renderer.listen(target, eventName, handler);
    this.destroyListeners.push(remove);
    return remove;
  }

  private emitSheetState(top: number, alwaysVisibleHeight: number) {
    const clampedTop = Math.max(0, Math.min(alwaysVisibleHeight, top));
    const atTop = Math.abs(clampedTop) < 0.5;
    if (this.lastIsAtTop !== atTop) {
      this.lastIsAtTop = atTop;
      this.isAtTopChange.emit(atTop);
    }

    const sheetEl = this.bottomSheet?.nativeElement;
    // The first stop above the peek: the half stop, or the top without one.
    const firstStop = (sheetEl && this.getHalfOffset(sheetEl)) || 0;
    const progress =
      alwaysVisibleHeight > firstStop
        ? Math.min(
            Math.max((alwaysVisibleHeight - clampedTop) / (alwaysVisibleHeight - firstStop), 0),
            1,
          )
        : 0;
    const coverProgress =
      firstStop > 0 ? 1 - Math.min(Math.max(clampedTop / firstStop, 0), 1) : progress;

    // Panels follow this every frame without waiting for change detection,
    // which lags behind fast flicks on slower web views (notably iOS).
    this.writeOpenProgress(progress);

    this.writeLift(this.liftAt(clampedTop, alwaysVisibleHeight));

    // Until the sheet is fully open, vertical gestures belong to the sheet.
    // Content links and buttons allow pan-y for scrolling the open sheet;
    // pan-x on the sheet keeps the browser from starting a native vertical
    // pan on them meanwhile, while horizontal rows such as chips still
    // scroll. Fully open, the content scrolls natively again.
    // While opening, release native vertical panning already: the browser
    // reads touch-action when a touch starts, and touchstart then snaps the
    // nearly open sheet to the top (see finishNearlyOpen).
    const touchAction = atTop || this.animationTarget === 0 ? "" : "pan-x";
    if (sheetEl && sheetEl.style.touchAction !== touchAction) {
      sheetEl.style.touchAction = touchAction;
      // Horizontal scrollers in the content are scroll containers of their
      // own, which the sheet's touch-action does not reach; see the styles.
      sheetEl.classList.toggle("sheet--owns-vertical-pans", touchAction !== "");
    }

    // Report progress only when it crosses a threshold a parent acts on.
    // Every report re-renders the parent (the map page is large), and doing
    // that each frame made the sheet's own animation drop frames. Visuals
    // that follow the sheet continuously read --sheet-open-progress instead.
    const band = BottomSheetComponent.progressBand(progress);
    if (band !== this.lastEmittedProgressBand) {
      this.lastEmittedProgressBand = band;
      this.openProgressChange.emit(progress);
    }
    const coverBand = BottomSheetComponent.progressBand(coverProgress);
    if (coverBand !== this.lastEmittedCoverBand) {
      this.lastEmittedCoverBand = coverBand;
      this.coverProgressChange.emit(coverProgress);
    }
  }

  /** How far the sheet is above its peek, up to the half stop; see `liftHost`. */
  private liftAt(offset: number, alwaysVisibleHeight: number): number {
    const sheetEl = this.bottomSheet?.nativeElement;
    const firstStop = (sheetEl && this.getHalfOffset(sheetEl)) || 0;
    if (firstStop <= 0) return 0;
    const top = Math.max(0, Math.min(alwaysVisibleHeight, offset));
    return alwaysVisibleHeight - Math.max(top, firstStop);
  }

  private lastOpenProgress: number | null = null;
  private progressTargetsInUse: readonly HTMLElement[] | null = null;
  private lastTargetProgress: number | null = null;

  /**
   * Writes --sheet-open-progress: to the elements that read it (marked
   * `data-sheet-progress`) while the sheet moves, to the host once it rests.
   *
   * The property is inherited, so a write on the host restyles all of the
   * sheet's content, several hundred elements with the Spot list open. That
   * was the largest cost of an overview sheet drag on Android.
   */
  private writeOpenProgress(progress: number): void {
    const host = this.hostEl.nativeElement as HTMLElement;
    if (this.isGestureOrAnimationActive()) {
      this.progressTargetsInUse ??= Array.from(
        host.querySelectorAll<HTMLElement>("[data-sheet-progress]"),
      );
      if (progress === this.lastTargetProgress) return;
      this.lastTargetProgress = progress;
      for (const target of this.progressTargetsInUse) {
        target.style.setProperty("--sheet-open-progress", String(progress));
      }
      return;
    }
    // Between the half stop and the top it stays 1: skip unchanged writes.
    if (progress !== this.lastOpenProgress) {
      this.lastOpenProgress = progress;
      host.style.setProperty("--sheet-open-progress", String(progress));
    }
    this.releaseProgressTargets();
  }

  private releaseProgressTargets(): void {
    if (!this.progressTargetsInUse) return;
    for (const target of this.progressTargetsInUse) {
      target.style.removeProperty("--sheet-open-progress");
    }
    this.progressTargetsInUse = null;
    this.lastTargetProgress = null;
  }
  private liftTargetsInUse: readonly HTMLElement[] | null = null;
  private lastTargetLift: number | null = null;

  /** The lift targets of the gesture or snap under way, looked up once. */
  private movingLiftTargets(): readonly HTMLElement[] | null {
    const targetsOf = this.liftTargets();
    if (!this.liftHost() || !targetsOf || !this.isGestureOrAnimationActive()) return null;
    return (this.liftTargetsInUse ??= targetsOf());
  }

  /**
   * Writes --sheet-lift: to the lift targets while the sheet moves, to the
   * lift host once it rests (and the targets inherit it again).
   */
  private writeLift(lift: number): void {
    const liftHost = this.liftHost();
    if (!liftHost) return;
    const movingTargets = this.movingLiftTargets();
    if (movingTargets) {
      if (lift === this.lastTargetLift) return;
      this.lastTargetLift = lift;
      for (const target of movingTargets) {
        if (this.compositedSnap?.shiftedTargets.has(target)) continue;
        target.style.setProperty("--sheet-lift", `${lift}px`);
      }
      return;
    }
    if (lift !== this.lastLift || liftHost !== this.lastLiftHost) {
      this.lastLift = lift;
      this.lastLiftHost = liftHost;
      liftHost.style.setProperty("--sheet-lift", `${lift}px`);
    }
    if (this.liftTargetsInUse) {
      for (const target of this.liftTargetsInUse) target.style.removeProperty("--sheet-lift");
      this.liftTargetsInUse = null;
      this.lastTargetLift = null;
    }
  }

  private static readonly progressDeclaration = /--sheet-open-progress:\s*[^;]*;?\s*/g;

  /** A style change on the host that only touched --sheet-open-progress. */
  private static isOwnProgressWrite(record: MutationRecord): boolean {
    if (record.type !== "attributes" || record.attributeName !== "style") return false;
    const target = record.target as Element;
    const strip = (style: string | null) =>
      (style ?? "").replace(BottomSheetComponent.progressDeclaration, "").trim();
    return strip(record.oldValue) === strip(target.getAttribute("style"));
  }

  /** Closed, peeking, collapsing headers (< 0.1), mostly open, nearly and fully open. */
  private static progressBand(progress: number): number {
    if (progress <= 0.001) return 0;
    if (progress < 0.05) return 1;
    if (progress < 0.1) return 2;
    if (progress <= 0.95) return 3;
    if (progress < 0.999) return 4;
    return 5;
  }
}
