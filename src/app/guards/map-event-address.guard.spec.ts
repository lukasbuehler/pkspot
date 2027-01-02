import { Location } from "@angular/common";
import { Component } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { provideRouter, Router } from "@angular/router";
import { RouterTestingHarness } from "@angular/router/testing";
import { beforeEach, describe, expect, it } from "vitest";
import { mapEventAddressGuard } from "./map-event-address.guard";

@Component({ template: "" })
class PageComponent {}

describe("mapEventAddressGuard", () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          {
            path: "map",
            component: PageComponent,
            children: [
              { path: "events/:eventId", canMatch: [mapEventAddressGuard], children: [] },
            ],
          },
          { path: "events/:slug", component: PageComponent },
        ]),
      ],
    });
  });

  it("opens the event's page for a link, with its query", async () => {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl("/map/events/city-jam?showProgram=true");
    expect(TestBed.inject(Router).url).toBe("/events/city-jam?showProgram=true");
  });

  it("goes back from the event's page to the map it was opened on", async () => {
    const harness = await RouterTestingHarness.create();
    const router = TestBed.inject(Router);
    const location = TestBed.inject(Location);
    router.initialNavigation();
    await harness.navigateByUrl("/map");
    // The panel writes its address itself, without the router.
    location.go("/map/events/city-jam");
    await harness.navigateByUrl("/events/city-jam");

    location.back();
    await expect.poll(() => router.url).toBe("/map/events/city-jam");

    location.back();
    await expect.poll(() => router.url).toBe("/map");
  });
});
