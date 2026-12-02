import { afterEach, describe, expect, it } from "vitest";
import {
  deferApplicationPreloads,
  restoreApplicationPreloads,
  RESTORE_FOR_RETURNING_VISITORS,
} from "./application-preloads";

describe("application preload scheduling", () => {
  afterEach(() => document.head.querySelectorAll("link").forEach(link => link.remove()));

  it("defers only generated module hints and preserves assets and HTML", () => {
    const html = '<link rel="stylesheet" href="styles.css"><link rel="modulepreload" href="map.js"><main>SSR content</main>';
    const deferred = deferApplicationPreloads(html);
    expect(deferred).toBe(
      html
        .replace('rel="modulepreload"', 'rel="pkspot-modulepreload"')
        .replace('href="map.js">', `href="map.js">${RESTORE_FOR_RETURNING_VISITORS}`),
    );
    expect(deferApplicationPreloads(deferred)).toBe(deferred);
    expect(deferApplicationPreloads("<main>No hints</main>")).toBe("<main>No hints</main>");
  });

  it("restores the hints while parsing only for people who accepted the terms", () => {
    const script = RESTORE_FOR_RETURNING_VISITORS.replace(/^<script>|<\/script>$/gu, "");
    const run = () => {
      document.head.querySelectorAll("link").forEach(link => link.remove());
      document.head.insertAdjacentHTML("beforeend", '<link rel="pkspot-modulepreload" href="map.js">');
      new Function(script)();
      return document.querySelectorAll('link[rel="modulepreload"]').length;
    };
    localStorage.removeItem("acceptedVersion");
    // First visit: the welcome loads first, main.js restores the hints later.
    expect(run()).toBe(0);
    localStorage.setItem("acceptedVersion", "7");
    try {
      expect(run()).toBe(1);
    } finally {
      localStorage.removeItem("acceptedVersion");
    }
  });

  it("restores every route hint once the full application is requested", () => {
    document.head.insertAdjacentHTML("beforeend", deferApplicationPreloads(
      '<link rel="modulepreload" href="map.js"><link rel="modulepreload" href="firebase.js">',
    ));
    expect(document.querySelectorAll('link[rel="modulepreload"]')).toHaveLength(0);
    restoreApplicationPreloads();
    restoreApplicationPreloads();
    expect([...document.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"]')].map(link => link.getAttribute("href")))
      .toEqual(["map.js", "firebase.js"]);
  });
});
