import { isPlatformBrowser } from "@angular/common";
import { Injectable, PLATFORM_ID, inject } from "@angular/core";
import { readGeoRegionToken } from "../../db/utils/geo-region-token";
import {
  IsoRegion,
  normalizeIsoRegion,
} from "../../db/utils/iso-region-codes";
import { GeolocationService } from "./geolocation.service";
import { nativeAgeAssurancePlugin } from "./native-age-assurance-plugin";
import { PlatformService } from "./platform.service";

/**
 * Production and staging share one Firebase project, so both front Workers
 * sign with the same secret and native apps can always ask production.
 */
export const NATIVE_GEO_TOKEN_URL = "https://pkspot.app/api/geo-token";
const WEB_GEO_TOKEN_PATH = "/api/geo-token";
const SIGNAL_TIMEOUT_MS = 6000;
/** Coordinates leave the device rounded to about 1 km. */
const GPS_DECIMALS = 2;

/** What the native AgeAssurance plugin reports, without prompting. */
export interface NativeRegionSignals {
  platform: "android" | "ios";
  storeCountry?: string;
  ipToken?: string;
  /** Android: Play `MANDATORY_SHARING` applies to this user. */
  mandatorySharing?: boolean;
  /** iOS 26.2+: Apple says age-assurance features apply. */
  isEligibleForAgeFeatures?: boolean;
  /** iOS 26.4+: regulatory features Apple requires for this user. */
  requiredRegulatoryFeatures?: string[];
}

/** Payload for the server-side age eligibility refresh. */
export interface AgeRegionSignalsPayload {
  context: "native" | "web";
  ipToken?: string;
  storeCountry?: string;
  gps?: { lat: number; lng: number };
  platform?: {
    mandatorySharing?: boolean;
    isEligibleForAgeFeatures?: boolean;
    requiredRegulatoryFeatures?: string[];
  };
}

interface AgeRegionPlugin {
  getRegionSignals(input: { geoTokenUrl?: string }): Promise<NativeRegionSignals>;
}

const NativeAgeRegion = nativeAgeAssurancePlugin as AgeRegionPlugin;

/** Rounds a coordinate before it leaves the device. */
export function roundAgeRegionCoordinate(value: number): number {
  const factor = 10 ** GPS_DECIMALS;
  return Math.round(value * factor) / factor;
}

function withTimeout<T>(promise: Promise<T>, fallback: T): Promise<T> {
  return Promise.race([
    promise.catch(() => fallback),
    new Promise<T>((resolve) => setTimeout(() => resolve(fallback), SIGNAL_TIMEOUT_MS)),
  ]);
}

/**
 * Collects the location evidence for an age eligibility refresh. Nothing is
 * stored on the device and nothing prompts the user: GPS is read only when
 * location permission is already granted, and every source may be missing.
 * The server decides; this service only gathers.
 */
@Injectable({ providedIn: "root" })
export class AgeRegionSignalsService {
  private readonly platform = inject(PlatformService);
  private readonly geolocation = inject(GeolocationService);
  private readonly platformId = inject(PLATFORM_ID);

  async collect(): Promise<AgeRegionSignalsPayload> {
    if (!isPlatformBrowser(this.platformId)) return { context: "web" };
    const gps = withTimeout(this.coarsePosition(), undefined);
    if (this.platform.isNative()) {
      const [native, position] = await Promise.all([
        withTimeout(
          NativeAgeRegion.getRegionSignals({ geoTokenUrl: NATIVE_GEO_TOKEN_URL }),
          undefined,
        ),
        gps,
      ]);
      return {
        context: "native",
        ...(native?.ipToken ? { ipToken: native.ipToken } : {}),
        ...(native?.storeCountry ? { storeCountry: native.storeCountry } : {}),
        ...(position ? { gps: position } : {}),
        ...(native ? { platform: platformFlags(native) } : {}),
      };
    }
    const [ipToken, position] = await Promise.all([
      withTimeout(this.webIpToken(), undefined),
      gps,
    ]);
    return {
      context: "web",
      ...(ipToken ? { ipToken } : {}),
      ...(position ? { gps: position } : {}),
    };
  }

  /**
   * A fresh signed IP region for a protected action (publishing a community
   * event or session on a self-declared basis). Undefined when unavailable.
   */
  async ipToken(): Promise<string | undefined> {
    if (!isPlatformBrowser(this.platformId)) return undefined;
    if (this.platform.isNative()) {
      const native = await withTimeout(
        NativeAgeRegion.getRegionSignals({ geoTokenUrl: NATIVE_GEO_TOKEN_URL }),
        undefined,
      );
      return native?.ipToken || undefined;
    }
    return withTimeout(this.webIpToken(), undefined);
  }

  /**
   * Where the person probably lives, for the minimum account age before an
   * account exists: the app store country in the app, else the IP country.
   * Read without verifying the token; the server verifies it before it
   * decides anything. Undefined when neither is known.
   */
  async residenceRegion(): Promise<IsoRegion | undefined> {
    if (!isPlatformBrowser(this.platformId)) return undefined;
    if (this.platform.isNative()) {
      const native = await withTimeout(
        NativeAgeRegion.getRegionSignals({ geoTokenUrl: NATIVE_GEO_TOKEN_URL }),
        undefined,
      );
      const store = normalizeIsoRegion(native?.storeCountry);
      return store ? { country: store.country } : readGeoRegionToken(native?.ipToken);
    }
    return readGeoRegionToken(await withTimeout(this.webIpToken(), undefined));
  }

  /**
   * iPhone only: whether Apple says age-assurance rules apply to this user.
   * Reads Apple's flags without any system prompt and fetches nothing.
   */
  async appleAgeRulesApply(): Promise<boolean> {
    if (!isPlatformBrowser(this.platformId) || this.platform.getPlatform() !== "ios") {
      return false;
    }
    const native = await withTimeout(NativeAgeRegion.getRegionSignals({}), undefined);
    return (
      native?.isEligibleForAgeFeatures === true ||
      (native?.requiredRegulatoryFeatures?.length ?? 0) > 0
    );
  }

  /**
   * Android only: whether Google Play says age sharing is mandatory for this
   * user (an age law applies). Reads Play's flag without any system prompt.
   */
  async googleAgeSharingRequired(): Promise<boolean> {
    if (!isPlatformBrowser(this.platformId) || this.platform.getPlatform() !== "android") {
      return false;
    }
    const native = await withTimeout(NativeAgeRegion.getRegionSignals({}), undefined);
    return native?.mandatorySharing === true;
  }

  private async coarsePosition(): Promise<{ lat: number; lng: number } | undefined> {
    if (!(await this.geolocation.checkPermissions())) return undefined;
    const state =
      this.geolocation.currentLocation() ??
      (await this.geolocation.getCurrentPosition());
    if (!state) return undefined;
    return {
      lat: roundAgeRegionCoordinate(state.location.lat),
      lng: roundAgeRegionCoordinate(state.location.lng),
    };
  }

  private async webIpToken(): Promise<string | undefined> {
    const response = await fetch(WEB_GEO_TOKEN_PATH, {
      cache: "no-store",
      credentials: "omit",
    });
    if (!response.ok) return undefined;
    const body = (await response.json()) as { token?: unknown };
    return typeof body.token === "string" && body.token ? body.token : undefined;
  }
}

function platformFlags(
  native: NativeRegionSignals,
): NonNullable<AgeRegionSignalsPayload["platform"]> {
  return {
    ...(typeof native.mandatorySharing === "boolean"
      ? { mandatorySharing: native.mandatorySharing }
      : {}),
    ...(typeof native.isEligibleForAgeFeatures === "boolean"
      ? { isEligibleForAgeFeatures: native.isEligibleForAgeFeatures }
      : {}),
    ...(Array.isArray(native.requiredRegulatoryFeatures)
      ? { requiredRegulatoryFeatures: native.requiredRegulatoryFeatures.slice(0, 10) }
      : {}),
  };
}
