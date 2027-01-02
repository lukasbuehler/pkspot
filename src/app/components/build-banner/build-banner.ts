/** What the banner of a build that is not released says. Null for the real website and apps. */
export interface BuildBanner {
  title: string;
  message: string;
}

/**
 * Names of the environments that only the team opens. Not "CI" and "Default":
 * tests and screenshots show the app as visitors see it.
 */
const TEAM_BUILD = /^(Staging|Emulators|(iOS |Android )?Development)$/;

export function buildBanner(
  name: string,
  usesEmulators: boolean,
): BuildBanner | null {
  if (!TEAM_BUILD.test(name)) return null;
  return {
    title: name === "Staging" ? "Staging, not released" : `${name} build`,
    message: usesEmulators ? "Test data only." : "Real data: changes are live.",
  };
}
