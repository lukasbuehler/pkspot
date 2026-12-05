import { Injectable, inject } from "@angular/core";
import type {
  ExportMyUserDataRequest,
  ExportMyUserDataResponse,
} from "../../db/schemas/UserDataExportSchema";
import { FunctionsAdapterService } from "./firebase/functions-adapter.service";

interface ScreenshotGlobal {
  __PKSPOT_SCREENSHOT_DATA_EXPORT__?: ExportMyUserDataResponse;
}

/**
 * Requests the signed-in person's data export (GDPR access and portability).
 * The callable enforces App Check, so native builds attach the token
 * explicitly. It works for suspended accounts too.
 */
@Injectable({ providedIn: "root" })
export class UserDataExportService {
  private readonly functions = inject(FunctionsAdapterService);

  async requestExport(): Promise<ExportMyUserDataResponse> {
    const fixture = (globalThis as ScreenshotGlobal).__PKSPOT_SCREENSHOT_DATA_EXPORT__;
    if (fixture) return fixture;
    return this.functions.callAuthenticatedAppChecked<
      ExportMyUserDataRequest,
      ExportMyUserDataResponse
    >("exportMyUserData", {});
  }
}
