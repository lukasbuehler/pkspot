import { DestroyRef, Injectable, PLATFORM_ID, computed, inject, signal } from "@angular/core";
import { isPlatformBrowser } from "@angular/common";
import { GeolocationService } from "./geolocation.service";

export type LocationAccessMode = "off" | "on" | "temporary";

type StoredLocationAccess = {
  mode?: unknown;
  temporaryUntilMs?: unknown;
  country?: unknown;
};

/** The country of a position, without the position. */
export interface LastCountry {
  /** Uppercase ISO code. */
  code: string;
  atMs: number;
}

@Injectable({ providedIn: "root" })
export class LocationAccessService {
  private static readonly STORAGE_KEY = "pkspot_location_access";
  private static readonly TEMPORARY_DURATION_MS = 5 * 60 * 1_000;

  private readonly platformId = inject(PLATFORM_ID);
  private readonly geolocation = inject(GeolocationService);
  private readonly modeState = signal<LocationAccessMode>("off");
  private readonly temporaryUntilState = signal<number | null>(null);
  private readonly lastCountryState = signal<LastCountry | null>(null);
  private expiryTimer: ReturnType<typeof setTimeout> | undefined;

  readonly mode = this.modeState.asReadonly();
  /** The last known country. Forgotten as soon as location access ends. */
  readonly lastCountry = this.lastCountryState.asReadonly();
  readonly enabled = computed(() => {
    if (this.modeState() === "on") return true;
    const temporaryUntil = this.temporaryUntilState();
    return this.modeState() === "temporary" &&
      temporaryUntil !== null && temporaryUntil > Date.now();
  });

  constructor() {
    this.restore();
    if (isPlatformBrowser(this.platformId)) {
      // Switching location off in one tab switches it off in all of them.
      const onStorage = ({ key }: StorageEvent) => {
        if (key !== null && key !== LocationAccessService.STORAGE_KEY) return;
        const mode = this.storedMode();
        if (this.enabled() && mode !== "on" && mode !== "temporary") void this.revoke();
      };
      window.addEventListener("storage", onStorage);
      inject(DestroyRef).onDestroy(() =>
        window.removeEventListener("storage", onStorage),
      );
    }
  }

  async enablePersistent(): Promise<void> {
    this.modeState.set("on");
    this.temporaryUntilState.set(null);
    this.persist();
    await this.geolocation.startWatching();
  }

  async enableTemporarily(): Promise<void> {
    const temporaryUntil = Date.now() + LocationAccessService.TEMPORARY_DURATION_MS;
    this.modeState.set("temporary");
    this.temporaryUntilState.set(temporaryUntil);
    this.scheduleExpiry(temporaryUntil);
    this.persist();
    await this.geolocation.startWatching();
  }

  async disable(): Promise<void> {
    const stopped = this.revoke();
    this.persist();
    await stopped;
  }

  private revoke(): Promise<void> {
    this.modeState.set("off");
    this.temporaryUntilState.set(null);
    this.lastCountryState.set(null);
    this.clearExpiryTimer();
    return this.geolocation.stopWatching();
  }

  /** Keeps the country on this device while location access is on. */
  rememberCountry(code: string): void {
    if (!this.enabled()) return;
    const lasting = this.modeState() === "on";
    // Access may have been switched off in another tab since. That decision is
    // newer than what this tab knows, so it must not be overwritten.
    if (lasting && this.storedMode() !== "on") return;
    this.lastCountryState.set({ code, atMs: Date.now() });
    // Access for five minutes leaves nothing behind.
    if (lasting) this.persist();
  }

  private storedMode(): unknown {
    try {
      const stored = localStorage.getItem(LocationAccessService.STORAGE_KEY);
      return stored && (JSON.parse(stored) as StoredLocationAccess).mode;
    } catch {
      return null;
    }
  }

  async startWatchingIfEnabled(
    { requestPermission = false }: { requestPermission?: boolean } = {},
  ): Promise<boolean> {
    if (!this.enabled()) return false;
    // A saved app preference is not a current browser/OS permission grant.
    // Startup must never open a permission prompt after a grant expires.
    if (!requestPermission && !(await this.geolocation.checkPermissions())) return false;
    if (!this.enabled()) return false;
    await this.geolocation.startWatching();
    return true;
  }

  private restore(): void {
    if (!isPlatformBrowser(this.platformId)) return;
    try {
      const stored = localStorage.getItem(LocationAccessService.STORAGE_KEY);
      if (!stored) return;
      const parsed = JSON.parse(stored) as StoredLocationAccess;
      if (parsed.mode === "on") {
        this.modeState.set("on");
        this.lastCountryState.set(readLastCountry(parsed.country));
        return;
      }
      if (
        parsed.mode === "temporary" &&
        typeof parsed.temporaryUntilMs === "number" &&
        parsed.temporaryUntilMs > Date.now()
      ) {
        this.modeState.set("temporary");
        this.temporaryUntilState.set(parsed.temporaryUntilMs);
        this.scheduleExpiry(parsed.temporaryUntilMs);
      }
    } catch {
      localStorage.removeItem(LocationAccessService.STORAGE_KEY);
    }
  }

  private persist(): void {
    if (!isPlatformBrowser(this.platformId)) return;
    try {
      localStorage.setItem(
        LocationAccessService.STORAGE_KEY,
        JSON.stringify({
          mode: this.modeState(),
          ...(this.temporaryUntilState() !== null
            ? { temporaryUntilMs: this.temporaryUntilState() }
            : {}),
          ...(this.modeState() === "on" && this.lastCountryState()
            ? { country: this.lastCountryState() }
            : {}),
        }),
      );
    } catch {
      // The preference is optional; location remains off after a storage failure.
    }
  }

  private scheduleExpiry(temporaryUntil: number): void {
    this.clearExpiryTimer();
    this.expiryTimer = setTimeout(() => {
      void this.disable();
    }, Math.max(0, temporaryUntil - Date.now()));
  }

  private clearExpiryTimer(): void {
    if (this.expiryTimer !== undefined) {
      clearTimeout(this.expiryTimer);
      this.expiryTimer = undefined;
    }
  }
}

function readLastCountry(value: unknown): LastCountry | null {
  const { code, atMs } = (value ?? {}) as Partial<LastCountry>;
  return typeof code === "string" && /^[A-Z]{2}$/u.test(code) && typeof atMs === "number"
    ? { code, atMs }
    : null;
}
