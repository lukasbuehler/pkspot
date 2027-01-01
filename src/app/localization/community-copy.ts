import type {
  CommunityPageSchema,
  CommunityPickCategory,
  CommunitySpotDirectorySchema,
} from "../../db/schemas/CommunityPageSchema";
import { currentPlaceLocalization, communityLocationPhrase, localizedCountryName, localizedPlaceName } from "../../scripts/CommunityPlaceNames";

export interface CommunityCopyContext {
  /** Events only count while they are still to come. */
  hasUpcomingEvents?: boolean;
  /** The page of the Spot list, when it is not the community page itself. */
  directory?: Pick<CommunitySpotDirectorySchema, "page" | "page_count">;
}

/** How many kinds of places the title names besides the Spots. */
const MAX_TITLE_EXTRAS = 2;

/** Pure presentation shared by browser and SSR; no lookups or writes. */
export function communityCopy(
  page: CommunityPageSchema,
  locale: string,
  { hasUpcomingEvents = false, directory }: CommunityCopyContext = {},
) {
  const country = localizedCountryName(page.geography.countryCode, locale, page.geography.countryName || page.displayName);
  const name = localizedPlaceName(
    currentPlaceLocalization(page), page.place_name_overrides, locale,
    page.scope === "country" ? country : page.geography.localityLocalName || page.displayName,
  );
  const phrase = communityLocationPhrase(name, page.scope, page.geography.countryCode, locale, page.place_phrase_overrides);
  const heading = $localize`:@@community.seo.heading:Parkour ${phrase}:LOCATION:`;
  const qualified = page.scope === "locality" ? `${heading}, ${country}` : heading;
  const intro = communityIntro(page, phrase, locale);
  const contents = titleContents(page, hasUpcomingEvents);
  return {
    country,
    name,
    heading,
    intro,
    ...(directory && directory.page > 1
      ? {
          title: $localize`:@@community.seo.title_page:${qualified}:HEADING:: Spots, page ${directory.page}:PAGE: of ${directory.page_count}:PAGES: | PK Spot`,
          description: $localize`:@@community.directory.page_description:All parkour Spots ${phrase}:LOCATION: from A to Z, page ${directory.page}:PAGE: of ${directory.page_count}:PAGES:.`,
        }
      : {
          title: $localize`:@@community.seo.title_contents:${qualified}:HEADING:: ${contents}:CONTENTS: | PK Spot`,
          description: `${intro} ${$localize`:@@community.seo.invitation:Explore the map and connect with the local community on PK Spot.`}`,
        }),
    allSpotsHeading: $localize`:@@community.directory.all_spots:All Spots ${phrase}:LOCATION:`,
    communitiesHeading:
      page.scope === "locality"
        ? $localize`:@@community.nearby.heading:Communities nearby`
        : $localize`:@@community.directory.communities:Communities ${phrase}:LOCATION:`,
  };
}

function communityIntro(page: CommunityPageSchema, phrase: string, locale: string): string {
  const total = page.counts?.totalSpots ?? 0;
  const gyms = page.counts?.gyms ?? 0;
  const parks = page.counts?.parks ?? 0;
  const format = (count: number) => new Intl.NumberFormat(locale).format(count);
  const count = format(total);
  if (total === 1) {
    return $localize`:@@community.intro.one:There is one parkour Spot ${phrase}:LOCATION:.`;
  }
  const places = [
    ...(gyms === 1
      ? [$localize`:@@community.intro.gyms_one:1 parkour gym`]
      : gyms > 1
        ? [$localize`:@@community.intro.gyms:${format(gyms)}:COUNT: parkour gyms`]
        : []),
    ...(parks === 1
      ? [$localize`:@@community.intro.parks_one:1 parkour park`]
      : parks > 1
        ? [$localize`:@@community.intro.parks:${format(parks)}:COUNT: parkour parks`]
        : []),
  ];
  const list = new Intl.ListFormat(locale).format(places);
  return list
    ? $localize`:@@community.intro.including:There are ${count}:COUNT: parkour Spots ${phrase}:LOCATION:, including ${list}:PLACES:.`
    : $localize`:@@community.intro.many:There are ${count}:COUNT: parkour Spots ${phrase}:LOCATION:.`;
}

/** Names only what the place really has, for example "Spots, gyms, events". */
function titleContents(page: CommunityPageSchema, hasUpcomingEvents: boolean): string {
  const extras = [
    ...(page.counts?.gyms ? [$localize`:@@community.seo.contents.gyms:gyms`] : []),
    ...(hasUpcomingEvents ? [$localize`:@@community.seo.contents.events:events`] : []),
    ...(page.counts?.parks ? [$localize`:@@community.seo.contents.parks:parks`] : []),
  ];
  return [
    $localize`:@@community.seo.contents.spots:Spots`,
    ...extras.slice(0, MAX_TITLE_EXTRAS),
  ].join(", ");
}

export function communityPickTitle(category: CommunityPickCategory): string {
  switch (category) {
    case "standout": return $localize`:@@community.picks.standout:Standout Spots`;
    case "parkour": return $localize`:@@community.picks.parkour:Parkour parks`;
    case "dry": return $localize`:@@community.picks.dry:Dry training Spots`;
    case "night": return $localize`:@@community.picks.night:Spots for evening training`;
    case "summer": return $localize`:@@community.picks.summer:Spots for summer training`;
    case "fallback": return $localize`:@@community.picks.fallback:Explore Spots`;
  }
}
