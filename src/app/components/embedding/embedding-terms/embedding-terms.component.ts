import { ChangeDetectionStrategy, Component } from "@angular/core";

/**
 * The Embedding Terms, written once and shown in two places: section 17 of
 * the Terms of Service and the embed page, where a website owner accepts them
 * before the code appears. English only, like the Terms of Service.
 *
 * Google's Maps Platform terms (3.2.2(a)(ii)) ask us to require this notice
 * in the terms of service of every website that embeds the map.
 */
@Component({
  selector: "app-embedding-terms",
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./embedding-terms.component.html",
})
export class EmbeddingTermsComponent {}
