// The pharmacy views: each matched HealthcareService as one row, with the plain values read from it
// and from the Organization and store the page holds for it, what Medicare Part D says of it, and the
// networks that list it; outcomes(), a search page's own OperationOutcomes; and the HealthcareService
// search helper, which sends both includes a pharmacy search serves and nothing else.
import type { Bundle, BundleEntry, Coding, Extension, HealthcareService, Location, OperationOutcome, Organization, Resource } from "fhir/r4.js";
import { describe, expect, it } from "vitest";
import { Haau3, Haau3Error, outcomes, pharmacyViews } from "../src/index.js";
import { HEALTHCARE_SERVICE_INCLUDES } from "../src/views.js";
import { EMPTY_SEARCH, KEY, fakeFetch, fhirAnswer, spec } from "./helpers.js";

const BASE = "https://api.haau3.com/v1/fhir/r4";
const CATEGORY = "http://terminology.hl7.org/CodeSystem/ndh-healthcare-service-category";
const NPI = "http://hl7.org/fhir/sid/us-npi";
const NUCC = "http://nucc.org/provider-taxonomy";
const LISTING = "https://fhir.haau3.com/platform/StructureDefinition/part-d-listing";
const NETWORK = "http://hl7.org/fhir/us/ndh/StructureDefinition/base-ext-network-reference";

type Mode = "match" | "include" | "outcome";

/** A search page: each entry at its address on the base, with its search mode. */
function page(...entries: [Resource, Mode][]): Bundle {
  return {
    resourceType: "Bundle",
    type: "searchset",
    entry: entries.map(([resource, mode]): BundleEntry => ({
      ...(resource.id ? { fullUrl: `${BASE}/${resource.resourceType}/${resource.id}` } : {}),
      resource,
      search: { mode },
    })),
  };
}

/** A pharmacy's service, naming its Organization and store by the NPI given. */
const pharmacy = (npi: string, more: Partial<HealthcareService> = {}): HealthcareService => ({
  resourceType: "HealthcareService",
  id: `HealthcareService-${npi}`,
  active: true,
  category: [{ coding: [{ system: CATEGORY, code: "pharm", display: "Pharmacy" }] }],
  providedBy: { reference: `Organization/Organization-${npi}` },
  location: [{ reference: `Location/Location-${npi}` }],
  name: `Corner Pharmacy ${npi}`,
  ...more,
});
const organization = (npi: string, more: Partial<Organization> = {}): Organization => ({
  resourceType: "Organization",
  id: `Organization-${npi}`,
  identifier: [{ system: NPI, value: npi }],
  name: `Corner Pharmacy LLC ${npi}`,
  ...more,
});
const store = (npi: string, more: Partial<Location> = {}): Location => ({
  resourceType: "Location",
  id: `Location-${npi}`,
  address: { line: [`${npi.slice(-3)} Main St`], city: "Springfield", state: "IL", postalCode: "62701" },
  ...more,
});
/** A pharmacy with its Organization and store included, as a search with both includes answers it. */
const held = (service: HealthcareService, org: Organization, location: Location): [Resource, Mode][] => [
  [service, "match"],
  [org, "include"],
  [location, "include"],
];
/** One pharmacy's page, with its Organization and store. */
const one = (service: HealthcareService, org = organization("1000000001"), location = store("1000000001")) =>
  page(...held(service, org, location));

const listing = (parts: Extension[]): Extension => ({ url: LISTING, extension: parts });
const listed = (value: boolean, asOf = "2026-11", contractYear = "2027"): Extension =>
  listing([
    { url: "listed", valueBoolean: value },
    { url: "asOf", valueDate: asOf },
    { url: "contractYear", valueDate: contractYear },
  ]);
const network = (reference: string, display?: string): Extension => ({
  url: NETWORK,
  valueReference: { reference, ...(display ? { display } : {}) },
});

/** The first 200 example of an operation in the pinned spec. */
function exampleAnswer(operationId: string): Bundle {
  for (const item of Object.values(spec.paths)) {
    const op = item.get;
    if (op?.operationId !== operationId) continue;
    const media = Object.values(op.responses["200"].content as Record<string, { examples: Record<string, { value: Bundle }> }>)[0]!;
    return Object.values(media.examples)[0]!.value;
  }
  throw new Error(`No example answer for ${operationId}.`);
}

describe("the spec's own example answer", () => {
  it("gives each pharmacy the search matched a row with its NPI, store and Part D listing", () => {
    const answer = exampleAnswer("searchHealthcareService");
    const rows = pharmacyViews(answer);
    const matched = (answer.entry ?? []).filter((e) => e.search?.mode === "match");
    expect(rows.length).toBe(matched.length);
    expect(rows.length).toBeGreaterThan(1);
    for (const row of rows) {
      // The API's three ids carry the NPI, so the NPI read from the Organization is the one in its id.
      expect(row.npi).toMatch(/^[0-9]{10}$/);
      expect(row.organization?.id).toBe(`Organization-pharmacy-${row.npi}`);
      expect(row.locations).toHaveLength(1);
      expect(row.address?.postalCode).toMatch(/^33131/);
      expect(row.name).toBeTruthy();
      expect(row.phone).toMatch(/[0-9]{3}-[0-9]{3}-[0-9]{4}/);
      expect(row.active).toBe(true);
      expect(row.specialties.length).toBeGreaterThan(0);
      expect(row.specialties.every((coding) => coding.system === NUCC)).toBe(true);
      expect(row.partD).toEqual({ listed: expect.any(Boolean), asOf: expect.stringMatching(/^[0-9]{4}-[0-9]{2}$/), contractYear: expect.stringMatching(/^[0-9]{4}$/) });
      // A search not narrowed by `network` names none.
      expect(row.networks).toEqual([]);
      expect(row.preferred).toBeUndefined();
      // Each is the resource the page holds, not a copy.
      const resources = (answer.entry ?? []).map((e) => e.resource);
      for (const resource of [row.service, row.organization, ...row.locations]) expect(resources).toContain(resource);
    }
    expect(outcomes(answer)).toEqual([]);
  });
});

describe("the plain values", () => {
  it("read the NPI from the Organization's identifier in the NPI system only, the first that has a value", () => {
    const org = organization("1000000001", {
      identifier: [
        { system: "http://example.com/store-number", value: "42" },
        { system: NPI },
        { system: NPI, value: "" },
        { system: NPI, value: "1000000002" },
      ],
    });
    expect(pharmacyViews(one(pharmacy("1000000001"), org))[0]!.npi).toBe("1000000002");
    expect(pharmacyViews(one(pharmacy("1000000001"), organization("1000000001", { identifier: [{ system: "http://example.com/store-number", value: "1000000001" }] })))[0]!.npi).toBeUndefined();
    expect(pharmacyViews(one(pharmacy("1000000001"), organization("1000000001", { identifier: [{ system: NPI, value: "  " }] })))[0]!.npi).toBeUndefined();
  });

  it("take the service's name, or else the Organization's", () => {
    expect(pharmacyViews(one(pharmacy("1000000001")))[0]!.name).toBe("Corner Pharmacy 1000000001");
    expect(pharmacyViews(one(pharmacy("1000000001", { name: "" })))[0]!.name).toBe("Corner Pharmacy LLC 1000000001");
    expect(pharmacyViews(one(pharmacy("1000000001", { name: "   " })))[0]!.name).toBe("Corner Pharmacy LLC 1000000001");
    const unnamed = pharmacy("1000000001");
    delete unnamed.name;
    expect(pharmacyViews(one(unnamed))[0]!.name).toBe("Corner Pharmacy LLC 1000000001");
  });

  it("take the first Location's address, a Location without one passed over, or else the Organization's first", () => {
    const twoStores = pharmacy("1000000001", { location: [{ reference: "Location/bare" }, { reference: "Location/Location-1000000001" }] });
    const bare: Location = { resourceType: "Location", id: "bare" };
    const rows = pharmacyViews(page([twoStores, "match"], [organization("1000000001"), "include"], [bare, "include"], [store("1000000001"), "include"]));
    expect(rows[0]!.address?.line).toEqual(["001 Main St"]);
    expect(rows[0]!.locations.map((l) => l.id)).toEqual(["bare", "Location-1000000001"]);

    const orgAddress = { line: ["9 Market Sq"], city: "Springfield" };
    const noAddress = one(pharmacy("1000000001"), organization("1000000001", { address: [orgAddress, { city: "Elsewhere" }] }), store("1000000001", { address: undefined }));
    expect(pharmacyViews(noAddress)[0]!.address).toEqual(orgAddress);
    const emptyAddress = one(pharmacy("1000000001"), organization("1000000001", { address: [{}, orgAddress] }), store("1000000001", { address: {} }));
    expect(pharmacyViews(emptyAddress)[0]!.address).toEqual(orgAddress);
    // Both have one: the store's.
    expect(pharmacyViews(one(pharmacy("1000000001"), organization("1000000001", { address: [orgAddress] })))[0]!.address?.line).toEqual(["001 Main St"]);
    expect(pharmacyViews(one(pharmacy("1000000001"), organization("1000000001"), store("1000000001", { address: undefined })))[0]!.address).toBeUndefined();
  });

  it("take the first phone of the service, then of its Locations, then of its Organization, passing over another system or an empty value", () => {
    const fax = { system: "fax" as const, value: "555-0100" };
    const rowsPhone = (service: HealthcareService, location: Location, org: Organization) => pharmacyViews(one(service, org, location))[0]!.phone;
    const withPhones = {
      service: pharmacy("1000000001", { telecom: [fax, { system: "phone", value: "" }, { system: "phone", value: "555-0101" }] }),
      store: store("1000000001", { telecom: [{ system: "phone", value: "555-0102" }] }),
      org: organization("1000000001", { telecom: [{ system: "phone", value: "555-0103" }] }),
    };
    expect(rowsPhone(withPhones.service, withPhones.store, withPhones.org)).toBe("555-0101");
    expect(rowsPhone(pharmacy("1000000001", { telecom: [fax] }), withPhones.store, withPhones.org)).toBe("555-0102");
    expect(rowsPhone(pharmacy("1000000001"), store("1000000001"), withPhones.org)).toBe("555-0103");
    expect(rowsPhone(pharmacy("1000000001"), store("1000000001"), organization("1000000001"))).toBeUndefined();
  });

  it("say whether the service is active as it says, and nothing when it says nothing", () => {
    expect(pharmacyViews(one(pharmacy("1000000001", { active: false })))[0]!.active).toBe(false);
    const silent = pharmacy("1000000001");
    delete silent.active;
    expect(pharmacyViews(one(silent))[0]!.active).toBeUndefined();
  });

  it("take every NUCC coding of the service's specialties, in order, and no other system's", () => {
    const retail: Coding = { system: NUCC, code: "3336C0003X", display: "Community/Retail Pharmacy" };
    const general: Coding = { system: NUCC, code: "333600000X" };
    const service = pharmacy("1000000001", {
      specialty: [{ coding: [general, { system: "http://snomed.info/sct", code: "264372000" }] }, { text: "no coding" }, { coding: [retail] }],
    });
    expect(pharmacyViews(one(service))[0]!.specialties).toEqual([general, retail]);
    expect(pharmacyViews(one(pharmacy("1000000001")))[0]!.specialties).toEqual([]);
  });
});

describe("what Medicare Part D says", () => {
  it("reads the listing's three parts as the API served them, listed or not", () => {
    expect(pharmacyViews(one(pharmacy("1000000001", { extension: [listed(true)] })))[0]!.partD).toEqual({ listed: true, asOf: "2026-11", contractYear: "2027" });
    expect(pharmacyViews(one(pharmacy("1000000001", { extension: [listed(false, "2027-01", "2027")] })))[0]!.partD).toEqual({ listed: false, asOf: "2027-01", contractYear: "2027" });
  });

  it("is undefined, not known, when the service carries no listing", () => {
    expect(pharmacyViews(one(pharmacy("1000000001")))[0]!.partD).toBeUndefined();
  });

  it("is undefined for a listing missing a part, or with a part of another type, and takes the first whole one", () => {
    const missing = listing([{ url: "listed", valueBoolean: true }, { url: "asOf", valueDate: "2026-11" }]);
    const wrongType = listing([{ url: "listed", valueString: "true" }, { url: "asOf", valueDate: "2026-11" }, { url: "contractYear", valueDate: "2027" }]);
    const emptyDate = listing([{ url: "listed", valueBoolean: true }, { url: "asOf", valueDate: "" }, { url: "contractYear", valueDate: "2027" }]);
    // JSON that says "true" where FHIR says a boolean.
    const quoted = listing([{ url: "listed", valueBoolean: "true" as never }, { url: "asOf", valueDate: "2026-11" }, { url: "contractYear", valueDate: "2027" }]);
    for (const bad of [missing, wrongType, emptyDate, quoted]) {
      expect(pharmacyViews(one(pharmacy("1000000001", { extension: [bad] })))[0]!.partD).toBeUndefined();
    }
    expect(pharmacyViews(one(pharmacy("1000000001", { extension: [missing, listed(false)] })))[0]!.partD?.listed).toBe(false);
    // Two whole listings: the first.
    expect(pharmacyViews(one(pharmacy("1000000001", { extension: [listed(true), listed(false, "2026-12")] })))[0]!.partD).toEqual({ listed: true, asOf: "2026-11", contractYear: "2027" });
    // A part repeated: the first of its url, so a first that is not usable leaves the listing unknown.
    const listedTwice = listing([
      { url: "listed", valueString: "true" },
      { url: "listed", valueBoolean: true },
      { url: "asOf", valueDate: "2026-11" },
      { url: "contractYear", valueDate: "2027" },
    ]);
    expect(pharmacyViews(one(pharmacy("1000000001", { extension: [listedTwice] })))[0]!.partD).toBeUndefined();
  });

  it("reads the listing under its own URL only (control)", () => {
    const elsewhere: Extension = { ...listed(true), url: "https://example.com/StructureDefinition/part-d-listing" };
    expect(pharmacyViews(one(pharmacy("1000000001", { extension: [elsewhere] })))[0]!.partD).toBeUndefined();
  });
});

describe("the networks that list it", () => {
  it("name each Part D network with its plan and kind, read from its id, and its display", () => {
    const service = pharmacy("1000000001", {
      extension: [
        listed(true),
        network("Organization/Organization-part-d-H2406-013-000-retail", "A plan: retail pharmacies, 2027"),
        network("Organization/Organization-part-d-H2406-013-000-preferred-retail"),
      ],
    });
    expect(pharmacyViews(one(service))[0]!.networks).toEqual([
      { id: "Organization-part-d-H2406-013-000-retail", name: "A plan: retail pharmacies, 2027", plan: "H2406-013-000", kind: "retail" },
      { id: "Organization-part-d-H2406-013-000-preferred-retail", name: undefined, plan: "H2406-013-000", kind: "preferred-retail" },
    ]);
  });

  it("read an absolute or versioned reference's id, name another network with no plan or kind, and take each once, named by whichever reference names it", () => {
    const service = pharmacy("1000000001", {
      extension: [
        network(`${BASE}/Organization/Organization-part-d-S5743-001-000-mail-order`),
        network("Organization/Organization-part-d-S5743-001-000-mail-order/_history/2", "A plan: mail order pharmacies, 2027"),
        network("Organization/Organization-ea579d05-454e-4359-8751-900c940a599a", "A directory network"),
        // Ids that only look like a Part D network's: a kind it does not have, a plan id of another shape.
        network("Organization/Organization-part-d-S5743-001-000-specialty"),
        network("Organization/Organization-part-d-S5743-1-0-retail"),
        network("Organization/Organization-part-d-S5743-001-000-retailx"),
        network("Organization/Organization-ea579d05-454e-4359-8751-900c940a599a", "Another name for it"),
        network(`https://ehr.example/api/FHIR/R4/Organization/Organization-part-d-S5743-001-000-retail`),
      ],
    });
    expect(pharmacyViews(one(service))[0]!.networks).toEqual([
      { id: "Organization-part-d-S5743-001-000-mail-order", name: "A plan: mail order pharmacies, 2027", plan: "S5743-001-000", kind: "mail-order" },
      { id: "Organization-ea579d05-454e-4359-8751-900c940a599a", name: "A directory network", plan: undefined, kind: undefined },
      { id: "Organization-part-d-S5743-001-000-specialty", name: undefined, plan: undefined, kind: undefined },
      { id: "Organization-part-d-S5743-1-0-retail", name: undefined, plan: undefined, kind: undefined },
      { id: "Organization-part-d-S5743-001-000-retailx", name: undefined, plan: undefined, kind: undefined },
      { id: "Organization-part-d-S5743-001-000-retail", name: undefined, plan: "S5743-001-000", kind: "retail" },
    ]);
  });

  it("are read from NDH's Network Reference only: another extension naming a network is not one (control)", () => {
    const elsewhere: Extension = { ...network("Organization/Organization-part-d-H2406-013-000-preferred-retail"), url: "http://example.com/StructureDefinition/network" };
    const row = pharmacyViews(one(pharmacy("1000000001", { extension: [elsewhere] })))[0]!;
    expect(row.networks).toEqual([]);
    expect(row.preferred).toBeUndefined();
  });

  it("leave out a reference that names no Organization by id", () => {
    const service = pharmacy("1000000001", {
      extension: [
        network("Location/Location-1000000001"),
        network("#contained"),
        { url: NETWORK, valueReference: { identifier: { value: "network-7" } } },
        { url: NETWORK, valueString: "Organization/Organization-part-d-H2406-013-000-retail" },
      ],
    });
    expect(pharmacyViews(one(service))[0]!.networks).toEqual([]);
  });

  it("say preferred when a Part D network is preferred retail or preferred mail order", () => {
    const preferredOf = (...ids: string[]) => pharmacyViews(one(pharmacy("1000000001", { extension: ids.map((id) => network(`Organization/${id}`)) })))[0]!.preferred;
    expect(preferredOf("Organization-part-d-H2406-013-000-retail", "Organization-part-d-H2406-013-000-preferred-retail")).toBe(true);
    expect(preferredOf("Organization-part-d-H2406-013-000-mail-order", "Organization-part-d-H2406-013-000-preferred-mail-order")).toBe(true);
    expect(preferredOf("Organization-part-d-H2406-013-000-retail")).toBe(false);
    expect(preferredOf("Organization-part-d-H2406-013-000-mail-order")).toBe(false);
    // Named by no network, or by networks that are not Part D's: not known.
    expect(preferredOf()).toBeUndefined();
    expect(preferredOf("Organization-ea579d05-454e-4359-8751-900c940a599a")).toBeUndefined();
    expect(preferredOf("Organization-ea579d05-454e-4359-8751-900c940a599a", "Organization-part-d-H2406-013-000-retail")).toBe(false);
  });
});

describe("what the page holds", () => {
  it("throws, naming the helper, when a pharmacy names an Organization the page does not hold", () => {
    const bundle = page([pharmacy("1000000001"), "match"], [store("1000000001"), "include"]);
    expect(() => pharmacyViews(bundle)).toThrow(Haau3Error);
    expect(() => pharmacyViews(bundle)).toThrow(/names an Organization the page does not hold.*searchHealthcareServiceWithIncludes/);
  });

  it("throws, naming the helper, when a pharmacy names a Location the page does not hold", () => {
    const bundle = page([pharmacy("1000000001"), "match"], [organization("1000000001"), "include"]);
    expect(() => pharmacyViews(bundle)).toThrow(/names a Location the page does not hold.*searchHealthcareServiceWithIncludes/);
  });

  it("throws for a pharmacy searched without its includes, which is how the plain search answers", () => {
    const answer = exampleAnswer("searchHealthcareService");
    const self = answer.link!.find((link) => link.relation === "self")!.url.replace(/&_include=[^&]*/g, "");
    const bare: Bundle = { ...answer, link: [{ relation: "self", url: self }], entry: (answer.entry ?? []).filter((e) => e.search?.mode === "match") };
    expect(() => pharmacyViews(bare)).toThrow(/names an Organization the page does not hold.*searchHealthcareServiceWithIncludes/);
  });

  it("decides from the page's self link whether a missing record was asked for", () => {
    const missingStore = (self?: string): Bundle => ({
      ...page([pharmacy("1000000001"), "match"], [organization("1000000001"), "include"]),
      ...(self ? { link: [{ relation: "self", url: self }] } : {}),
    });
    const search = `${BASE}/HealthcareService?service-category=pharm&location.address-postalcode=62701`;
    // A pharmacy search that did not ask for the store's include, or a page that does not say: searched without its includes.
    expect(() => pharmacyViews(missingStore(`${search}&_include=HealthcareService%3Aorganization`))).toThrow(/names a Location the page does not hold/);
    expect(() => pharmacyViews(missingStore(`${BASE}/HealthcareService?specialty=3336C0003X`))).toThrow(/names a Location/);
    expect(() => pharmacyViews(missingStore())).toThrow(/names a Location/);
    // Asked for and still missing: left out, since the fix the message names would change nothing.
    const asked = pharmacyViews(missingStore(`${search}&_include=HealthcareService%3Aorganization&_include=HealthcareService%3Alocation`));
    expect(asked[0]!.locations).toEqual([]);
    expect(asked[0]!.npi).toBe("1000000001");
    // A page from the directory's own search, which cannot ask for includes, never throws, whatever it holds.
    const directory = pharmacyViews(missingStore(`${BASE}/HealthcareService?location=Location/Location-6e138dc1`));
    expect(directory[0]!.locations).toEqual([]);
    // A self link that is not a URL says nothing: today's rule.
    expect(() => pharmacyViews(missingStore("http://[not a url"))).toThrow(/names a Location/);
    // Both includes asked for in one value, separated by a comma.
    const commaJoined = pharmacyViews(missingStore(`${search}&_include=HealthcareService%3Aorganization%2CHealthcareService%3Alocation`));
    expect(commaJoined[0]!.locations).toEqual([]);
  });

  it("names nothing for a blank reference, so a pharmacy whose reference is blank does not throw", () => {
    for (const blank of ["", "   "]) {
      const service = pharmacy("1000000001", { providedBy: { reference: blank } });
      const [row] = pharmacyViews(page([service, "match"], [store("1000000001"), "include"]));
      expect(row!.organization).toBeUndefined();
    }
  });

  it("says so, rather than blaming the includes, when the page holds the record where FHIR's rules do not find it", () => {
    // The store is held at another base than the service that names it relatively.
    const elsewhere = page([pharmacy("1000000001"), "match"], [organization("1000000001"), "include"]);
    elsewhere.entry!.push({ fullUrl: `https://mirror.example/fhir/Location/Location-1000000001`, resource: store("1000000001"), search: { mode: "include" } });
    expect(() => pharmacyViews(elsewhere)).toThrow(/names a Location the page holds, but not where FHIR's rules for a Bundle find it/);
    // The service at no address of its own: a relative reference resolves against nothing.
    const unaddressed = one(pharmacy("1000000001"));
    delete unaddressed.entry![0]!.fullUrl;
    expect(() => pharmacyViews(unaddressed)).toThrow(/names an Organization the page holds, but not where/);
    // A version the page does not hold.
    const versioned = one(pharmacy("1000000001", { providedBy: { reference: "Organization/Organization-1000000001/_history/2" } }), organization("1000000001", { meta: { versionId: "1" } }));
    expect(() => pharmacyViews(versioned)).toThrow(/the page holds, but not where .* and the version a reference names/);
    // An absolute reference on another server whose path holds a capitalised segment before the type.
    const deepBase = page(
      [pharmacy("1000000001", { providedBy: { reference: "https://ehr.example/api/FHIR/R4/Organization/Organization-1000000001" } }), "match"],
      [organization("1000000001"), "include"],
      [store("1000000001"), "include"],
    );
    deepBase.link = [{ relation: "self", url: `${BASE}/HealthcareService?service-category=pharm&_include=HealthcareService:organization&_include=HealthcareService:location` }];
    expect(() => pharmacyViews(deepBase)).toThrow(/names an Organization the page holds, but not where/);
  });

  it("blames the includes, not the addresses, when the page holds a resource of another type with the id a reference names", () => {
    // The page holds a Location whose id is the one the Organization reference names.
    const lookalike = page([pharmacy("1000000001"), "match"], [store("1000000001", { id: "Organization-1000000001" }), "include"]);
    expect(() => pharmacyViews(lookalike)).toThrow(/names an Organization the page does not hold/);
  });

  it("leaves out a reference to another type the page does not hold, rather than throwing for the type it should be", () => {
    const wrongType = pharmacy("1000000001", {
      providedBy: { reference: "Practitioner/Practitioner-1" },
      location: [{ reference: "Organization/Organization-elsewhere" }, { reference: "Location/Location-1000000001" }],
    });
    const [row] = pharmacyViews(one(wrongType));
    expect(row!.organization).toBeUndefined();
    expect(row!.locations.map((l) => l.id)).toEqual(["Location-1000000001"]);
    // An absolute reference to another type, on a server whose path holds a capitalised segment: left out.
    const absoluteWrongType = pharmacy("1000000001", { providedBy: { reference: "https://ehr.example/api/FHIR/R4/Location/L9" } });
    expect(pharmacyViews(page([absoluteWrongType, "match"], [store("1000000001"), "include"]))[0]!.organization).toBeUndefined();
    // A type name with something before it is no type: taken as the one it should be.
    const glued = pharmacy("1000000001", { providedBy: { reference: "https://example.org/fhir/xLocation/abc" } });
    expect(() => pharmacyViews(page([glued, "match"], [store("1000000001"), "include"]))).toThrow(/names an Organization the page does not hold/);
    // A target whose type its address does not say is taken as the one it should be.
    const byUuid = pharmacy("1000000001", { providedBy: { reference: "urn:uuid:3f2504e0-4f89-11d3-9a0c-0305e82c3301" } });
    expect(() => pharmacyViews(page([byUuid, "match"], [store("1000000001"), "include"]))).toThrow(/names an Organization the page does not hold/);
  });

  it("reads a value of another shape than FHIR gives it as absent, and never fails the page", () => {
    const odd = pharmacy("1000000001", {
      name: ["Corner Pharmacy"] as never,
      telecom: "305-555-0100" as never,
      specialty: { coding: [] } as never,
      category: null as never,
      active: "true" as never,
      extension: [listing(["not a part"] as never), { url: NETWORK, valueReference: "Organization/x" as never }, "not an extension" as never, null as never],
      location: ["Location/Location-1000000001", null] as never,
    });
    const org = organization("1000000001", { identifier: "1000000001" as never, address: "1 Main St" as never, telecom: [null as never] });
    const bundle = page(...held(odd, org, store("1000000001")));
    bundle.entry!.push(null as never, { resource: "not a resource" as never, search: null as never });
    const [row] = pharmacyViews(bundle);
    expect(outcomes(bundle)).toEqual([]);
    expect([row!.name, row!.phone, row!.specialties, row!.partD, row!.networks, row!.locations, row!.npi, row!.address, row!.active]).toEqual([
      "Corner Pharmacy LLC 1000000001",
      undefined,
      [],
      undefined,
      [],
      [],
      undefined,
      undefined,
      undefined,
    ]);
    // A reference whose target is not a string, and a page whose entries are not a list.
    const numbered = pharmacy("1000000001", { providedBy: { reference: 42 as never } });
    expect(pharmacyViews(page([numbered, "match"], [store("1000000001"), "include"]))[0]!.organization).toBeUndefined();
    expect(pharmacyViews({ resourceType: "Bundle", type: "searchset", entry: { length: 1 } as never })).toEqual([]);
    expect(outcomes({ resourceType: "Bundle", type: "searchset", entry: null as never })).toEqual([]);
  });

  it("leaves out what the page does not hold for a service that is not a pharmacy, as the directory's are", () => {
    const directory: HealthcareService = {
      resourceType: "HealthcareService",
      id: "HealthcareService-0009bcae",
      active: true,
      location: [{ reference: "Location/Location-6e138dc1" }],
      extension: [network("Organization/Organization-ea579d05-454e-4359-8751-900c940a599a")],
    };
    const otherCategory = pharmacy("1000000003", { category: [{ coding: [{ system: CATEGORY, code: "prov" }] }] });
    const pharmCodeElsewhere = pharmacy("1000000004", { category: [{ coding: [{ system: "http://example.com/categories", code: "pharm" }] }] });
    const rows = pharmacyViews(page([directory, "match"], [otherCategory, "match"], [pharmCodeElsewhere, "match"]));
    expect(rows.map((row) => [row.organization, row.locations, row.npi, row.address, row.partD])).toEqual([
      [undefined, [], undefined, undefined, undefined],
      [undefined, [], undefined, undefined, undefined],
      [undefined, [], undefined, undefined, undefined],
    ]);
    expect(rows[0]!.networks.map((n) => n.id)).toEqual(["Organization-ea579d05-454e-4359-8751-900c940a599a"]);
    expect(rows[0]!.preferred).toBeUndefined();
  });

  it("leaves out a target of another type than its element allows, and keeps the rest of the page", () => {
    // The service's providedBy names the store, and its location names the Organization.
    const crossed = pharmacy("1000000001", {
      providedBy: { reference: "Location/Location-1000000001" },
      location: [{ reference: "Organization/Organization-1000000001" }],
    });
    const [row, next] = pharmacyViews(page(...held(crossed, organization("1000000001"), store("1000000001")), ...held(pharmacy("1000000002"), organization("1000000002"), store("1000000002"))));
    expect(row!.organization).toBeUndefined();
    expect(row!.locations).toEqual([]);
    expect(row!.npi).toBeUndefined();
    expect(next!.npi).toBe("1000000002");
  });

  it("does not throw for a reference by identifier alone, which names no entry", () => {
    const byIdentifier = pharmacy("1000000001", { providedBy: { identifier: { system: NPI, value: "1000000001" } } });
    const [row] = pharmacyViews(page([byIdentifier, "match"], [store("1000000001"), "include"]));
    expect(row!.organization).toBeUndefined();
    expect(row!.address?.city).toBe("Springfield");
  });

  it("finds a contained Organization and store in the service that contains them, and leaves out a contained one it lacks", () => {
    const contained = pharmacy("1000000001", {
      contained: [organization("1000000001", { id: "org" }), store("1000000001", { id: "store" })],
      providedBy: { reference: "#org" },
      location: [{ reference: "#store" }, { reference: "#gone" }],
    });
    const [row] = pharmacyViews(page([contained, "match"]));
    expect(row!.npi).toBe("1000000001");
    expect(row!.locations.map((l) => l.id)).toEqual(["store"]);
  });

  it("holds each Location once, in the order the service names them", () => {
    const service = pharmacy("1000000001", {
      location: [{ reference: "Location/b" }, { reference: "Location/a" }, { reference: `${BASE}/Location/b` }],
    });
    const rows = pharmacyViews(page([service, "match"], [organization("1000000001"), "include"], [store("1", { id: "a" }), "include"], [store("2", { id: "b" }), "include"]));
    expect(rows[0]!.locations.map((l) => l.id)).toEqual(["b", "a"]);
  });

  it("throws when the page holds two entries a reference could name, as resolve does", () => {
    const twice = page([pharmacy("1000000001"), "match"], [organization("1000000001"), "include"], [store("1000000001"), "include"]);
    twice.entry!.push({ fullUrl: `${BASE}/Organization/Organization-1000000001`, resource: organization("1000000001"), search: { mode: "include" } });
    expect(() => pharmacyViews(twice)).toThrow(/ambiguous/);
  });
});

describe("which entries are rows", () => {
  it("only the page's HealthcareService matches: never an included entry, an outcome or another type", () => {
    const included = pharmacy("1000000009");
    const rows = pharmacyViews(
      page(...held(pharmacy("1000000001"), organization("1000000001"), store("1000000001")), [included, "include"], [organization("1000000005"), "match"], [{ resourceType: "OperationOutcome", issue: [] } as OperationOutcome, "outcome"]),
    );
    expect(rows.map((row) => row.service.id)).toEqual(["HealthcareService-1000000001"]);
  });

  it("none for an empty page", () => {
    expect(pharmacyViews(EMPTY_SEARCH as Bundle)).toEqual([]);
  });

  it("are what the plain function gives", () => {
    const haau3 = new Haau3({ apiKey: KEY, fetch: fakeFetch(() => fhirAnswer(EMPTY_SEARCH)).fetch });
    const bundle = one(pharmacy("1000000001", { extension: [listed(true)] }));
    expect(haau3.pharmacyViews(bundle)).toEqual(pharmacyViews(bundle));
  });
});

describe("a search page's own OperationOutcomes", () => {
  const information: OperationOutcome = {
    resourceType: "OperationOutcome",
    issue: [{ severity: "information", code: "informational", details: { text: "The plan lists no preferred retail pharmacy." } }],
  };
  const warning: OperationOutcome = {
    resourceType: "OperationOutcome",
    issue: [{ severity: "warning", code: "incomplete", details: { text: "Part D's files could not be read." } }],
  };

  it("are each entry whose search mode is outcome, in order", () => {
    const bundle = page(...held(pharmacy("1000000001"), organization("1000000001"), store("1000000001")), [warning, "outcome"], [information, "outcome"]);
    expect(outcomes(bundle)).toEqual([warning, information]);
    expect(outcomes(bundle)[0]).toBe(warning);
  });

  it("are none on a page without one, and never a match or an include", () => {
    expect(outcomes(one(pharmacy("1000000001")))).toEqual([]);
    expect(outcomes(EMPTY_SEARCH as Bundle)).toEqual([]);
    expect(outcomes(page([warning, "match"], [information, "include"]))).toEqual([]);
    // An entry marked outcome that holds another resource, or none, is not an OperationOutcome.
    const odd = page([organization("1000000001"), "outcome"]);
    odd.entry!.push({ search: { mode: "outcome" } });
    expect(outcomes(odd)).toEqual([]);
  });

  it("are what matches() leaves out, and what the client gives", () => {
    const haau3 = new Haau3({ apiKey: KEY, fetch: fakeFetch(() => fhirAnswer(EMPTY_SEARCH)).fetch });
    const bundle = page([information, "outcome"]);
    expect(haau3.matches(bundle)).toEqual([]);
    expect(haau3.outcomes(bundle)).toEqual([information]);
  });
});

describe("the search helper", () => {
  const client = () => {
    const recorded = fakeFetch(() => fhirAnswer(EMPTY_SEARCH));
    return { haau3: new Haau3({ apiKey: KEY, fetch: recorded.fetch }), received: recorded.received };
  };
  const query = (url: URL) => Object.fromEntries([...new Set(url.searchParams.keys())].map((name) => [name, url.searchParams.getAll(name)]));

  it("sends the caller's parameters and both includes a pharmacy search serves, and nothing else", async () => {
    const { haau3, received } = client();
    await haau3.searchHealthcareServiceWithIncludes({
      "service-category": "pharm",
      network: "Organization-part-d-H2406-013-000-retail",
      "location.address-postalcode": "33131",
      _count: 5,
    });
    expect(received[0]!.url.pathname).toBe("/v1/fhir/r4/HealthcareService");
    expect(query(received[0]!.url)).toEqual({
      "service-category": ["pharm"],
      network: ["Organization-part-d-H2406-013-000-retail"],
      "location.address-postalcode": ["33131"],
      _count: ["5"],
      _include: ["HealthcareService:organization", "HealthcareService:location"],
    });
  });

  it("sends both includes with no parameters at all", async () => {
    const { haau3, received } = client();
    await haau3.searchHealthcareServiceWithIncludes();
    expect(query(received[0]!.url)).toEqual({ _include: ["HealthcareService:organization", "HealthcareService:location"] });
  });

  it("passes a call's options on, as the search does", async () => {
    const { haau3, received } = client();
    await haau3.searchHealthcareServiceWithIncludes({ "service-category": "pharm" }, { headers: { "x-extra": "pharmacy" } });
    expect(received[0]!.headers["x-extra"]).toBe("pharmacy");
  });

  it("sends every include its search serves, as the spec lists them", () => {
    const op = Object.values(spec.paths).map((item) => item.get).find((get) => get?.operationId === "searchHealthcareService")!;
    const served = (op.parameters as { name?: string; schema?: { items?: { enum?: string[] }; enum?: string[] } }[])
      .filter((p) => p.name === "_include" || p.name === "_include:iterate")
      .flatMap((p) => p.schema?.items?.enum ?? p.schema?.enum ?? []);
    expect([...HEALTHCARE_SERVICE_INCLUDES._include].sort()).toEqual([...new Set(served)].sort());
    expect(served).toHaveLength(2);
  });

  it("answers .withResponse() as the search does", async () => {
    const { haau3 } = client();
    const { data, status, requestId } = await haau3.searchHealthcareServiceWithIncludes({ "service-category": "pharm" }).withResponse();
    expect(data).toEqual(EMPTY_SEARCH);
    expect(status).toBe(200);
    expect(requestId).toBe("6b1f3c2e-4d5a-4b6c-8d7e-9f0a1b2c3d4e");
  });

  it("refuses an include passed anyway, naming the plain search, and sends nothing", async () => {
    const { haau3, received } = client();
    for (const params of [
      { _include: ["HealthcareService:organization"] },
      { _include: "HealthcareService:location" },
      { _include: [] },
      { _include: null },
      { "_include:iterate": ["HealthcareService:location"] },
    ]) {
      const error = await haau3.searchHealthcareServiceWithIncludes(params as never).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Haau3Error);
      expect((error as Error).message).toBe("searchHealthcareServiceWithIncludes sends every include its search serves, so it takes no " + Object.keys(params)[0] + ": to send your own, call searchHealthcareService.");
    }
    expect(received).toHaveLength(0);
  });

  it("refuses _summary, which the API does not combine with an include, and sends nothing", async () => {
    const { haau3, received } = client();
    const error = await haau3.searchHealthcareServiceWithIncludes({ "service-category": "pharm", _summary: "count" } as never).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Haau3Error);
    expect((error as Error).message).toBe(
      'searchHealthcareServiceWithIncludes sends includes, which the API does not combine with _summary: to count matches, call searchHealthcareService with _summary: "count".',
    );
    expect(received).toHaveLength(0);
    // A _summary left undefined is none.
    await haau3.searchHealthcareServiceWithIncludes({ "service-category": "pharm", _summary: undefined } as never);
    expect(received).toHaveLength(1);
  });

  it("takes an include left undefined as none, as the search does", async () => {
    const { haau3, received } = client();
    await haau3.searchHealthcareServiceWithIncludes({ "service-category": "pharm", _include: undefined } as never);
    expect(query(received[0]!.url)._include).toEqual(["HealthcareService:organization", "HealthcareService:location"]);
  });
});
