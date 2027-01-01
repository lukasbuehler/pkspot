import { ComponentFixture, TestBed } from "@angular/core/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BottomSheetComponent } from "./bottom-sheet.component";

describe("BottomSheetComponent touch gestures", () => {
  let fixture: ComponentFixture<BottomSheetComponent>;
  let sheet: HTMLElement;
  let content: HTMLElement;
  let frames: Map<number, FrameRequestCallback>;
  let nextFrame: number;

  function frame(time: number): void {
    const callbacks = [...frames.values()];
    frames.clear();
    callbacks.forEach((callback) => callback(time));
  }

  function touch(
    type: string,
    y: number,
    options: { target?: HTMLElement; x?: number; cancelable?: boolean; time?: number } = {},
  ): TouchEvent {
    const target = options.target ?? content;
    const point = {
      identifier: 1, target, clientX: options.x ?? 100,
      clientY: y, pageX: options.x ?? 100, pageY: y,
    };
    const event = new Event(type, {
      bubbles: true, cancelable: options.cancelable ?? true,
    }) as TouchEvent;
    Object.defineProperties(event, {
      touches: { value: type === "touchend" ? [] : [point] },
      changedTouches: { value: [point] },
      timeStamp: { value: options.time ?? performance.now() },
    });
    target.dispatchEvent(event);
    return event;
  }

  function openSheet(): void {
    fixture.componentInstance.maximize();
    frame(1);
    frame(501);
    expect(sheet.style.transform).toBe("translateY(0px)");
  }

  beforeEach(async () => {
    frames = new Map();
    nextFrame = 0;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frames.set(++nextFrame, callback);
      return nextFrame;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      frames.delete(id);
    });
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(1200);
    TestBed.configureTestingModule({});
    fixture = TestBed.createComponent(BottomSheetComponent);
    await fixture.whenStable();
    sheet = fixture.nativeElement.querySelector(".sheet");
    content = fixture.nativeElement.querySelector(".content");
  });

  afterEach(() => {
    fixture.destroy();
    vi.restoreAllMocks();
  });

  it("reserves vertical pans for the sheet until it is fully open", () => {
    // Closed: a fast flick must reach the sheet, horizontal rows still scroll.
    expect(sheet.style.touchAction).toBe("pan-x");
    // Horizontal scrollers in the content are told the same through a class.
    expect(sheet.classList.contains("sheet--owns-vertical-pans")).toBe(true);
    openSheet();
    // Fully open: the content scrolls natively again.
    expect(sheet.style.touchAction).toBe("");
    expect(sheet.classList.contains("sheet--owns-vertical-pans")).toBe(false);
  });

  it("lets the content scroll as soon as an opening sheet nearly reaches the top", () => {
    fixture.componentInstance.maximize();
    frame(1);
    // Opening already allows native vertical panning for the next touch.
    expect(sheet.style.touchAction).toBe("");
    frame(301);
    const offset = Number(sheet.style.transform.match(/[\d.]+/)![0]);
    expect(offset).toBeGreaterThan(0);
    expect(offset).toBeLessThan(48);

    touch("touchstart", 300);
    expect(sheet.style.transform).toBe("translateY(0px)");
    expect(content.style.overflowY).toBe("scroll");
    // An upward swipe scrolls the content natively.
    expect(touch("touchmove", 297).defaultPrevented).toBe(false);
    touch("touchmove", 240);
    expect(sheet.style.transform).toBe("translateY(0px)");
    // The finished animation does not move the sheet afterwards.
    frame(501);
    expect(sheet.style.transform).toBe("translateY(0px)");
  });

  it("keeps dragging a sheet that is still far from the top", () => {
    fixture.componentInstance.maximize();
    frame(1);
    frame(51);
    const offset = Number(sheet.style.transform.match(/[\d.]+/)![0]);
    expect(offset).toBeGreaterThan(48);
    touch("touchstart", 400);
    expect(sheet.style.transform).toBe(`translateY(${offset}px)`);
    expect(touch("touchmove", 397).defaultPrevented).toBe(true);
  });

  it("reserves the first small move before Android commits native scrolling", () => {
    touch("touchstart", 550);
    expect(touch("touchmove", 547).defaultPrevented).toBe(true);
    expect(sheet.style.transform).toBe("translateY(510px)");
    touch("touchmove", 510);
    expect(sheet.style.transform).toBe("translateY(470px)");
  });

  it("leaves upward swipes native when open content can scroll down", () => {
    openSheet();
    touch("touchstart", 300);
    expect(touch("touchmove", 297).defaultPrevented).toBe(false);
    touch("touchmove", 240);
    expect(sheet.style.transform).toBe("translateY(0px)");
  });

  it("leaves downward swipes native when content is scrolled", () => {
    openSheet();
    content.scrollTop = 100;
    touch("touchstart", 300);
    expect(touch("touchmove", 303).defaultPrevented).toBe(false);
    touch("touchmove", 360);
    expect(sheet.style.transform).toBe("translateY(0px)");
  });

  it("reserves downward swipes at the top of open content", () => {
    openSheet();
    touch("touchstart", 300);
    expect(touch("touchmove", 303).defaultPrevented).toBe(true);
    touch("touchmove", 340);
    expect(sheet.style.transform).toBe("translateY(40px)");
  });

  it("scrolls the content itself when a reserved jitter turns into a scroll", () => {
    // A resting finger jitters downward first; reserving that move cancels
    // native scrolling, so the upward swipe that follows must not freeze.
    openSheet();
    touch("touchstart", 300);
    expect(touch("touchmove", 302).defaultPrevented).toBe(true);
    expect(touch("touchmove", 280).defaultPrevented).toBe(true);
    expect(content.scrollTop).toBe(22);
    touch("touchmove", 240);
    expect(content.scrollTop).toBe(62);
    expect(sheet.style.transform).toBe("translateY(0px)");

    // Releasing continues with a short momentum glide.
    touch("touchend", 240);
    frame(1000);
    frame(1016);
    expect(content.scrollTop).toBeGreaterThan(62);
    expect(sheet.style.transform).toBe("translateY(0px)");
  });

  it("stops a momentum glide when a new touch starts", () => {
    openSheet();
    touch("touchstart", 300);
    touch("touchmove", 302);
    touch("touchmove", 240);
    touch("touchend", 240);
    touch("touchstart", 300);
    const scrolled = content.scrollTop;
    frame(1000);
    frame(1016);
    expect(content.scrollTop).toBe(scrolled);
  });

  it.each([-12, 0.4, 1])("accepts a fresh pull at a WebKit top offset of %s", async (offset) => {
    openSheet();
    content.scrollTop = offset;
    content.dispatchEvent(new Event("scroll"));
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector(".handle-region").classList.contains("content-at-top")).toBe(true);
    touch("touchstart", 300);
    expect(touch("touchmove", 303).defaultPrevented).toBe(true);
    touch("touchmove", 340);
    expect(sheet.style.transform).toBe("translateY(40px)");
  });

  it("hands a cancellable scroll to dragging without counting earlier movement", () => {
    openSheet();
    content.scrollTop = 100;
    touch("touchstart", 200);
    expect(touch("touchmove", 250).defaultPrevented).toBe(false);
    content.scrollTop = 0;
    expect(touch("touchmove", 300).defaultPrevented).toBe(true);
    expect(sheet.style.transform).toBe("translateY(0px)");
    touch("touchmove", 320);
    expect(sheet.style.transform).toBe("translateY(20px)");
  });

  it("does not use the preceding scroll velocity to dismiss a small pull", () => {
    openSheet();
    vi.spyOn(performance, "now").mockReturnValue(0);
    content.scrollTop = 200;
    touch("touchstart", 100);
    touch("touchmove", 300);
    content.scrollTop = 0;
    vi.mocked(performance.now).mockReturnValue(100);
    touch("touchmove", 400);
    vi.mocked(performance.now).mockReturnValue(300);
    touch("touchmove", 420);
    touch("touchend", 420);
    frame(301);
    frame(901);
    expect(sheet.style.transform).toBe("translateY(0px)");
  });

  it("keeps native scrolling when the finger reverses before reaching the top", () => {
    openSheet();
    content.scrollTop = 100;
    touch("touchstart", 200);
    touch("touchmove", 250);
    expect(touch("touchmove", 240).defaultPrevented).toBe(false);
    expect(sheet.style.transform).toBe("translateY(0px)");
  });

  it("does not interrupt native scrolling on a move with no vertical delta", () => {
    openSheet();
    content.scrollTop = 100;
    touch("touchstart", 200);
    touch("touchmove", 250);
    expect(touch("touchmove", 250).defaultPrevented).toBe(false);
    expect(sheet.style.transform).toBe("translateY(0px)");
  });

  it("waits for nested content to reach the top too", () => {
    openSheet();
    const nested = document.createElement("div");
    content.append(nested);
    nested.scrollTop = 50;
    touch("touchstart", 200, { target: nested });
    expect(touch("touchmove", 230, { target: nested }).defaultPrevented).toBe(false);
    expect(sheet.style.transform).toBe("translateY(0px)");
    nested.scrollTop = 0;
    touch("touchmove", 250, { target: nested });
    touch("touchmove", 270, { target: nested });
    expect(sheet.style.transform).toBe("translateY(20px)");
  });

  it("allows a fresh pull immediately after an uncancellable native scroll", () => {
    openSheet();
    content.scrollTop = 100;
    touch("touchstart", 200);
    touch("touchmove", 250, { cancelable: false });
    content.scrollTop = 0;
    expect(touch("touchmove", 300, { cancelable: false }).defaultPrevented).toBe(false);
    expect(sheet.style.transform).toBe("translateY(0px)");
    touch("touchend", 300);
    touch("touchstart", 300);
    expect(touch("touchmove", 303).defaultPrevented).toBe(true);
    touch("touchmove", 330);
    expect(sheet.style.transform).toBe("translateY(30px)");
  });

  it("does not turn momentum scroll events into a sheet drag", () => {
    openSheet();
    content.scrollTop = 100;
    touch("touchstart", 200);
    touch("touchmove", 250);
    touch("touchend", 250);
    content.scrollTop = -10;
    content.dispatchEvent(new Event("scroll"));
    expect(sheet.style.transform).toBe("translateY(0px)");
  });

  it("lets the handle drag while the content is still scrolled", () => {
    openSheet();
    content.scrollTop = 100;
    const handle = fixture.nativeElement.querySelector(".handle-region");
    touch("touchstart", 100, { target: handle });
    expect(touch("touchmove", 103, { target: handle }).defaultPrevented).toBe(true);
    touch("touchmove", 140, { target: handle });
    expect(sheet.style.transform).toBe("translateY(40px)");
  });

  it("snaps a cancelled small drag back without treating cancellation as a flick", () => {
    openSheet();
    touch("touchstart", 300);
    touch("touchmove", 320);
    touch("touchcancel", 320);
    frame(1);
    frame(601);
    expect(sheet.style.transform).toBe("translateY(0px)");
  });

  it("releases horizontal scrollers before the drag threshold", () => {
    const scroller = document.createElement("div");
    scroller.setAttribute("data-horizontal-scroll", "");
    content.append(scroller);
    touch("touchstart", 550, { target: scroller });
    expect(touch("touchmove", 551, { target: scroller, x: 104 }).defaultPrevented).toBe(false);
    touch("touchmove", 500, { target: scroller, x: 150 });
    expect(sheet.style.transform).toBe("translateY(510px)");
  });

  it("lets a swipe that starts sideways on a row still move the sheet", () => {
    const scroller = document.createElement("div");
    scroller.setAttribute("data-horizontal-scroll", "");
    content.append(scroller);
    // A thumb's arc: first sideways, so the browser pans the row and no later
    // move can be cancelled, then clearly up.
    touch("touchstart", 550, { target: scroller });
    expect(touch("touchmove", 542, { target: scroller, x: 114 }).defaultPrevented).toBe(false);
    touch("touchmove", 530, { target: scroller, x: 124, cancelable: false });
    expect(sheet.style.transform).toBe("translateY(510px)");
    touch("touchmove", 520, { target: scroller, x: 124, cancelable: false });
    touch("touchmove", 420, { target: scroller, x: 126, cancelable: false });
    // From where the sheet took over (30 px up), plus the drag threshold.
    expect(sheet.style.transform).toBe("translateY(399px)");
  });

  it("keeps a photo swipe that drifts a little to the row", () => {
    const scroller = document.createElement("div");
    scroller.setAttribute("data-horizontal-scroll", "");
    content.append(scroller);
    touch("touchstart", 550, { target: scroller });
    touch("touchmove", 548, { target: scroller, x: 120 });
    touch("touchmove", 510, { target: scroller, x: 220, cancelable: false });
    touch("touchend", 510, { target: scroller, x: 220 });
    expect(sheet.style.transform).toBe("translateY(510px)");
  });

  it("does not take a px of sideways jitter on a row for a decision", () => {
    const scroller = document.createElement("div");
    scroller.setAttribute("data-horizontal-scroll", "");
    content.append(scroller);
    touch("touchstart", 550, { target: scroller });
    touch("touchmove", 549, { target: scroller, x: 102 });
    touch("touchmove", 510, { target: scroller, x: 102 });
    expect(sheet.style.transform).toBe("translateY(470px)");
  });

  it("settles when the touched element is replaced during the drag", () => {
    const title = document.createElement("span");
    content.append(title);
    touch("touchstart", 550, { target: title });
    touch("touchmove", 500, { target: title });
    expect(sheet.style.transform).toBe("translateY(460px)");
    // The Spot has loaded: its title is another element now.
    title.replaceWith(document.createElement("span"));
    touch("touchmove", 400, { target: title });
    expect(sheet.style.transform).toBe("translateY(360px)");
    touch("touchcancel", 400, { target: title });
    frame(1);
    frame(501);
    expect(sheet.style.transform).toBe("translateY(510px)");
  });

  it("follows on when the touched element is replaced before the drag starts", () => {
    // The sheet cancels the touch on the element itself when a drag starts
    // (to release a button); that must not end its own gesture. jsdom has no
    // TouchEvent constructor, so stand in for it.
    vi.stubGlobal("TouchEvent", class extends Event {
      constructor(type: string, init: EventInit & { changedTouches?: unknown }) {
        super(type, init);
        Object.defineProperty(this, "changedTouches", { value: init.changedTouches });
      }
    });
    const title = document.createElement("span");
    content.append(title);
    touch("touchstart", 550, { target: title });
    title.replaceWith(document.createElement("span"));
    touch("touchmove", 500, { target: title });
    touch("touchmove", 400, { target: title });
    expect(sheet.style.transform).toBe("translateY(360px)");
    vi.unstubAllGlobals();
  });

  it("does not turn the drift of a photo swipe into a flick of the sheet", () => {
    const scroller = document.createElement("div");
    scroller.setAttribute("data-horizontal-scroll", "");
    content.append(scroller);
    touch("touchstart", 550, { target: scroller, time: 1000 });
    touch("touchmove", 525, { target: scroller, x: 160, time: 1020 });
    touch("touchmove", 500, { target: scroller, x: 190, time: 1040, cancelable: false });
    // Back to where the swipe began: now it has moved further up than sideways.
    touch("touchmove", 500, { target: scroller, x: 120, time: 1060, cancelable: false });
    touch("touchend", 500, { target: scroller, x: 120, time: 1070 });
    frame(1);
    frame(501);
    expect(sheet.style.transform).toBe("translateY(510px)");
  });

  it("publishes the resting state when a snap ends under a sideways swipe", () => {
    const scroller = document.createElement("div");
    scroller.setAttribute("data-horizontal-scroll", "");
    content.append(scroller);
    fixture.componentInstance.maximize();
    frame(1);
    frame(51);
    // Catch the moving sheet on a row and swipe that row: the snap goes on.
    touch("touchstart", 300, { target: scroller });
    touch("touchmove", 298, { target: scroller, x: 140 });
    frame(100);
    frame(700);
    expect(sheet.style.transform).toBe("translateY(0px)");
    touch("touchend", 298, { target: scroller, x: 200 });
    const host = fixture.nativeElement as HTMLElement;
    expect(host.style.getPropertyValue("--sheet-open-progress")).toBe("1");
  });

  it("answers the next touch when the end of the last one was never delivered", () => {
    touch("touchstart", 550);
    touch("touchmove", 500);
    // No touchend. A new finger, with the same identifier as in Chromium.
    touch("touchstart", 520);
    touch("touchmove", 480);
    expect(sheet.style.transform).toBe("translateY(420px)");
  });

  it("measures a flick by when the finger moved, not by when it was handled", () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(1000);
    touch("touchstart", 550, { time: 1000 });
    touch("touchmove", 532, { time: 1016 });
    // The page is busy for 100 ms; the finger has long lifted.
    now.mockReturnValue(1150);
    touch("touchmove", 500, { time: 1034 });
    now.mockReturnValue(1240);
    touch("touchend", 480, { time: 1050 });
    frame(1);
    frame(501);
    expect(sheet.style.transform).toBe("translateY(0px)");
  });

  it("follows a WebKit fast flick whose first move cannot be cancelled", () => {
    // iOS sends the first move of a fast flick as non-cancelable and the rest
    // as cancelable; the sheet must not give up the gesture on that first move.
    touch("touchstart", 550);
    expect(touch("touchmove", 538, { cancelable: false }).defaultPrevented).toBe(false);
    expect(touch("touchmove", 515).defaultPrevented).toBe(true);
    touch("touchmove", 480);
    expect(sheet.style.transform).not.toBe("translateY(510px)");
  });

  it("closes from the top of open content even when iOS owns the gesture", () => {
    openSheet();
    content.scrollTop = 0;
    // iOS gives the content's scroller the whole gesture: nothing is cancelable.
    touch("touchstart", 100);
    touch("touchmove", 112, { cancelable: false });
    touch("touchmove", 160, { cancelable: false });
    expect(sheet.style.transform).not.toBe("translateY(0px)");
  });

  it("leaves real content scrolling to iOS", () => {
    openSheet();
    content.scrollTop = 100;
    touch("touchstart", 100);
    touch("touchmove", 112, { cancelable: false });
    touch("touchmove", 160, { cancelable: false });
    expect(sheet.style.transform).toBe("translateY(0px)");
  });

  it("does not cancel or take over a list that scrolls natively in the sheet", () => {
    const list = document.createElement("div");
    list.style.overflowY = "auto";
    content.append(list);
    touch("touchstart", 550, { target: list });
    const preventDefault = vi.spyOn(Event.prototype, "preventDefault");
    touch("touchmove", 510, { target: list, cancelable: false });
    expect(preventDefault).not.toHaveBeenCalled();
    expect(sheet.style.transform).toBe("translateY(510px)");
  });

  it("follows a swipe that a busy page could not cancel in time", () => {
    // Every move is non-cancelable when the first one was answered too late.
    touch("touchstart", 550);
    touch("touchmove", 510, { cancelable: false });
    expect(sheet.style.transform).toBe("translateY(470px)");
    touch("touchmove", 450, { cancelable: false });
    expect(sheet.style.transform).toBe("translateY(410px)");
  });

  it("leaves an uncancellable sideways pan alone below the top", () => {
    touch("touchstart", 550);
    touch("touchmove", 535, { x: 160, cancelable: false });
    expect(sheet.style.transform).toBe("translateY(510px)");
  });

  it("reports progress only when a threshold is crossed", () => {
    const progress: number[] = [];
    fixture.componentInstance.openProgressChange.subscribe((value) => progress.push(value));

    touch("touchstart", 550);
    for (let y = 545; y >= 50; y -= 5) touch("touchmove", y);

    // 100 moves across the whole sheet, but only one report per band.
    expect(progress.length).toBeLessThanOrEqual(5);
    expect(progress.at(-1)).toBeGreaterThan(0.95);
  });

  it("stops a snap animation when a new drag starts", () => {
    fixture.componentInstance.maximize();
    frame(1);
    frame(101);
    touch("touchstart", 400);
    touch("touchmove", 360);
    const draggedPosition = sheet.style.transform;
    frame(601);
    expect(sheet.style.transform).toBe(draggedPosition);
  });

  it("leaves the sheet alone when a mouse drags over scrolled content", () => {
    openSheet();
    content.scrollTop = 300;
    const pointer = (type: string, y: number, target: EventTarget) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperties(event, {
        pointerId: { value: 7 }, pointerType: { value: "mouse" }, button: { value: 0 },
        clientX: { value: 100 }, clientY: { value: y }, pageX: { value: 100 }, pageY: { value: y },
        timeStamp: { value: performance.now() },
      });
      target.dispatchEvent(event);
    };
    const now = vi.spyOn(performance, "now").mockReturnValue(0);
    pointer("pointerdown", 300, content);
    pointer("pointermove", 380, document);
    now.mockReturnValue(40);
    pointer("pointermove", 460, document);
    pointer("pointerup", 460, document);
    frame(41);
    frame(641);
    expect(sheet.style.transform).toBe("translateY(0px)");
    expect(content.scrollTop).toBe(300);
  });

  it("cancels a tap that slid off the sheet onto something else", () => {
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    const under = vi.fn<(x: number, y: number) => Element | null>(() => outside);
    Object.defineProperty(document, "elementFromPoint", { value: under, configurable: true });
    touch("touchstart", 520);
    expect(touch("touchend", 505).defaultPrevented).toBe(true);
    under.mockReturnValue(content);
    touch("touchstart", 520);
    expect(touch("touchend", 522).defaultPrevented).toBe(false);
    delete (document as { elementFromPoint?: unknown }).elementFromPoint;
    outside.remove();
  });

  it("takes a tap on the handle of a sheet that has all but settled", () => {
    const handle: HTMLElement = fixture.nativeElement.querySelector(".handle-region");
    fixture.componentInstance.maximize();
    frame(1);
    frame(401); // 510 px to go at the start, about 3 px left now
    touch("touchstart", 100, { target: handle });
    touch("touchend", 100, { target: handle });
    handle.click();
    frame(402);
    frame(1002);
    // The tap counted: the open sheet steps back down.
    expect(sheet.style.transform).not.toBe("translateY(0px)");
  });

  it("holds a moving sheet under a finger and lets the snap finish after a tap", () => {
    fixture.componentInstance.maximize();
    frame(1);
    frame(101);
    const caught = sheet.style.transform;
    touch("touchstart", 400);
    frame(301);
    expect(sheet.style.transform).toBe(caught);
    touch("touchend", 400);
    // The click of that press is not a tap on the handle.
    fixture.nativeElement.querySelector(".handle-region").click();
    frame(601);
    frame(1201);
    expect(sheet.style.transform).toBe("translateY(0px)");
  });

  it("removes active touch handlers and animation frames on destruction", () => {
    touch("touchstart", 550);
    fixture.destroy();
    const event = touch("touchmove", 510, { target: document.documentElement });
    expect(event.defaultPrevented).toBe(false);
    expect(frames.size).toBe(0);
  });
});

describe("BottomSheetComponent half stop", () => {
  let fixture: ComponentFixture<BottomSheetComponent>;
  let sheet: HTMLElement;
  let content: HTMLElement;
  let frames: Map<number, FrameRequestCallback>;
  let nextFrame: number;

  function frame(time: number): void {
    const callbacks = [...frames.values()];
    frames.clear();
    callbacks.forEach((callback) => callback(time));
  }

  /** Runs a snap animation to its end. */
  function settle(): void {
    frame(1);
    frame(501);
  }

  function touch(type: string, y: number): void {
    const point = { identifier: 1, target: content, clientX: 100, clientY: y, pageX: 100, pageY: y };
    const event = new Event(type, { bubbles: true, cancelable: true }) as TouchEvent;
    Object.defineProperties(event, {
      touches: { value: type === "touchend" ? [] : [point] },
      changedTouches: { value: [point] },
      timeStamp: { value: performance.now() },
    });
    content.dispatchEvent(event);
  }

  /** A slow drag: the release is far later than the start, so it is no flick. */
  function slowDrag(fromY: number, toY: number): void {
    const now = vi.spyOn(performance, "now");
    now.mockReturnValue(0);
    touch("touchstart", fromY);
    const step = fromY < toY ? 5 : -5;
    for (let y = fromY + step; step > 0 ? y <= toY : y >= toY; y += step) touch("touchmove", y);
    now.mockReturnValue(5000);
    touch("touchend", toY);
    now.mockRestore();
    settle();
  }

  async function create(inputs: Record<string, unknown> = {}, height = 600): Promise<void> {
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(height);
    TestBed.configureTestingModule({});
    fixture = TestBed.createComponent(BottomSheetComponent);
    fixture.componentRef.setInput("halfStop", true);
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    await fixture.whenStable();
    sheet = fixture.nativeElement.querySelector(".sheet");
    content = fixture.nativeElement.querySelector(".content");
  }

  beforeEach(() => {
    frames = new Map();
    nextFrame = 0;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frames.set(++nextFrame, callback);
      return nextFrame;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      frames.delete(id);
    });
  });

  afterEach(() => {
    fixture.destroy();
    vi.restoreAllMocks();
  });

  it("starts at the peek unless the parent asks for the half stop", async () => {
    await create();
    expect(sheet.style.transform).toBe("translateY(510px)");
  });

  it("starts halfway, fully revealed and not yet covering the top", async () => {
    await create({ initialStop: "half" });
    expect(sheet.style.transform).toBe("translateY(270px)");
    expect(sheet.style.opacity).toBe("1");
    expect(fixture.nativeElement.style.getPropertyValue("--sheet-open-progress")).toBe("1");
    // Halfway the content does not scroll yet; a pull moves the sheet.
    expect(content.style.overflowY).toBe("hidden");
    expect(fixture.componentInstance.isOpen()).toBe(false);
  });

  it("reports the stop it moves to and how far it covers the top", async () => {
    await create();
    const stops: string[] = [];
    const cover: number[] = [];
    fixture.componentInstance.stopChange.subscribe((stop) => stops.push(stop));
    fixture.componentInstance.coverProgressChange.subscribe((value) => cover.push(value));

    fixture.componentInstance.snapTo("half");
    settle();
    expect(sheet.style.transform).toBe("translateY(270px)");
    // Reaching the half stop covers nothing above it.
    expect(cover).toEqual([]);

    fixture.componentInstance.maximize();
    settle();
    fixture.componentInstance.minimize();
    settle();
    expect(stops).toEqual(["half", "open", "closed"]);
    expect(cover.at(-1)).toBe(0);
    expect(Math.max(...cover)).toBe(1);
  });

  it("settles a slow drag at the nearest of the three stops", async () => {
    await create();
    slowDrag(550, 370); // 510 → 330: nearest is the half stop at 270
    expect(sheet.style.transform).toBe("translateY(270px)");
    slowDrag(350, 250); // 270 → 170: still nearest to the half stop
    expect(sheet.style.transform).toBe("translateY(270px)");
    slowDrag(350, 200); // 270 → 120: nearest is the top
    expect(sheet.style.transform).toBe("translateY(0px)");
  });

  it("moves one stop per flick", async () => {
    await create();
    const now = vi.spyOn(performance, "now");
    const flick = (fromY: number, toY: number) => {
      now.mockReturnValue(0);
      touch("touchstart", fromY);
      touch("touchmove", (fromY + toY) / 2);
      touch("touchmove", toY);
      now.mockReturnValue(40);
      touch("touchend", toY);
      settle();
    };
    flick(550, 500);
    expect(sheet.style.transform).toBe("translateY(270px)");
    flick(350, 300);
    expect(sheet.style.transform).toBe("translateY(0px)");
    flick(100, 150);
    expect(sheet.style.transform).toBe("translateY(270px)");
    flick(350, 400);
    expect(sheet.style.transform).toBe("translateY(510px)");
  });

  it("lets a hard fling carry the sheet past the half stop", async () => {
    await create();
    const now = vi.spyOn(performance, "now");
    /** 150 px in 60 ms: 2.5 px per ms at the release. */
    const fling = (fromY: number, toY: number) => {
      now.mockReturnValue(0);
      touch("touchstart", fromY);
      for (let step = 1; step <= 3; step++) {
        now.mockReturnValue(step * 20);
        touch("touchmove", fromY + ((toY - fromY) * step) / 3);
      }
      touch("touchend", toY);
      settle();
    };
    fling(550, 400);
    expect(sheet.style.transform).toBe("translateY(0px)");
    fling(100, 250);
    expect(sheet.style.transform).toBe("translateY(510px)");
  });

  it("goes by the speed at the release, not by the whole gesture", async () => {
    await create();
    const now = vi.spyOn(performance, "now");
    // A slow drag of 40 px that ends in a flick: the flick decides.
    now.mockReturnValue(0);
    touch("touchstart", 550);
    now.mockReturnValue(1000);
    touch("touchmove", 510);
    now.mockReturnValue(1020);
    touch("touchmove", 495);
    touch("touchend", 495);
    settle();
    expect(sheet.style.transform).toBe("translateY(270px)");

    // A fast pull that then rests under the finger: the position decides.
    now.mockReturnValue(2000);
    touch("touchstart", 350);
    now.mockReturnValue(2020);
    touch("touchmove", 290);
    now.mockReturnValue(2300);
    touch("touchend", 290);
    settle();
    expect(sheet.style.transform).toBe("translateY(270px)");
  });

  it("shows the content from its start again when the sheet leaves the top", async () => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(1200);
    await create({ initialStop: "open" });
    content.scrollTop = 300;
    fixture.componentInstance.snapTo("closed");
    settle();
    expect(sheet.style.transform).toBe("translateY(510px)");
    expect(content.scrollTop).toBe(0);
  });

  it("does not count the click that ends a mouse drag as a tap on the handle", async () => {
    await create();
    const handle: HTMLElement = fixture.nativeElement.querySelector(".handle-region");
    const pointer = (type: string, y: number, target: EventTarget) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperties(event, {
        pointerId: { value: 7 }, pointerType: { value: "mouse" }, button: { value: 0 },
        clientX: { value: 100 }, clientY: { value: y }, pageX: { value: 100 }, pageY: { value: y },
        timeStamp: { value: performance.now() },
      });
      target.dispatchEvent(event);
    };
    const now = vi.spyOn(performance, "now").mockReturnValue(0);
    pointer("pointerdown", 520, handle);
    pointer("pointermove", 400, document);
    now.mockReturnValue(5000);
    pointer("pointerup", 400, document);
    handle.click();
    settle();
    // 510 → 390: the half stop at 270 is nearest, and the click adds nothing.
    expect(sheet.style.transform).toBe("translateY(270px)");
    handle.click();
    settle();
    expect(sheet.style.transform).toBe("translateY(0px)");
  });

  it("raises a tapped peek to the half stop and leaves a half sheet alone", async () => {
    await create();
    content.click();
    settle();
    expect(sheet.style.transform).toBe("translateY(270px)");
    content.click();
    expect(frames.size).toBe(0);
    expect(sheet.style.transform).toBe("translateY(270px)");
  });

  it("steps up with the handle and back to the half stop from the top", async () => {
    await create();
    const handle: HTMLElement = fixture.nativeElement.querySelector(".handle-region");
    handle.click();
    settle();
    expect(sheet.style.transform).toBe("translateY(270px)");
    handle.click();
    settle();
    expect(sheet.style.transform).toBe("translateY(0px)");
    handle.click();
    settle();
    expect(sheet.style.transform).toBe("translateY(270px)");
  });

  it("tells a surrounding element how far it is raised, up to the half stop", async () => {
    const around = document.createElement("div");
    const lift = () => around.style.getPropertyValue("--sheet-lift");
    await create({ liftHost: around });
    expect(lift()).toBe("0px");

    fixture.componentInstance.snapTo("half");
    settle();
    // From the peek at 510px up to the half stop at 270px.
    expect(lift()).toBe("240px");

    // Above the half stop the sheet covers what rides on it; the lift stays.
    fixture.componentInstance.snapTo("open");
    settle();
    expect(lift()).toBe("240px");

    fixture.componentInstance.snapTo("closed");
    settle();
    expect(lift()).toBe("0px");
    fixture.destroy();
    expect(lift()).toBe("");
  });

  it("drops the lift when the half stop is taken away", async () => {
    const around = document.createElement("div");
    await create({ liftHost: around });
    fixture.componentInstance.snapTo("half");
    settle();
    expect(around.style.getPropertyValue("--sheet-lift")).toBe("240px");

    fixture.componentRef.setInput("halfStop", false);
    await fixture.whenStable();
    expect(around.style.getPropertyValue("--sheet-lift")).toBe("0px");
  });

  it("aims a snap that is under way at the half stop of a new size", async () => {
    await create();
    fixture.componentInstance.snapTo("half");
    frame(1);
    frame(101);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
    window.dispatchEvent(new Event("resize"));
    settle();
    // Half of a 400px sheet hides 180px, not the 270px of the 600px one.
    expect(sheet.style.transform).toBe("translateY(180px)");
  });

  it("lets a newer snap replace one that a finger is holding", async () => {
    await create();
    fixture.componentInstance.snapTo("open");
    frame(1);
    frame(101);
    touch("touchstart", 400);
    fixture.componentInstance.snapTo("half");
    touch("touchend", 400);
    settle();
    expect(sheet.style.transform).toBe("translateY(270px)");
  });

  describe("with the browser's own animations", () => {
    let animation: { startTime: number | null; cancel: ReturnType<typeof vi.fn> };
    let animate: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      animation = { startTime: null, cancel: vi.fn() };
      animate = vi.fn(() => animation);
      // jsdom has no Element.animate; the sheet works without it as well.
      Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: animate });
    });

    afterEach(() => {
      Reflect.deleteProperty(HTMLElement.prototype, "animate");
    });

    it("lets the compositor draw a snap and removes it at the stop", async () => {
      await create();
      fixture.componentInstance.snapTo("half");
      frame(100);
      const [keyframes, options] = animate.mock.calls[0];
      expect(keyframes[0].transform).toBe("translateY(510px)");
      expect(keyframes.at(-1).transform).toBe("translateY(270px)");
      expect(options).toEqual({ duration: 500, fill: "forwards" });
      // The same clock as the frame loop, which counts its first frame.
      expect(animation.startTime).toBe(84);
      expect(animation.cancel).not.toHaveBeenCalled();
      frame(700);
      expect(sheet.style.transform).toBe("translateY(270px)");
      expect(animation.cancel).toHaveBeenCalledOnce();
    });

    it("catches the sheet where it is drawn, not where the busy page left it", async () => {
      const liftHost = document.createElement("div");
      await create({ liftHost, liftTargets: () => [liftHost] });
      fixture.componentInstance.snapTo("half");
      frame(100);
      const stale = sheet.style.transform;
      // No frame ran for 150 ms, but the compositor has moved the sheet on.
      vi.spyOn(performance, "now").mockReturnValue(250);
      touch("touchstart", 400);
      const caught = Number(sheet.style.transform.match(/[\d.]+/)![0]);
      const progress = 1 - Math.pow(1 - (250 - 84) / 500, 3);
      expect(sheet.style.transform).not.toBe(stale);
      expect(caught).toBeCloseTo(510 - 240 * progress, 3);
      // Both the sheet's and that of what rides on it.
      expect(animation.cancel).toHaveBeenCalledTimes(2);
      // The map controls that ride on the sheet are level with it again.
      expect(parseFloat(liftHost.style.getPropertyValue("--sheet-lift"))).toBeCloseTo(510 - caught, 3);
    });

    it("keeps the map controls on the sheet while the page is busy", async () => {
      const liftHost = document.createElement("div");
      const credit = document.createElement("div");
      // Like the map's floating controls: no box, only positioned children.
      const controls = document.createElement("div");
      controls.style.display = "contents";
      const button = document.createElement("div");
      controls.append(button);
      document.body.append(credit, controls);
      await create({ liftHost, liftTargets: () => [credit, controls] });
      fixture.componentInstance.snapTo("half");
      frame(100);
      expect(animate.mock.contexts).toEqual([sheet, credit, button]);
      const [sheetFrames, creditFrames, buttonFrames] = animate.mock.calls.map(([frames]) => frames);
      expect(creditFrames).toEqual(buttonFrames);
      // Laid out at the end of the snap, and shifted down to the sheet's edge.
      expect(credit.style.getPropertyValue("--sheet-lift")).toBe("240px");
      sheetFrames.forEach((sheetFrame: { transform: string }, index: number) => {
        const edge = Number(sheetFrame.transform.match(/[\d.]+/)![0]);
        expect(parseFloat(creditFrames[index].translate.split(" ")[1])).toBeCloseTo(edge - 270, 6);
      });
      frame(200);
      expect(credit.style.getPropertyValue("--sheet-lift")).toBe("240px");
      frame(700);
      expect(credit.style.getPropertyValue("--sheet-lift")).toBe("");
      expect(liftHost.style.getPropertyValue("--sheet-lift")).toBe("240px");
      expect(animation.cancel).toHaveBeenCalledTimes(3);
      credit.remove();
      controls.remove();
    });

    it("gives a card whose size follows the lift the lift of every frame", async () => {
      const liftHost = document.createElement("div");
      const card = document.createElement("div");
      card.setAttribute("data-sheet-lift-size", "");
      const credit = document.createElement("div");
      const liftTargets = vi.fn(() => [card, credit]);
      await create({ liftHost, liftTargets });
      fixture.componentInstance.snapTo("half");
      frame(100);
      expect(animate.mock.contexts).toEqual([sheet, credit]);
      for (const time of [150, 200]) {
        frame(time);
        const offset = Number(sheet.style.transform.match(/[\d.]+/)![0]);
        expect(parseFloat(card.style.getPropertyValue("--sheet-lift"))).toBeCloseTo(510 - offset, 3);
        expect(credit.style.getPropertyValue("--sheet-lift")).toBe("240px");
      }
      expect(liftTargets).toHaveBeenCalledOnce();
    });

    it("stops riding when the half stop is taken away during the snap", async () => {
      const liftHost = document.createElement("div");
      const credit = document.createElement("div");
      await create({ liftHost, liftTargets: () => [credit] });
      fixture.componentInstance.snapTo("half");
      frame(100);
      vi.spyOn(performance, "now").mockReturnValue(150);
      fixture.componentRef.setInput("halfStop", false);
      await fixture.whenStable();
      expect(credit.style.getPropertyValue("--sheet-lift")).toBe("0px");
      expect(animation.cancel).toHaveBeenCalledTimes(2);
      // The snap itself goes on from where it was drawn.
      frame(700);
      expect(sheet.style.transform).toBe("translateY(270px)");
      expect(liftHost.style.getPropertyValue("--sheet-lift")).toBe("0px");
    });

    it("moves the controls by the new half stop when the size changes on the way to the top", async () => {
      const liftHost = document.createElement("div");
      const credit = document.createElement("div");
      await create({ liftHost, liftTargets: () => [credit] });
      fixture.componentInstance.snapTo("open");
      frame(100);
      const now = vi.spyOn(performance, "now").mockReturnValue(110);
      vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
      window.dispatchEvent(new Event("resize"));
      expect(animation.cancel).toHaveBeenCalledTimes(2);
      now.mockRestore();
      frame(500);
      // A 400px sheet hides 180px at its half stop and 310px at the peek.
      expect(credit.style.getPropertyValue("--sheet-lift")).toBe("130px");
      frame(700);
      expect(sheet.style.transform).toBe("translateY(0px)");
    });

    it("leaves controls alone while the sheet covers them", async () => {
      const liftHost = document.createElement("div");
      await create({ liftHost, liftTargets: () => [liftHost], initialStop: "half" });
      fixture.componentInstance.snapTo("open");
      frame(100);
      expect(animate).toHaveBeenCalledOnce();
      expect(liftHost.style.getPropertyValue("--sheet-lift")).toBe("240px");
    });

    it("has the content where the caught sheet is, when it leaves the top scrolled", async () => {
      await create({ initialStop: "open" });
      content.scrollTop = 400;
      fixture.componentInstance.snapTo("half");
      frame(100);
      const eased = (now: number) => 1 - Math.pow(1 - (now - 84) / 500, 3);
      expect(content.scrollTop).toBeCloseTo(400 * (1 - eased(100)), 0);
      vi.spyOn(performance, "now").mockReturnValue(250);
      touch("touchstart", 400);
      expect(content.scrollTop).toBeCloseTo(400 * (1 - eased(250)), 0);
    });

    it("knows that a sheet the compositor has raised is open", async () => {
      await create();
      fixture.componentInstance.snapTo("open");
      frame(100);
      const now = vi.spyOn(performance, "now").mockReturnValue(100);
      expect(fixture.componentInstance.isOpen()).toBe(false);
      // The Back button asks before the next frame of a busy page.
      now.mockReturnValue(400);
      expect(fixture.componentInstance.isOpen()).toBe(true);
    });

    it("does not jump back when a swipe on a row turns into a drag", async () => {
      await create();
      const scroller = document.createElement("div");
      scroller.setAttribute("data-horizontal-scroll", "");
      content.append(scroller);
      const move = (type: string, x: number, y: number) => {
        const point = { identifier: 1, target: scroller, clientX: x, clientY: y };
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperties(event, {
          touches: { value: [point] }, changedTouches: { value: [point] }, timeStamp: { value: performance.now() },
        });
        scroller.dispatchEvent(event);
      };
      const now = vi.spyOn(performance, "now").mockReturnValue(100);
      fixture.componentInstance.snapTo("open");
      frame(100);
      move("touchstart", 100, 500);
      move("touchmove", 130, 498);
      // The caught snap goes on under the sideways swipe.
      frame(116);
      now.mockReturnValue(316);
      move("touchmove", 130, 465);
      const offset = Number(sheet.style.transform.match(/[\d.]+/)![0]);
      // Most of the way up by now, not back near the peek.
      expect(offset).toBeLessThan(255);
    });
  });

  it("has no half stop on a screen where it would sit below the peek", async () => {
    await create({ initialStop: "half", closedHeight: 90 }, 160);
    // The half stop of a 160px sheet would hide 72px, more than the 70px the peek hides: start closed.
    expect(sheet.style.transform).toBe("translateY(70px)");
    content.click();
    settle();
    expect(sheet.style.transform).toBe("translateY(0px)");
  });
});
