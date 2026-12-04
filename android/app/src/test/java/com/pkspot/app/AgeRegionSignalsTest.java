package com.pkspot.app;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class AgeRegionSignalsTest {
  @Test
  public void allowsOnlyTheFrontWorkerTokenEndpoints() {
    assertTrue(AgeRegionSignals.isAllowedTokenUrl("https://pkspot.app/api/geo-token"));
    assertTrue(AgeRegionSignals.isAllowedTokenUrl("https://test.pkspot.app/api/geo-token"));

    assertFalse(AgeRegionSignals.isAllowedTokenUrl(null));
    assertFalse(AgeRegionSignals.isAllowedTokenUrl("http://pkspot.app/api/geo-token"));
    assertFalse(AgeRegionSignals.isAllowedTokenUrl("https://evil.example/api/geo-token"));
    assertFalse(AgeRegionSignals.isAllowedTokenUrl("https://pkspot.app.evil.example/api/geo-token"));
    assertFalse(AgeRegionSignals.isAllowedTokenUrl("https://user@pkspot.app/api/geo-token"));
    assertFalse(AgeRegionSignals.isAllowedTokenUrl("https://pkspot.app:8443/api/geo-token"));
    assertFalse(AgeRegionSignals.isAllowedTokenUrl("https://pkspot.app/api/other"));
    assertFalse(AgeRegionSignals.isAllowedTokenUrl("https://pkspot.app/api/geo-token?x=1"));
    assertFalse(AgeRegionSignals.isAllowedTokenUrl("not a url"));
  }
}
