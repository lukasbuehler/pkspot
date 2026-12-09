/**
 * ISO 3166 helpers shared by the browser and Cloud Functions.
 *
 * Age eligibility compares regions from several sources. Apple's StoreKit
 * storefront reports ISO 3166-1 alpha-3 codes, while Google Play, Cloudflare
 * and our boundary lookup report alpha-2 codes. Everything is normalized to
 * alpha-2 (`CH`) or alpha-2 plus subdivision (`US-CA`) before comparison.
 */

/** Space-separated `ALPHA3:ALPHA2` pairs for every assigned ISO 3166-1 code. */
const ALPHA3_TO_ALPHA2_PAIRS =
  "AFG:AF ALA:AX ALB:AL DZA:DZ ASM:AS AND:AD AGO:AO AIA:AI ATA:AQ ATG:AG " +
  "ARG:AR ARM:AM ABW:AW AUS:AU AUT:AT AZE:AZ BHS:BS BHR:BH BGD:BD BRB:BB " +
  "BLR:BY BEL:BE BLZ:BZ BEN:BJ BMU:BM BTN:BT BOL:BO BES:BQ BIH:BA BWA:BW " +
  "BVT:BV BRA:BR IOT:IO BRN:BN BGR:BG BFA:BF BDI:BI CPV:CV KHM:KH CMR:CM " +
  "CAN:CA CYM:KY CAF:CF TCD:TD CHL:CL CHN:CN CXR:CX CCK:CC COL:CO COM:KM " +
  "COG:CG COD:CD COK:CK CRI:CR CIV:CI HRV:HR CUB:CU CUW:CW CYP:CY CZE:CZ " +
  "DNK:DK DJI:DJ DMA:DM DOM:DO ECU:EC EGY:EG SLV:SV GNQ:GQ ERI:ER EST:EE " +
  "SWZ:SZ ETH:ET FLK:FK FRO:FO FJI:FJ FIN:FI FRA:FR GUF:GF PYF:PF ATF:TF " +
  "GAB:GA GMB:GM GEO:GE DEU:DE GHA:GH GIB:GI GRC:GR GRL:GL GRD:GD GLP:GP " +
  "GUM:GU GTM:GT GGY:GG GIN:GN GNB:GW GUY:GY HTI:HT HMD:HM VAT:VA HND:HN " +
  "HKG:HK HUN:HU ISL:IS IND:IN IDN:ID IRN:IR IRQ:IQ IRL:IE IMN:IM ISR:IL " +
  "ITA:IT JAM:JM JPN:JP JEY:JE JOR:JO KAZ:KZ KEN:KE KIR:KI PRK:KP KOR:KR " +
  "KWT:KW KGZ:KG LAO:LA LVA:LV LBN:LB LSO:LS LBR:LR LBY:LY LIE:LI LTU:LT " +
  "LUX:LU MAC:MO MDG:MG MWI:MW MYS:MY MDV:MV MLI:ML MLT:MT MHL:MH MTQ:MQ " +
  "MRT:MR MUS:MU MYT:YT MEX:MX FSM:FM MDA:MD MCO:MC MNG:MN MNE:ME MSR:MS " +
  "MAR:MA MOZ:MZ MMR:MM NAM:NA NRU:NR NPL:NP NLD:NL NCL:NC NZL:NZ NIC:NI " +
  "NER:NE NGA:NG NIU:NU NFK:NF MKD:MK MNP:MP NOR:NO OMN:OM PAK:PK PLW:PW " +
  "PSE:PS PAN:PA PNG:PG PRY:PY PER:PE PHL:PH PCN:PN POL:PL PRT:PT PRI:PR " +
  "QAT:QA REU:RE ROU:RO RUS:RU RWA:RW BLM:BL SHN:SH KNA:KN LCA:LC MAF:MF " +
  "SPM:PM VCT:VC WSM:WS SMR:SM STP:ST SAU:SA SEN:SN SRB:RS SYC:SC SLE:SL " +
  "SGP:SG SXM:SX SVK:SK SVN:SI SLB:SB SOM:SO ZAF:ZA SGS:GS SSD:SS ESP:ES " +
  "LKA:LK SDN:SD SUR:SR SJM:SJ SWE:SE CHE:CH SYR:SY TWN:TW TJK:TJ TZA:TZ " +
  "THA:TH TLS:TL TGO:TG TKL:TK TON:TO TTO:TT TUN:TN TUR:TR TKM:TM TCA:TC " +
  "TUV:TV UGA:UG UKR:UA ARE:AE GBR:GB USA:US UMI:UM URY:UY UZB:UZ VUT:VU " +
  "VEN:VE VNM:VN VGB:VG VIR:VI WLF:WF ESH:EH YEM:YE ZMB:ZM ZWE:ZW";

const ALPHA3_TO_ALPHA2: ReadonlyMap<string, string> = new Map(
  ALPHA3_TO_ALPHA2_PAIRS.split(" ").map((pair) => {
    const [alpha3, alpha2] = pair.split(":");
    return [alpha3, alpha2] as const;
  }),
);

const ALPHA2_CODES: ReadonlySet<string> = new Set(ALPHA3_TO_ALPHA2.values());

/** Every assigned ISO 3166-1 alpha-2 code, for tests and validation. */
export const ISO_ALPHA2_COUNTRY_CODES: readonly string[] = [
  ...ALPHA2_CODES,
].sort();

/**
 * Returns an uppercase ISO 3166-1 alpha-2 code for an alpha-2 or alpha-3
 * input, or undefined when the value is not an assigned country code.
 */
export function normalizeIsoCountryCode(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const code = value.trim().toUpperCase();
  if (/^[A-Z]{2}$/u.test(code)) {
    return ALPHA2_CODES.has(code) ? code : undefined;
  }
  if (/^[A-Z]{3}$/u.test(code)) return ALPHA3_TO_ALPHA2.get(code);
  return undefined;
}

/** A country, optionally narrowed to one ISO 3166-2 subdivision. */
export interface IsoRegion {
  /** ISO 3166-1 alpha-2, for example `US`. */
  country: string;
  /** ISO 3166-2 code including the country prefix, for example `US-CA`. */
  subdivision?: string;
}

/**
 * Normalizes a subdivision for a known country. Accepts the bare suffix that
 * Cloudflare reports (`CA`) or the full ISO 3166-2 code (`US-CA`). Returns
 * undefined for malformed values or a prefix that names another country.
 */
export function normalizeIsoSubdivisionCode(
  country: string,
  value: unknown,
): string | undefined {
  if (typeof value !== "string") return undefined;
  const code = value.trim().toUpperCase();
  const match = /^(?:([A-Z]{2})-)?([A-Z0-9]{1,3})$/u.exec(code);
  if (!match) return undefined;
  if (match[1] !== undefined && match[1] !== country) return undefined;
  return `${country}-${match[2]}`;
}

/** Builds a normalized region, or undefined when the country is invalid. */
export function normalizeIsoRegion(
  country: unknown,
  subdivision?: unknown,
): IsoRegion | undefined {
  const normalizedCountry = normalizeIsoCountryCode(country);
  if (!normalizedCountry) return undefined;
  const normalizedSubdivision = normalizeIsoSubdivisionCode(
    normalizedCountry,
    subdivision,
  );
  return normalizedSubdivision
    ? { country: normalizedCountry, subdivision: normalizedSubdivision }
    : { country: normalizedCountry };
}

/**
 * Region keys from most to least specific, used to look up restrict-list
 * entries: `["US-CA", "US"]` or `["CH"]`.
 */
export function isoRegionLookupKeys(region: IsoRegion): string[] {
  return region.subdivision
    ? [region.subdivision, region.country]
    : [region.country];
}
