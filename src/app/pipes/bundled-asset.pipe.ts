import { Pipe, PipeTransform, inject } from "@angular/core";
import { AssetUrlService } from "../services/asset-url.service";

/**
 * Turns an image path stored in Firestore, such as `assets/logos/spka.png`,
 * into one that loads. The mobile apps keep bundled assets only once, in the
 * English folder, so the plain path fails in every other language. Display
 * only: never write the result back.
 */
@Pipe({ name: "bundledAsset" })
export class BundledAssetPipe implements PipeTransform {
  private readonly _assetUrls = inject(AssetUrlService);

  transform(url: string | null | undefined): string | null {
    return this._assetUrls.resolveBundledAssetUrl(url ?? undefined) ?? null;
  }
}
