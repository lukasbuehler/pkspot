import {
  afterNextRender,
  computed,
  Injectable,
  LOCALE_ID,
  inject,
  signal,
} from "@angular/core";
import { Capacitor, registerPlugin } from "@capacitor/core";
import { AppSettingsService } from "./app-settings.service";

export type HourCycle = "h11" | "h12" | "h23" | "h24";

interface NativeDateTimePreferences {
  locale: string;
  hourCycle: HourCycle;
}

export interface DateTimePreferencesPlugin {
  getPreferences(): Promise<NativeDateTimePreferences>;
  setPreferredLocale(options: { locale: string }): Promise<void>;
}

type LocaleWithTimeZones = Intl.Locale & {
  readonly timeZones?: readonly string[];
  getTimeZones?: () => readonly string[];
};

type LocaleWithWeekInfo = Intl.Locale & {
  readonly weekInfo?: { firstDay: number };
  getWeekInfo?: () => { firstDay: number };
};

/** Days as `Date.getDay()` counts them; a few regions start on Saturday. */
export type WeekStart = 0 | 1 | 6;

/** What the server renders: it does not know the visitor's region. */
const DEFAULT_WEEK_START: WeekStart = 1;

export const nativeDateTimePreferences =
  registerPlugin<DateTimePreferencesPlugin>("DateTimePreferences");

export type SystemDateFormat =
  | "short"
  | "medium"
  /** A date with minutes but no seconds, e.g. "12.08.2026, 18:00". */
  | "mediumDateShortTime"
  | "shortTime"
  | "shortDate"
  | "mediumDate"
  | "longDate";

export interface ResolvedDateTimePreferences {
  readonly locale: string;
  readonly hourCycle: HourCycle;
}

@Injectable({ providedIn: "root" })
export class DateTimeFormatService {
  private readonly uiLocale = inject(LOCALE_ID);
  private readonly appSettings = inject(AppSettingsService);
  private readonly detectedPreferences = signal<ResolvedDateTimePreferences>(
    this.browserPreferences(),
  );

  readonly preferences = computed(() => {
    const detected = this.detectedPreferences();
    const preference = this.appSettings.timeFormat();
    return {
      ...detected,
      hourCycle:
        preference === "12-hour"
          ? "h12"
          : preference === "24-hour"
            ? "h23"
            : detected.hourCycle,
    } satisfies ResolvedDateTimePreferences;
  });

  private readonly rendered = signal(Capacitor.isNativePlatform());

  /**
   * The first day of the week for every calendar and weekly total. It stays
   * at the server's default until the first render, so that a calendar rendered
   * on the server hydrates with the same days.
   */
  readonly weekStart = computed<WeekStart>(() => {
    if (!this.rendered()) return DEFAULT_WEEK_START;
    switch (this.appSettings.weekStart()) {
      case "monday":
        return 1;
      case "sunday":
        return 0;
      default:
        return resolveWeekStart(
          this.preferences().locale,
          Intl.DateTimeFormat().resolvedOptions().timeZone,
        );
    }
  });

  constructor() {
    afterNextRender(() => this.rendered.set(true));
  }

  async initialize(): Promise<void> {
    if (!Capacitor.isNativePlatform()) return;

    try {
      const preferences = await nativeDateTimePreferences.getPreferences();
      this.detectedPreferences.set({
        ...preferences,
        locale: regionalizeLocale(this.uiLocale, preferences.locale),
      });
    } catch (error) {
      console.warn(
        "Could not read the native date and time preferences; using the web fallback.",
        error,
      );
    }
  }

  format(
    value: Date | number | string,
    options: Intl.DateTimeFormatOptions,
  ): string {
    return createDateTimeFormatter(this.preferences(), options).format(
      toDateTimeValue(value),
    );
  }

  formatPreset(value: Date | number | string, format: SystemDateFormat): string {
    return this.format(value, presetOptions(format));
  }

  formatter(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
    return createDateTimeFormatter(this.preferences(), options);
  }

  formatDateRange(
    start: Date,
    end: Date,
    dateStyle: "short" | "long" = "short",
    timeZone?: string,
  ): string {
    return this.formatter({ dateStyle, timeZone }).formatRange(start, end);
  }

  private browserPreferences(): ResolvedDateTimePreferences {
    const runtimeLocale =
      typeof navigator === "undefined" ? this.uiLocale : navigator.language;
    const locale = regionalizeLocale(this.uiLocale, runtimeLocale);
    // On native platforms `initialize()` replaces this immediately with the OS
    // preference; avoid the synchronous CLDR territory scan during startup.
    if (Capacitor.isNativePlatform()) {
      return { locale, hourCycle: resolveLocaleHourCycle(locale) };
    }
    // A browser's default formatter may expose an OS-level hour-cycle
    // override even when the language tag itself defaults differently.
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const hourCycle = resolveHourCycle(locale, timeZone);
    return { locale, hourCycle };
  }
}

export function regionalizeLocale(uiLocale: string, systemLocale: string): string {
  try {
    const ui = new Intl.Locale(uiLocale);
    if (ui.region) return ui.toString();

    const system = new Intl.Locale(systemLocale).maximize();
    return new Intl.Locale(ui.language, {
      region: system.region,
      calendar: system.calendar,
      hourCycle: system.hourCycle,
      numberingSystem: system.numberingSystem,
    }).toString();
  } catch {
    return uiLocale;
  }
}

export function createDateTimeFormatter(
  preferences: ResolvedDateTimePreferences,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(
    preferences.locale,
    includesTime(options)
      ? { ...options, hourCycle: preferences.hourCycle }
      : options,
  );
}

export function resolveHourCycle(
  locale?: string,
  timeZone?: string,
  systemHourCycle = resolveLocaleHourCycle(),
): HourCycle {
  const explicitHourCycle = localeHourCycle(locale);
  if (explicitHourCycle) return explicitHourCycle;

  if (systemHourCycle === "h23" || systemHourCycle === "h24") {
    return systemHourCycle;
  }

  const region = inferRegionFromTimeZone(timeZone);
  if (!region) return systemHourCycle;

  const regionalHourCycle = resolveLocaleHourCycle(
    localeWithRegion(locale, region),
  );
  return regionalHourCycle === "h23" || regionalHourCycle === "h24"
    ? regionalHourCycle
    : systemHourCycle;
}

/**
 * Many people outside the USA browse in plain "en-US". As for the hour cycle,
 * the time zone's region decides when the language alone suggests Sunday.
 */
export function resolveWeekStart(locale: string, timeZone?: string): WeekStart {
  const weekStart = localeWeekStart(locale);
  if (weekStart === DEFAULT_WEEK_START) return weekStart;

  const region = inferRegionFromTimeZone(timeZone);
  return region ? localeWeekStart(localeWithRegion(locale, region)) : weekStart;
}

function localeWeekStart(locale: string): WeekStart {
  try {
    const info = new Intl.Locale(locale) as LocaleWithWeekInfo;
    const firstDay = (info.getWeekInfo?.() ?? info.weekInfo)?.firstDay;
    if (firstDay === 7) return 0;
    if (firstDay === 6) return 6;
  } catch {
    // Fall through to the common default.
  }
  return DEFAULT_WEEK_START;
}

export function inferRegionFromTimeZone(
  timeZone?: string,
): string | undefined {
  if (!timeZone || !supportsLocaleTimeZones) return undefined;

  const canonicalTimeZone = canonicalizeTimeZone(timeZone);
  if (timeZoneRegionCache.has(canonicalTimeZone)) {
    return timeZoneRegionCache.get(canonicalTimeZone) ?? undefined;
  }

  for (const region of TIME_ZONE_REGIONS) {
    if (timeZonesForRegion(region)?.includes(canonicalTimeZone)) {
      timeZoneRegionCache.set(canonicalTimeZone, region);
      return region;
    }
  }

  timeZoneRegionCache.set(canonicalTimeZone, null);
  return undefined;
}

function resolveLocaleHourCycle(locale?: string): HourCycle {
  return (
    new Intl.DateTimeFormat(locale, {
      hour: "numeric",
    }).resolvedOptions().hourCycle ?? "h23"
  );
}

function localeHourCycle(locale?: string): HourCycle | undefined {
  if (!locale) return undefined;

  try {
    const hourCycle = new Intl.Locale(locale).hourCycle;
    return isHourCycle(hourCycle) ? hourCycle : undefined;
  } catch {
    return undefined;
  }
}

function isHourCycle(value: string | undefined): value is HourCycle {
  return (
    value === "h11" ||
    value === "h12" ||
    value === "h23" ||
    value === "h24"
  );
}

function localeWithRegion(locale: string | undefined, region: string): string {
  try {
    const base = new Intl.Locale(locale ?? "und");
    return new Intl.Locale(base.baseName, { region }).toString();
  } catch {
    return `und-${region}`;
  }
}

function canonicalizeTimeZone(timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en", { timeZone }).resolvedOptions()
      .timeZone;
  } catch {
    return timeZone;
  }
}

function timeZonesForRegion(region: string): readonly string[] | undefined {
  try {
    const locale = new Intl.Locale(`und-${region}`) as LocaleWithTimeZones;
    return locale.getTimeZones?.() ?? locale.timeZones;
  } catch {
    return undefined;
  }
}

const timeZoneRegionCache = new Map<string, string | null>();
const supportsLocaleTimeZones = (() => {
  const locale = new Intl.Locale("und-US") as LocaleWithTimeZones;
  return (
    typeof locale.getTimeZones === "function" || Array.isArray(locale.timeZones)
  );
})();

// ISO regions to which IANA assigns at least one time zone. This is only the
// candidate territory list; hour-cycle rules come from the runtime's CLDR data.
const TIME_ZONE_REGIONS =
  "AD,AE,AF,AG,AI,AL,AM,AO,AQ,AR,AS,AT,AU,AW,AX,AZ,BA,BB,BD,BE,BF,BG,BH,BI,BJ,BL,BM,BN,BO,BQ,BR,BS,BT,BW,BY,BZ,CA,CC,CD,CF,CG,CH,CI,CK,CL,CM,CN,CO,CR,CU,CV,CW,CX,CY,CZ,DE,DJ,DK,DM,DO,DZ,EC,EE,EG,EH,ER,ES,ET,FI,FJ,FK,FM,FO,FR,GA,GB,GD,GE,GF,GG,GH,GI,GL,GM,GN,GP,GQ,GR,GS,GT,GU,GW,GY,HK,HN,HR,HT,HU,ID,IE,IL,IM,IN,IO,IQ,IR,IS,IT,JE,JM,JO,JP,KE,KG,KH,KI,KM,KN,KP,KR,KW,KY,KZ,LA,LB,LC,LI,LK,LR,LS,LT,LU,LV,LY,MA,MC,MD,ME,MF,MG,MH,MK,ML,MM,MN,MO,MP,MQ,MR,MS,MT,MU,MV,MW,MX,MY,MZ,NA,NC,NE,NF,NG,NI,NL,NO,NP,NR,NU,NZ,OM,PA,PE,PF,PG,PH,PK,PL,PM,PN,PR,PS,PT,PW,PY,QA,RE,RO,RS,RU,RW,SA,SB,SC,SD,SE,SG,SH,SI,SJ,SK,SL,SM,SN,SO,SR,SS,ST,SV,SX,SY,SZ,TC,TD,TF,TG,TH,TJ,TK,TL,TM,TN,TO,TR,TT,TV,TW,TZ,UA,UG,UM,US,UY,UZ,VA,VC,VE,VG,VI,VN,VU,WF,WS,YE,YT,ZA,ZM,ZW".split(
    ",",
  );

function includesTime(options: Intl.DateTimeFormatOptions): boolean {
  return Boolean(
    options.timeStyle ||
      options.hour ||
      options.minute ||
      options.second ||
      options.fractionalSecondDigits,
  );
}

function toDateTimeValue(value: Date | number | string): Date | number {
  return typeof value === "string" ? new Date(value) : value;
}

function presetOptions(format: SystemDateFormat): Intl.DateTimeFormatOptions {
  switch (format) {
    case "short":
      return { dateStyle: "short", timeStyle: "short" };
    case "medium":
      return { dateStyle: "medium", timeStyle: "medium" };
    case "mediumDateShortTime":
      return { dateStyle: "medium", timeStyle: "short" };
    case "shortTime":
      return { timeStyle: "short" };
    case "shortDate":
      return { dateStyle: "short" };
    case "mediumDate":
      return { dateStyle: "medium" };
    case "longDate":
      return { dateStyle: "long" };
  }
}
