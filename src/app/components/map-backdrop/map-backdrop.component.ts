import { ChangeDetectionStrategy, Component, input } from "@angular/core";

/**
 * A blurred drawing over the map area while the map waits for the visitor to
 * agree. It shows no real place and holds no Google or OpenStreetMap content.
 * Decoration only: never label it as a map, and remove it before a real map
 * paints. The parent needs `position: relative`.
 */
@Component({
  selector: "app-map-backdrop",
  templateUrl: "./map-backdrop.component.html",
  styleUrl: "./map-backdrop.component.scss",
  host: { "aria-hidden": "true", "[class.visible]": "visible()" },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MapBackdropComponent {
  readonly visible = input.required<boolean>();
}
