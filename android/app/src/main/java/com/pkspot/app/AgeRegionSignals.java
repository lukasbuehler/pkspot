package com.pkspot.app;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import com.android.billingclient.api.BillingClient;
import com.android.billingclient.api.BillingClientStateListener;
import com.android.billingclient.api.BillingResult;
import com.android.billingclient.api.GetBillingConfigParams;
import com.android.billingclient.api.PendingPurchasesParams;
import com.google.android.play.agesignals.AgeSignalsManagerFactory;
import com.google.android.play.agesignals.ApplicableAgeFeaturesRequest;
import com.google.android.play.agesignals.model.ApplicableAgeFeature;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONObject;

/**
 * Region evidence for age eligibility. Each source is independent and
 * optional: a failure resolves to null so the server treats that signal as
 * missing. Nothing here is stored on the device.
 */
final class AgeRegionSignals {
  private static final int TIMEOUT_MS = 5000;
  private static final int MAX_RESPONSE_BYTES = 4096;

  private AgeRegionSignals() {}

  /**
   * Whether Google Play reports a law that makes age-signal sharing
   * mandatory for this user. Null when Play could not answer.
   */
  static CompletableFuture<Boolean> mandatorySharing(Context context) {
    CompletableFuture<Boolean> future = new CompletableFuture<>();
    try {
      AgeSignalsManagerFactory.create(context)
          .getApplicableAgeFeatures(ApplicableAgeFeaturesRequest.builder().build())
          .addOnSuccessListener(result -> {
            Set<Integer> features = result.features();
            future.complete(
                features != null && features.contains(ApplicableAgeFeature.MANDATORY_SHARING));
          })
          .addOnFailureListener(error -> future.complete(null));
    } catch (Exception error) {
      future.complete(null);
    }
    return withTimeout(future, TIMEOUT_MS);
  }

  /**
   * The Google Play billing country (ISO 3166-1 alpha-2). Read at each app
   * open and used only for that eligibility decision (it tells residents of
   * a restricted country from travellers); never stored, as Google requires.
   */
  static CompletableFuture<String> playBillingCountry(Context context) {
    CompletableFuture<String> future = new CompletableFuture<>();
    AtomicBoolean done = new AtomicBoolean(false);
    BillingClient client;
    try {
      client = BillingClient.newBuilder(context)
          .setListener((result, purchases) -> {})
          .enablePendingPurchases(
              PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
          .build();
    } catch (Exception error) {
      future.complete(null);
      return future;
    }
    Runnable finish = () -> {
      if (done.compareAndSet(false, true)) client.endConnection();
    };
    client.startConnection(new BillingClientStateListener() {
      @Override
      public void onBillingSetupFinished(BillingResult setup) {
        if (setup.getResponseCode() != BillingClient.BillingResponseCode.OK) {
          future.complete(null);
          finish.run();
          return;
        }
        client.getBillingConfigAsync(
            GetBillingConfigParams.newBuilder().build(),
            (result, config) -> {
              boolean ok = result.getResponseCode() == BillingClient.BillingResponseCode.OK;
              future.complete(ok && config != null ? config.getCountryCode() : null);
              finish.run();
            });
      }

      @Override
      public void onBillingServiceDisconnected() {
        future.complete(null);
        finish.run();
      }
    });
    return withTimeout(future, TIMEOUT_MS).whenComplete((country, error) -> finish.run());
  }

  /**
   * Fetches a signed IP-region token from the PK Spot front Worker. The web
   * view cannot do this itself: Capacitor serves the app's own hostname from
   * local files, so the request is made natively.
   */
  static CompletableFuture<String> ipRegionToken(String tokenUrl) {
    if (!isAllowedTokenUrl(tokenUrl)) {
      return CompletableFuture.completedFuture(null);
    }
    return withTimeout(CompletableFuture.supplyAsync(() -> {
      HttpURLConnection connection = null;
      try {
        connection = (HttpURLConnection) new URL(tokenUrl).openConnection();
        connection.setConnectTimeout(TIMEOUT_MS);
        connection.setReadTimeout(TIMEOUT_MS);
        connection.setInstanceFollowRedirects(false);
        connection.setUseCaches(false);
        if (connection.getResponseCode() != HttpURLConnection.HTTP_OK) return null;
        try (InputStream input = connection.getInputStream()) {
          ByteArrayOutputStream body = new ByteArrayOutputStream();
          byte[] buffer = new byte[1024];
          int read;
          while ((read = input.read(buffer)) != -1) {
            body.write(buffer, 0, read);
            if (body.size() > MAX_RESPONSE_BYTES) return null;
          }
          JSONObject json = new JSONObject(body.toString(StandardCharsets.UTF_8.name()));
          String token = json.optString("token", "");
          return token.isEmpty() || "null".equals(token) ? null : token;
        }
      } catch (Exception error) {
        return null;
      } finally {
        if (connection != null) connection.disconnect();
      }
    }), TIMEOUT_MS * 2L);
  }

  /**
   * Completes with null after the timeout. CompletableFuture#completeOnTimeout
   * needs API 31; the app supports API 24.
   */
  private static <T> CompletableFuture<T> withTimeout(
      CompletableFuture<T> future, long timeoutMs) {
    new Handler(Looper.getMainLooper()).postDelayed(() -> future.complete(null), timeoutMs);
    return future;
  }

  /** Only the production and staging front Workers may be asked. */
  static boolean isAllowedTokenUrl(String value) {
    if (value == null) return false;
    try {
      URI uri = new URI(value);
      String host = uri.getHost();
      return "https".equals(uri.getScheme()) &&
          uri.getRawUserInfo() == null &&
          uri.getPort() == -1 &&
          "/api/geo-token".equals(uri.getRawPath()) &&
          uri.getRawQuery() == null &&
          uri.getRawFragment() == null &&
          ("pkspot.app".equals(host) || "test.pkspot.app".equals(host));
    } catch (Exception error) {
      return false;
    }
  }
}
