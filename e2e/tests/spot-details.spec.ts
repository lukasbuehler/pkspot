import type { Page } from "@playwright/test";
import { expect, test } from "../fixtures/test-base";
import { acceptCurrentTerms } from "../fixtures/consent";

async function openSpotDetailsFixture(page: Page, query = ""): Promise<void> {
  await page.setViewportSize({ width: 390, height: 844 });
  await acceptCurrentTerms(page);
  await page.goto(`/de/__visual/spot-bottom-sheet${query}`, {
    waitUntil: "domcontentloaded",
  });
  await expect(page.locator("app-spot-details")).toBeVisible({
    timeout: 15_000,
  });
}

test.describe("Spot Details", () => {
  test("renders a deterministic rich persisted spot fixture", async ({ page }) => {
    await openSpotDetailsFixture(page);

    const details = page.locator("app-spot-details");
    await expect(details).toContainText("Riverside Training Walls");
    await expect(details).toContainText("Spot");
    await expect(details).toContainText(/Public|Öffentlich/u);
    await expect(details).toContainText(/Street/u);
    // Older Spots still have a stored street. Only town, region and country show.
    await expect(details).toContainText(/Zurich, (Switzerland|Schweiz)/u);
    await expect(details).not.toContainText("Limmatstrasse");
    await expect(details).toContainText(
      /Features and amenities|Eigenschaften und Annehmlichkeiten/u,
    );
    await expect(details).toContainText(
      /Rating and user reviews|Bewertungen und Rezensionen/u,
    );
    await expect(details).toContainText(/24 reviews|24 Bewertungen/u);
    await expect(details).toContainText(
      /3 edits are waiting|3 Bearbeitungen warten/u,
    );
    await expect(details).toContainText(/Source|Quelle/u);
    await expect(details).toContainText(/License|Lizenz/u);
  });

  test("links to the Spot's own website only when it has one", async ({ page }) => {
    await openSpotDetailsFixture(page, "?website=1");
    const website = page.locator("app-spot-details").getByRole("link", { name: "Website" });
    await expect(website).toHaveAttribute("href", "https://riverside.example.org/training");
    await expect(website).toHaveAttribute("rel", /nofollow/u);

    await openSpotDetailsFixture(page);
    await expect(page.locator("app-spot-details")).toContainText("Riverside Training Walls");
    await expect(website).toHaveCount(0);
  });

  test("keeps the bottom-sheet header usable when collapsed", async ({ page }) => {
    await openSpotDetailsFixture(page);

    const sheet = page.locator("app-bottom-sheet .sheet");

    await expect(sheet).toContainText("Riverside Training Walls");
    await expect(sheet.locator(".collapsible-header-info").first()).toHaveAttribute(
      "data-collapsed",
      "true",
    );
  });
});

test.describe("Spot Details - Direct Navigation", () => {
  test("should handle invalid spot ID gracefully", async ({ page }) => {
    await page.goto("/de/map/spots/this-spot-definitely-does-not-exist-12345", {
      waitUntil: "domcontentloaded",
    });

    await page.waitForSelector("app-root", {
      state: "attached",
      timeout: 15_000,
    });

    await expect(page.locator("app-root")).toBeAttached();
    await expect.poll(() => new URL(page.url()).pathname).toContain("/de/map");
  });
});
