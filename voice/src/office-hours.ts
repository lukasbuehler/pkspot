/**
 * Timezone-aware office hours evaluation (continuous daily window, no lunch break).
 *
 * Uses Intl.DateTimeFormat so daylight saving transitions (e.g. CET <-> CEST
 * in Europe/Zurich) are handled automatically without external dependencies.
 */

export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

const WEEKDAY_ORDER: readonly Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const WEEKDAY_SET = new Set<string>(WEEKDAY_ORDER);

const DE_DAYS: Readonly<Record<Weekday, string>> = {
  mon: "Montag",
  tue: "Dienstag",
  wed: "Mittwoch",
  thu: "Donnerstag",
  fri: "Freitag",
  sat: "Samstag",
  sun: "Sonntag",
};

const EN_DAYS: Readonly<Record<Weekday, string>> = {
  mon: "Monday",
  tue: "Tuesday",
  wed: "Wednesday",
  thu: "Thursday",
  fri: "Friday",
  sat: "Saturday",
  sun: "Sunday",
};

const DEFAULT_TIMEZONE = "Europe/Zurich";
const DEFAULT_DAYS = "mon,tue,wed,thu,fri";
const DEFAULT_START = "09:00";
const DEFAULT_END = "18:00";

export interface OfficeHoursEnv {
  OFFICE_HOURS_ENABLED?: string;
  OFFICE_HOURS_TIMEZONE?: string;
  OFFICE_HOURS_DAYS?: string;
  OFFICE_HOURS_START?: string;
  OFFICE_HOURS_END?: string;
}

export interface OfficeHoursConfig {
  enabled: boolean;
  timeZone: string;
  days: readonly Weekday[];
  startMinutes: number;
  endMinutes: number;
  startLabel: string;
  endLabel: string;
}

function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

function parseClockMinutes(raw: string, allow2400: boolean): { minutes: number; label: string } | null {
  const match = /^(\d{2}):(\d{2})$/.exec(raw.trim());
  if (!match) return null;
  const hour = Number.parseInt(match[1] ?? "", 10);
  const minute = Number.parseInt(match[2] ?? "", 10);
  if (minute < 0 || minute > 59) return null;
  if (hour === 24 && minute === 0 && allow2400) {
    return { minutes: 24 * 60, label: "24:00" };
  }
  if (hour < 0 || hour > 23) return null;
  return { minutes: hour * 60 + minute, label: `${match[1]}:${match[2]}` };
}

function parseDays(raw: string): Weekday[] | null {
  const tokens = raw
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  if (tokens.length === 0) return null;
  const unique = new Set<Weekday>();
  for (const token of tokens) {
    if (!WEEKDAY_SET.has(token)) return null;
    unique.add(token as Weekday);
  }
  return WEEKDAY_ORDER.filter((day) => unique.has(day));
}

/**
 * Parses and validates office-hours env vars. Returns null if any configured
 * value is malformed so /health and webhooks fail closed (503).
 */
export function parseOfficeHoursConfig(env: OfficeHoursEnv): OfficeHoursConfig | null {
  const enabledRaw = env.OFFICE_HOURS_ENABLED?.trim().toLowerCase();
  if (enabledRaw && enabledRaw !== "true" && enabledRaw !== "false") {
    return null;
  }
  const enabled = enabledRaw !== "false";

  const timeZone = env.OFFICE_HOURS_TIMEZONE?.trim() || DEFAULT_TIMEZONE;
  if (!isValidTimeZone(timeZone)) return null;

  const days = parseDays(env.OFFICE_HOURS_DAYS?.trim() || DEFAULT_DAYS);
  if (!days) return null;

  const start = parseClockMinutes(env.OFFICE_HOURS_START?.trim() || DEFAULT_START, false);
  const end = parseClockMinutes(env.OFFICE_HOURS_END?.trim() || DEFAULT_END, true);
  if (!start || !end || end.minutes <= start.minutes) return null;

  return {
    enabled,
    timeZone,
    days,
    startMinutes: start.minutes,
    endMinutes: end.minutes,
    startLabel: start.label,
    endLabel: end.label,
  };
}

/**
 * Returns true when `now` falls inside the configured continuous office-hours
 * window [start, end) on an enabled weekday, or when office hours are disabled.
 */
export function isWithinOfficeHours(config: OfficeHoursConfig, now: Date = new Date()): boolean {
  if (!config.enabled) return true;

  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: config.timeZone,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts = formatter.formatToParts(now);
  const weekdayPart = parts.find((p) => p.type === "weekday")?.value.toLowerCase().slice(0, 3);
  const hourPart = parts.find((p) => p.type === "hour")?.value;
  const minutePart = parts.find((p) => p.type === "minute")?.value;

  if (!weekdayPart || !WEEKDAY_SET.has(weekdayPart) || !hourPart || !minutePart) {
    return false;
  }
  const day = weekdayPart as Weekday;
  if (!config.days.includes(day)) return false;

  const hour = Number.parseInt(hourPart, 10) % 24;
  const minute = Number.parseInt(minutePart, 10);
  const currentMinutes = hour * 60 + minute;
  return currentMinutes >= config.startMinutes && currentMinutes < config.endMinutes;
}

function isContiguous(days: readonly Weekday[]): boolean {
  if (days.length < 2) return false;
  for (let i = 1; i < days.length; i += 1) {
    const prev = WEEKDAY_ORDER.indexOf(days[i - 1]!);
    const curr = WEEKDAY_ORDER.indexOf(days[i]!);
    if (curr !== prev + 1) return false;
  }
  return true;
}

function formatDayList(
  days: readonly Weekday[],
  labels: Readonly<Record<Weekday, string>>,
  everyDay: string,
  rangeJoiner: string,
  lastJoiner: string,
): string {
  if (days.length === 7) return everyDay;
  if (days.length >= 3 && isContiguous(days)) {
    return `${labels[days[0]!]} ${rangeJoiner} ${labels[days[days.length - 1]!]}`;
  }
  if (days.length === 1) return labels[days[0]!];
  const mapped = days.map((d) => labels[d]);
  return `${mapped.slice(0, -1).join(", ")} ${lastJoiner} ${mapped[mapped.length - 1]}`;
}

export function formatOfficeHoursDe(config: OfficeHoursConfig): string {
  const days = formatDayList(config.days, DE_DAYS, "täglich", "bis", "und");
  const tzNote = config.timeZone === "Europe/Zurich" ? " Schweizer Zeit" : "";
  return `${days} von ${config.startLabel} bis ${config.endLabel} Uhr${tzNote}`;
}

export function formatOfficeHoursEn(config: OfficeHoursConfig): string {
  const days = formatDayList(config.days, EN_DAYS, "every day", "to", "and");
  const tzNote = config.timeZone === "Europe/Zurich" ? " Swiss time" : "";
  return `${days} from ${config.startLabel} to ${config.endLabel}${tzNote}`;
}
