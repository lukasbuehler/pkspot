import {
  AfterViewInit,
  Directive,
  ElementRef,
  inject,
  input,
  OnChanges,
  OnDestroy,
} from "@angular/core";
import autoAnimate, { type AnimationController } from "@formkit/auto-animate";

@Directive({
  selector: "[appAutoAnimate]",
})
export class AutoAnimateDirective implements AfterViewInit, OnChanges, OnDestroy {
  private el = inject(ElementRef);
  private controller: AnimationController | null = null;
  private viewReady = false;

  options = input<any>(undefined); // Optional customization
  appAutoAnimate = input<boolean>(true); // Enabled state

  ngAfterViewInit(): void {
    this.viewReady = true;
    this.updateState();
  }

  ngOnChanges(): void {
    this.updateState();
  }

  ngOnDestroy(): void {
    this.controller?.destroy?.();
    this.controller = null;
  }

  // Attach only while enabled. A disabled controller keeps its mutation,
  // resize and per-child intersection observers, which measure every child
  // whenever the list changes (for example on each map move under a peeking
  // sheet). Destroying it removes that work; re-enabling attaches again.
  private updateState() {
    if (!this.viewReady) return;
    if (this.appAutoAnimate()) {
      this.controller ??= autoAnimate(this.el.nativeElement, this.options());
      this.controller.enable();
    } else if (this.controller) {
      this.controller.destroy?.();
      this.controller = null;
    }
  }
}
