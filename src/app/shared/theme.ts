/** What the person chose. "system" follows the device, and is the default. */
export type ThemePreference = "system" | "light" | "dark";
/** What the page shows. */
export type Theme = "light" | "dark";

export const THEME_PREFERENCES: readonly ThemePreference[] = ["system", "light", "dark"];

/**
 * The browser and status bar colour of each theme: Material's
 * `surface-container`, the colour of the navigation next to it. The script in
 * index.html uses the same values before Angular starts.
 */
export const THEME_CHROME_COLORS: Readonly<Record<Theme, string>> = {
  dark: "#1f1f23",
  light: "#f0edf1",
};

export function isThemePreference(value: unknown): value is ThemePreference {
  return THEME_PREFERENCES.includes(value as ThemePreference);
}

export function resolveTheme(preference: ThemePreference, systemIsLight: boolean): Theme {
  if (preference === "system") return systemIsLight ? "light" : "dark";
  return preference;
}

/**
 * The theme a website asks for when it embeds PK Spot: `?theme=light` or
 * `?theme=dark` on the frame's address, for sites that have only one theme.
 * Without it a frame follows the visitor's device. A frame never uses the
 * visitor's own PK Spot setting.
 */
export function framedThemePreference(search: string): ThemePreference {
  const requested = new URLSearchParams(search).get("theme");
  return requested === "light" || requested === "dark" ? requested : "system";
}
