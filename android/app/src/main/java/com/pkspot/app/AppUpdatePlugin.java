package com.pkspot.app;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.play.core.appupdate.AppUpdateInfo;
import com.google.android.play.core.appupdate.AppUpdateManager;
import com.google.android.play.core.appupdate.AppUpdateManagerFactory;
import com.google.android.play.core.appupdate.AppUpdateOptions;
import com.google.android.play.core.install.model.AppUpdateType;
import com.google.android.play.core.install.model.UpdateAvailability;

/**
 * Google Play in-app updates. Play knows whether this device can get a newer
 * build yet: a staged rollout reaches people at different times, so the app
 * blocks an unsupported build only when Play offers the update here.
 */
@CapacitorPlugin(name = "AppUpdate")
public class AppUpdatePlugin extends Plugin {
  private static final String PLAY_STORE_PACKAGE = "com.android.vending";
  private AppUpdateManager manager;

  private AppUpdateManager manager() {
    if (manager == null) manager = AppUpdateManagerFactory.create(getContext());
    return manager;
  }

  /** `available`, `inProgress` and the offered versionCode; rejects when Play cannot be asked. */
  @PluginMethod
  public void getUpdateInfo(PluginCall call) {
    manager()
        .getAppUpdateInfo()
        .addOnSuccessListener(info -> call.resolve(describe(info)))
        .addOnFailureListener(error -> call.reject("Google Play could not be asked for updates.", error));
  }

  /**
   * Starts Play's full-screen update, or resumes one already running. Play
   * downloads, installs and restarts the app; `started` is false when Play
   * offers no update that can be installed this way.
   */
  @PluginMethod
  public void startImmediateUpdate(PluginCall call) {
    manager()
        .getAppUpdateInfo()
        .addOnSuccessListener(info -> {
          int availability = info.updateAvailability();
          boolean offered = availability == UpdateAvailability.UPDATE_AVAILABLE
              || availability == UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS;
          if (!offered || !info.isUpdateTypeAllowed(AppUpdateType.IMMEDIATE)) {
            JSObject result = new JSObject();
            result.put("started", false);
            call.resolve(result);
            return;
          }
          getActivity().runOnUiThread(() -> manager()
              .startUpdateFlow(info, getActivity(), AppUpdateOptions.defaultOptions(AppUpdateType.IMMEDIATE))
              .addOnSuccessListener(resultCode -> {
                JSObject result = new JSObject();
                result.put("started", true);
                result.put("resultCode", resultCode);
                call.resolve(result);
              })
              .addOnFailureListener(error -> call.reject("The Google Play update could not start.", error)));
        })
        .addOnFailureListener(error -> call.reject("Google Play could not be asked for updates.", error));
  }

  /** PK Spot's page in the Play Store app, or on the web without it. */
  @PluginMethod
  public void openStoreListing(PluginCall call) {
    String packageName = getContext().getPackageName();
    try {
      Intent playStoreIntent = new Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=" + packageName));
      playStoreIntent.setPackage(PLAY_STORE_PACKAGE);
      getActivity().startActivity(playStoreIntent);
      call.resolve();
    } catch (ActivityNotFoundException error) {
      try {
        getActivity().startActivity(new Intent(
            Intent.ACTION_VIEW,
            Uri.parse("https://play.google.com/store/apps/details?id=" + packageName)));
        call.resolve();
      } catch (Exception fallbackError) {
        call.reject("Google Play could not be opened.", fallbackError);
      }
    } catch (Exception error) {
      call.reject("Google Play could not be opened.", error);
    }
  }

  private static JSObject describe(AppUpdateInfo info) {
    int availability = info.updateAvailability();
    JSObject result = new JSObject();
    result.put("available", availability == UpdateAvailability.UPDATE_AVAILABLE);
    result.put("inProgress", availability == UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS);
    result.put("immediateAllowed", info.isUpdateTypeAllowed(AppUpdateType.IMMEDIATE));
    if (availability == UpdateAvailability.UPDATE_AVAILABLE) {
      result.put("availableVersionCode", info.availableVersionCode());
    }
    return result;
  }
}
