package com.pkspot.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.text.format.DateFormat;

import androidx.core.os.ConfigurationCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

@CapacitorPlugin(name = "DateTimePreferences")
public class DateTimePreferencesPlugin extends Plugin {
  static final String PREFS_NAME = "pkspot_ui_preferences";
  static final String KEY_PREFERRED_LOCALE = "preferred_ui_locale";
  static final Set<String> SUPPORTED_LOCALES =
      new HashSet<>(Arrays.asList("en", "de", "it", "fr", "es", "nl"));

  @PluginMethod
  public void getPreferences(PluginCall call) {
    Locale locale = ConfigurationCompat.getLocales(
        getContext().getResources().getConfiguration()).get(0);
    if (locale == null) locale = Locale.getDefault();

    JSObject result = new JSObject();
    result.put("locale", locale.toLanguageTag());
    result.put(
        "hourCycle",
        DateFormat.is24HourFormat(getContext()) ? "h23" : "h12");

    call.resolve(result);
  }

  @PluginMethod
  public void setPreferredLocale(PluginCall call) {
    String raw = call.getString("locale", "");
    if (raw != null) {
      String base = raw.toLowerCase(Locale.ROOT).split("[-_]")[0];
      if (SUPPORTED_LOCALES.contains(base)) {
        SharedPreferences prefs =
            getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit().putString(KEY_PREFERRED_LOCALE, base).apply();
      }
    }
    call.resolve();
  }
}
