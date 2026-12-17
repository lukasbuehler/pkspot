import { Release, ReleaseHero, ReleaseNote, ReleasePlatform, ReleaseTier, releaseTier, visibleHeroIcons } from "./release-notes";
import { RELEASE_NAMES, ReleaseHighlight, releaseHighlights } from "./release-highlights";

/** What the release pages render for one release, prepared once. */
export interface ReleaseView {
  release: Release;
  tier: ReleaseTier;
  /** The banner with only the icons its tier shows. */
  hero: ReleaseHero;
  /** The translated name, the release's title: people care about it more than the number. */
  name: string;
  /** "PK Spot 1.2" or "PK Spot 1.1.0 and 1.1.1", shown below the name. */
  versionText: string;
  /** Translated "Only on Web" line; null when the release reached every platform. */
  platformsText: string | null;
  highlights: readonly ReleaseHighlight[];
  notes: readonly ReleaseNoteView[];
}

/** A bullet with its nested bullets (empty for most notes). */
export interface ReleaseNoteView {
  text: string;
  items: readonly string[];
}

const PLATFORM_NAMES: Record<ReleasePlatform, string> = {
  web: "Web",
  ios: "iOS",
  android: "Android",
};

export function releaseView(release: Release): ReleaseView {
  const platforms = release.platforms?.map((platform) => PLATFORM_NAMES[platform]).join(", ");
  return {
    release,
    tier: releaseTier(release),
    hero: { icons: visibleHeroIcons(release), centerpiece: release.hero.centerpiece },
    name: RELEASE_NAMES[release.version] ?? release.name,
    versionText: release.versions
      ? $localize`:@@releases.versionPair:PK Spot ${release.versions[0]}:first: and ${release.versions[1]}:second:`
      : `PK Spot ${release.version}`,
    platformsText: platforms ? $localize`:@@releases.platformsOnly:Only on ${platforms}:platforms:` : null,
    highlights: releaseHighlights(release.version),
    notes: release.notes.map(noteView),
  };
}

function noteView(note: ReleaseNote): ReleaseNoteView {
  return typeof note === "string" ? { text: note, items: [] } : note;
}
