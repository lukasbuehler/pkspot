import { ChangeDetectionStrategy, Component } from "@angular/core";

/**
 * Credits for the open data in PK Spot. The licences prescribe much of the
 * wording, so the page is in English only, like the legal pages. Keep it in
 * step with the notice in geo/build/build.py.
 */
@Component({
  selector: "app-data-sources",
  templateUrl: "./data-sources.component.html",
  styleUrl: "./data-sources.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DataSourcesComponent {}
