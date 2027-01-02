import { FieldValue, GeoPoint, FieldPath } from "firebase-admin/firestore";
import * as admin from "firebase-admin";
import { onDocumentCreated } from "firebase-functions/v2/firestore";

import { geoServerKey } from "./secrets";
import { SpotSchema } from "./spotHelpers";
import type { SpotAddressSchema } from "../../src/db/schemas/SpotSchema";
import { addressOfTown } from "./townAddress";
import { lookUpTown, type TownMatch } from "./townLookup";

const isEmulatorEnvironment =
  process.env.FUNCTIONS_EMULATOR === "true" ||
  !!process.env.FIRESTORE_EMULATOR_HOST;

/** Secrets of every Function that looks up the address of a Spot. */
export const spotAddressSecrets = isEmulatorEnvironment ? [] : [geoServerKey];
const MAINTENANCE_COLLECTION = "maintenance";
const RUN_UPDATE_ADDRESSES_DOC = `${MAINTENANCE_COLLECTION}/run-update-addresses`;

/** True when the address says where the Spot is, be it only the country. */
export const hasUsableAddress = (
  address: SpotSchema["address"] | null | undefined
): boolean =>
  [
    address?.formatted,
    address?.formattedLocal,
    address?.locality,
    address?.localityLocal,
    address?.sublocality,
    address?.sublocalityLocal,
    address?.region?.name,
    address?.region?.localName,
  ].some((text) => typeof text === "string" && !!text.trim()) ||
  !!(address?.country?.code && address.country.name);

const town = (
  geonamesId: number,
  name: string,
  nameEn: string,
  region: { name: string; code: string },
  countryCode: string
): TownMatch => ({ town: { geonamesId, name, nameEn, region, countryCode }, how: "inside" });

/** What the emulators answer, which have no key for the Worker. */
const EMULATOR_TOWNS: Array<{ lat: number; lng: number; radius: number; match: TownMatch }> = [
  {
    lat: 47.3769,
    lng: 8.5417,
    radius: 0.15,
    match: town(2657896, "Zürich", "Zurich", { name: "Zurich", code: "ZH" }, "CH"),
  },
  {
    lat: 47.3688,
    lng: 8.7854,
    radius: 0.08,
    match: town(2659219, "Pfäffikon", "Pfäffikon", { name: "Zurich", code: "ZH" }, "CH"),
  },
  {
    lat: 47.2018,
    lng: 8.7785,
    radius: 0.08,
    match: town(2659218, "Pfäffikon", "Pfäffikon", { name: "Schwyz", code: "SZ" }, "CH"),
  },
  {
    lat: 48.8566,
    lng: 2.3522,
    radius: 0.2,
    match: town(2988507, "Paris", "Paris", { name: "Île-de-France", code: "IDF" }, "FR"),
  },
];

const emulatorAddress = ({ lat, lng }: { lat: number; lng: number }): SpotAddressSchema | undefined => {
  const found = EMULATOR_TOWNS.find((place) => Math.hypot(lat - place.lat, lng - place.lng) <= place.radius);
  if (found) return addressOfTown(found.match, { lat, lng });
  return {
    formatted: `Test Spot ${lat.toFixed(3)}, ${lng.toFixed(3)}`,
    locality: `test-locality-${Math.abs(Math.round(lat * 100))}`,
    region: { code: "TS", name: "Test State" },
    country: { code: "TS", name: "Testland" },
  };
};

/** Undefined where nobody can say which country it is, such as at sea. Throws when the lookup fails. */
export const getSpotAddress = async (
  location: GeoPoint
): Promise<SpotAddressSchema | undefined> => {
  const position = { lat: location?.latitude, lng: location?.longitude };
  if (!Number.isFinite(position.lat) || !Number.isFinite(position.lng)) {
    throw new Error("Location is invalid");
  }
  if (isEmulatorEnvironment) return emulatorAddress(position);

  const match = await lookUpTown(position, geoServerKey.value());
  const address = addressOfTown(match, position);
  if (!match) {
    // The town file (geo/build/rules.py) has no borders for this country yet.
    console.warn("No town borders", address?.country?.code ?? "at sea");
  }
  return address;
};

/** Looks up the address of every Spot that has none, for example because the lookup failed. */
export const updateAllSpotAddresses = onDocumentCreated(
  {
    document: RUN_UPDATE_ADDRESSES_DOC,
    secrets: spotAddressSecrets,
    timeoutSeconds: 540,
  },
  async (event) => {
    let updatedCount = 0;
    let skippedCount = 0;
    let failedCount = 0;

    // Page through Spots reading only the fields needed to decide, so memory
    // stays small however many Spots exist.
    const PAGE_SIZE = 500;
    let cursor: admin.firestore.QueryDocumentSnapshot | undefined;
    while (true) {
      let query = admin.firestore().collection("spots")
        .select("address", "location")
        .orderBy(FieldPath.documentId())
        .limit(PAGE_SIZE);
      if (cursor) query = query.startAfter(cursor);
      const page = await query.get();

      for (const spot of page.docs) {
        if (spot.id === "typesense" || spot.id.startsWith("run-")) {
          skippedCount += 1;
          continue;
        }

        const spotData = spot.data() as Pick<SpotSchema, "address" | "location">;
        if (hasUsableAddress(spotData.address)) {
          skippedCount += 1;
          continue;
        }

        const location = spotData.location;
        const lat = location?.latitude;
        const lng = location?.longitude;
        if (!location || !Number.isFinite(lat) || !Number.isFinite(lng)) {
          console.warn("Spot location is missing or invalid", spot.id);
          failedCount += 1;
          continue;
        }

        try {
          const address = await getSpotAddress(location);
          if (address) {
            await spot.ref.update({ address });
            updatedCount += 1;
            console.log("Updated address for spot", spot.id, address.locality);
          } else {
            skippedCount += 1;
            console.warn("Skipping empty/incomplete address update for spot", spot.id);
          }
        } catch (err) {
          failedCount += 1;
          console.error("Error updating address for spot", spot.id, err);
        }
      }

      if (page.size < PAGE_SIZE) break;
      cursor = page.docs[page.size - 1];
    }

    await event.data?.ref.set(
      {
        status: failedCount > 0 ? "DONE_WITH_ERRORS" : "DONE",
        updated_count: updatedCount,
        skipped_count: skippedCount,
        failed_count: failedCount,
        completed_at: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );

    if (failedCount > 0) {
      return null;
    }

    return event.data?.ref.delete();
  }
);
