import { PLATFORM_ID } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { MatDialog } from "@angular/material/dialog";
import { MatSnackBar } from "@angular/material/snack-bar";
import { of } from "rxjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_LINKS } from "../shared/app-links";
import {
  AppUpdateService,
  UPDATE_NOTICED_KEY,
  UPDATE_PROMPTED_KEY,
  UPDATE_REQUIRED_BELOW_KEY,
} from "./app-update.service";
import { FirestoreAdapterService } from "./firebase/firestore-adapter.service";
import { PlatformService } from "./platform.service";

const native = vi.hoisted(() => ({
  getUpdateInfo: vi.fn(),
  startImmediateUpdate: vi.fn(),
  openStoreListing: vi.fn(),
  getInfo: vi.fn(),
  addListener: vi.fn(),
}));

vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" },
  registerPlugin: () => ({
    getUpdateInfo: native.getUpdateInfo,
    startImmediateUpdate: native.startImmediateUpdate,
    openStoreListing: native.openStoreListing,
  }),
}));

vi.mock("@capacitor/app", () => ({
  App: { getInfo: native.getInfo, addListener: native.addListener },
}));

describe("AppUpdateService", () => {
  let platform: "android" | "ios" | "web";
  const getDocument = vi.fn();
  const openDialog = vi.fn();
  const openSnackBar = vi.fn();

  const create = () => {
    TestBed.configureTestingModule({
      providers: [
        { provide: PLATFORM_ID, useValue: "browser" },
        {
          provide: PlatformService,
          useValue: { isNative: () => platform !== "web", getPlatform: () => platform },
        },
        { provide: FirestoreAdapterService, useValue: { getDocument } },
        { provide: MatDialog, useValue: { open: openDialog } },
        { provide: MatSnackBar, useValue: { open: openSnackBar } },
      ],
    });
    return TestBed.inject(AppUpdateService);
  };

  beforeEach(() => {
    platform = "android";
    localStorage.clear();
    native.getInfo.mockResolvedValue({ build: "21", version: "1.3" });
    native.addListener.mockResolvedValue({ remove: vi.fn() });
    native.getUpdateInfo.mockResolvedValue({ available: true, inProgress: false, immediateAllowed: true });
    native.startImmediateUpdate.mockResolvedValue({ started: true });
    native.openStoreListing.mockResolvedValue(undefined);
    openDialog.mockReturnValue({ afterClosed: () => of(false) });
    openSnackBar.mockReturnValue({ onAction: () => of() });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it("never checks in the web app", async () => {
    platform = "web";
    const service = create();
    service.start();
    await service.check();
    expect(getDocument).not.toHaveBeenCalled();
    expect(service.level()).toBe("current");
  });

  it("reads the policy for its own platform", async () => {
    getDocument.mockResolvedValue({ latest_build: 21 });
    const service = create();
    await service.check();
    expect(getDocument).toHaveBeenCalledWith("app_versions/android");
    expect(service.level()).toBe("current");
  });

  it("blocks below the minimum when Play has the update, and remembers it", async () => {
    getDocument.mockResolvedValue({ latest_build: 23, minimum_build: 22 });
    const service = create();
    await service.check();
    expect(service.required()).toBe(true);
    expect(localStorage.getItem(UPDATE_REQUIRED_BELOW_KEY)).toBe("22");
    expect(openDialog).not.toHaveBeenCalled();
  });

  it("stays blocked offline once a block was confirmed", async () => {
    localStorage.setItem(UPDATE_REQUIRED_BELOW_KEY, "22");
    getDocument.mockRejectedValue(new Error("offline"));
    const service = create();
    await service.check();
    expect(service.required()).toBe(true);
  });

  it("keeps a confirmed block when Play cannot be asked", async () => {
    localStorage.setItem(UPDATE_REQUIRED_BELOW_KEY, "22");
    getDocument.mockResolvedValue({ minimum_build: 22 });
    native.getUpdateInfo.mockRejectedValue(new Error("offline"));
    const service = create();
    await service.check();
    expect(service.required()).toBe(true);
  });

  it("lifts the block once the minimum is lowered", async () => {
    localStorage.setItem(UPDATE_REQUIRED_BELOW_KEY, "22");
    getDocument.mockResolvedValue({ latest_build: 22 });
    const service = create();
    await service.check();
    expect(service.level()).toBe("available");
    expect(localStorage.getItem(UPDATE_REQUIRED_BELOW_KEY)).toBeNull();
  });

  it("says nothing while Play has no update for this device", async () => {
    getDocument.mockResolvedValue({ latest_build: 23, minimum_build: 22 });
    native.getUpdateInfo.mockResolvedValue({ available: false, inProgress: false, immediateAllowed: false });
    const service = create();
    await service.check();
    expect(service.level()).toBe("current");
    expect(openSnackBar).not.toHaveBeenCalled();
  });

  it("asks once per recommended build", async () => {
    getDocument.mockResolvedValue({ latest_build: 23, recommended_build: 22 });
    const service = create();
    await service.check();
    await vi.waitFor(() => expect(openDialog).toHaveBeenCalledTimes(1));
    expect(localStorage.getItem(UPDATE_PROMPTED_KEY)).toBe("22");
    await service.check();
    await new Promise((resolve) => setTimeout(resolve));
    expect(openDialog).toHaveBeenCalledTimes(1);
  });

  it("mentions a newer build once, without a dialog", async () => {
    getDocument.mockResolvedValue({ latest_build: 22 });
    const service = create();
    await service.check();
    await service.check();
    expect(openSnackBar).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(UPDATE_NOTICED_KEY)).toBe("22");
    expect(openDialog).not.toHaveBeenCalled();
    expect(service.updateAvailable()).toBe(true);
  });

  it("updates inside the app on Android when Play allows it", async () => {
    const service = create();
    await service.update();
    expect(native.startImmediateUpdate).toHaveBeenCalled();
    expect(native.openStoreListing).not.toHaveBeenCalled();
  });

  it("opens Google Play when the in-app update cannot start", async () => {
    native.startImmediateUpdate.mockResolvedValue({ started: false });
    const service = create();
    await service.update();
    expect(native.openStoreListing).toHaveBeenCalled();
  });

  it("opens the App Store on iOS and trusts the policy there", async () => {
    platform = "ios";
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    getDocument.mockResolvedValue({ latest_build: 23, minimum_build: 22 });
    const service = create();
    await service.check();
    expect(native.getUpdateInfo).not.toHaveBeenCalled();
    expect(getDocument).toHaveBeenCalledWith("app_versions/ios");
    expect(service.required()).toBe(true);
    await service.update();
    expect(open).toHaveBeenCalledWith(APP_LINKS.appleAppStoreUrl, "_blank");
  });
});
