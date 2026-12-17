import { ChangeDetectionStrategy, Component, inject } from "@angular/core";
import { MatExpansionModule } from "@angular/material/expansion";
import { MetaTagService } from "../../services/meta-tag.service";
import { PlatformService } from "../../services/platform.service";
import { RELEASES } from "../../releases/release-notes";
import { ReleaseView, releaseView } from "../../releases/release-view";
import { ReleaseCardComponent } from "../release-card/release-card.component";

/** One card, or on the apps a collapsed run of web-only patches. */
export type ReleaseListEntry =
  | { kind: "release"; view: ReleaseView }
  | { kind: "web-updates"; views: readonly ReleaseView[] };

/**
 * Web-only patches never reached the installed apps on their own: the next
 * app release brings their changes and lists them in its notes. In the apps,
 * each run of them folds into one collapsed row so the app releases stand out.
 */
export function releaseListEntries(views: readonly ReleaseView[], native: boolean): ReleaseListEntry[] {
  if (!native) return views.map((view) => ({ kind: "release", view }));
  const entries: ReleaseListEntry[] = [];
  for (const view of views) {
    const last = entries.at(-1);
    if (view.tier !== "web") entries.push({ kind: "release", view });
    else if (last?.kind === "web-updates") entries[entries.length - 1] = { kind: "web-updates", views: [...last.views, view] };
    else entries.push({ kind: "web-updates", views: [view] });
  }
  return entries;
}

/**
 * `/releases`: every PK Spot release, newest first, as cards with the
 * release's banner and highlights. The full notes are on each release page.
 */
@Component({
  selector: "app-releases-page",
  imports: [MatExpansionModule, ReleaseCardComponent],
  templateUrl: "./releases-page.component.html",
  styleUrl: "./releases-page.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ReleasesPageComponent {
  protected readonly entries = releaseListEntries(RELEASES.map(releaseView), inject(PlatformService).isNative());

  constructor() {
    inject(MetaTagService).setStaticPageMetaTags(
      $localize`:@@releases.meta.title:What's new`,
      $localize`:@@releases.meta.description:Release notes for every PK Spot update: new features, improvements and bug fixes on the web, iOS and Android.`,
      undefined,
      "/releases",
    );
  }
}
