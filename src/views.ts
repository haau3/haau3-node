import type {
  Address,
  Bundle,
  Coding,
  ContactPoint,
  Extension,
  FhirResource,
  HealthcareService,
  Location,
  Organization,
  Practitioner,
  PractitionerRole,
  Reference,
  Resource,
  Schedule,
  Slot,
} from "fhir/r4.js";
import { matchesIn, resolveIn } from "./bundles.js";
import { Haau3Error } from "./errors.js";
import type { QueryOf } from "./operations.js";

/** Where SMART Scheduling Links 1.0.0 publishes its extensions. The views read these URLs only. */
const SMART_SCHEDULING_LINKS = "http://hl7.org/fhir/uv/smart-scheduling-links/StructureDefinition/";
const BOOKING_DEEP_LINK = `${SMART_SCHEDULING_LINKS}booking-deep-link`;
const BOOKING_PHONE = `${SMART_SCHEDULING_LINKS}booking-phone`;
const PATIENT_TYPE = `${SMART_SCHEDULING_LINKS}patient-type`;

/** HL7's code system for whom a provider accepts, and its four codes. */
const ACCEPTING_PATIENTS = "http://terminology.hl7.org/CodeSystem/accepting-patients";
const PATIENT_TYPES = ["newpt", "existptonly", "existptfam", "nopt"] as const;

/** HL7's code system for a Location's physical type, in which `vi` is a virtual location. */
const LOCATION_PHYSICAL_TYPE = "http://terminology.hl7.org/CodeSystem/location-physical-type";

/** The category a pharmacy's HealthcareService carries, as the API serves it: `pharm` in this code system. */
const SERVICE_CATEGORY = "http://terminology.hl7.org/CodeSystem/ndh-healthcare-service-category";

/** haau3's Part D Listing extension, on each pharmacy's HealthcareService, and its three parts. */
const PART_D_LISTING = "https://fhir.haau3.com/platform/StructureDefinition/part-d-listing";

/** NDH's Network Reference extension: a network that lists the service. */
const NETWORK_REFERENCE = "http://hl7.org/fhir/us/ndh/StructureDefinition/base-ext-network-reference";

/** The NPI's identifier system, and NUCC's provider taxonomy, the code system of a pharmacy's kind. */
const NPI_SYSTEM = "http://hl7.org/fhir/sid/us-npi";
const NUCC = "http://nucc.org/provider-taxonomy";

/** The four kinds of a Medicare Part D plan's networks, one for each kind of pharmacy CMS's files flag. */
const PART_D_NETWORK_KINDS = ["retail", "mail-order", "preferred-retail", "preferred-mail-order"] as const;

/**
 * A Part D network's id, as the API documents it: `Organization-part-d-`, the plan's id as
 * InsurancePlan serves it (`H2406-013-000`), a dash and the kind.
 */
const PART_D_NETWORK_ID = new RegExp(`^Organization-part-d-([A-Z][0-9]{4}-[0-9]{3}-[0-9]{3})-(${PART_D_NETWORK_KINDS.join("|")})$`);

/** An Organization's id in a reference, relative or absolute, with or without a version. */
const ORGANIZATION_ID = /(?:^|\/)Organization\/([A-Za-z0-9\-.]{1,64})(?:\/_history\/[A-Za-z0-9\-.]{1,64})?$/;

/**
 * Whom a Slot accepts, as HL7's `accepting-patients` code system names it: `newpt` new and existing
 * patients, `existptonly` existing patients only, `existptfam` existing patients and their
 * families, `nopt` none. The API never serves a `nopt` Slot.
 */
export type PatientType = (typeof PATIENT_TYPES)[number];

/**
 * The includes {@link Haau3.searchSlotWithIncludes} sends: every one the Slot search serves, so each
 * Slot's Schedule, the Locations and provider the Schedule names, the Practitioner behind a role and
 * the Location behind a HealthcareService come in the same Bundle.
 */
export const SLOT_INCLUDES = {
  _include: "Slot:schedule",
  "_include:iterate": ["Schedule:actor", "PractitionerRole:practitioner", "HealthcareService:location"],
} as const;

/** The includes {@link Haau3.searchScheduleWithIncludes} sends: every one the Schedule search serves. */
export const SCHEDULE_INCLUDES = {
  _include: "Schedule:actor",
  "_include:iterate": ["PractitionerRole:practitioner", "HealthcareService:location"],
} as const;

/**
 * The includes {@link Haau3.searchHealthcareServiceWithIncludes} sends: both a pharmacy search serves,
 * so each pharmacy's Organization (its NPI) and its store's Location (its address) come in the same
 * Bundle.
 */
export const HEALTHCARE_SERVICE_INCLUDES = {
  _include: ["HealthcareService:organization", "HealthcareService:location"],
} as const;

/** A search's parameters less its includes, which the helper sends itself, so the types refuse one. */
type WithoutIncludes<Params> = Omit<Params, "_include" | "_include:iterate"> & { _include?: never; "_include:iterate"?: never };

/**
 * What {@link Haau3.searchSlotWithIncludes} takes: the Slot search's parameters, less its includes.
 * A `SearchSlotParams` that may hold an include is refused by the types: build this one instead.
 */
export type SearchSlotWithIncludesParams = WithoutIncludes<QueryOf<"searchSlot">>;

/** What {@link Haau3.searchScheduleWithIncludes} takes: the Schedule search's parameters, less its includes. */
export type SearchScheduleWithIncludesParams = WithoutIncludes<QueryOf<"searchSchedule">>;

/**
 * What {@link Haau3.searchHealthcareServiceWithIncludes} takes: the HealthcareService search's
 * parameters, less its includes.
 */
export type SearchHealthcareServiceWithIncludesParams = WithoutIncludes<QueryOf<"searchHealthcareService">>;

/**
 * One Schedule of a search page with the resources the page holds for it, side by side, each as the
 * FHIR resource it is: the Locations it reaches and its provider, however its publisher named it.
 * Each list keeps the order the Schedule names them in, holds each resource once, and is empty when
 * the page holds none.
 */
export interface ScheduleView {
  schedule: Schedule;
  /**
   * Every Location the Schedule reaches: its Location actors, then the Locations of each
   * HealthcareService it names. A PractitionerRole's own locations are not followed.
   */
  locations: Location[];
  /** The PractitionerRoles the Schedule names. */
  practitionerRoles: PractitionerRole[];
  /** The Practitioners the Schedule names, then the Practitioner behind each of its PractitionerRoles. */
  practitioners: Practitioner[];
  /** The HealthcareServices the Schedule names. */
  healthcareServices: HealthcareService[];
  /**
   * Whether the place is virtual: true when any of `locations` has the physical type `vi`
   * (`http://terminology.hl7.org/CodeSystem/location-physical-type`), and false otherwise. A
   * Location is physical unless it says it is virtual, whether it states another physical type or
   * none, and a place that is both is two Locations, as SMART Scheduling Links models it.
   */
  virtual: boolean;
}

/**
 * One matched Slot of a search page with its Schedule and everything the {@link ScheduleView} holds,
 * side by side as FHIR resources, and three values read from the Slot's SMART Scheduling Links 1.0.0
 * extensions.
 */
export interface SlotView extends ScheduleView {
  slot: Slot;
  /** The Slot's booking link: its `booking-deep-link` extension's URL. */
  bookingLink: string | undefined;
  /** The phone number to book the Slot by: its `booking-phone` extension's value. */
  bookingPhone: string | undefined;
  /**
   * Whom the Slot accepts, from its `patient-type` extension, as a code of HL7's
   * `http://terminology.hl7.org/CodeSystem/accepting-patients`. Undefined when the Slot carries none,
   * or one from another code system.
   */
  patientType: PatientType | undefined;
}

/**
 * The kind of one of a Medicare Part D plan's networks: `retail`, `mail-order`, `preferred-retail` or
 * `preferred-mail-order`, one for each kind of pharmacy CMS's Part D files flag.
 */
export type PartDNetworkKind = (typeof PART_D_NETWORK_KINDS)[number];

/**
 * What Medicare Part D says of a pharmacy, from haau3's Part D Listing extension, each value as the
 * API served it.
 */
export interface PartDListing {
  /** Whether any Medicare Part D plan's pharmacy list names the pharmacy. */
  listed: boolean;
  /** The month CMS's Part D file covers, as a FHIR date: `2026-11`. */
  asOf: string;
  /** The year that file's plans are for, as a FHIR date: `2027`. From October it is the coming year. */
  contractYear: string;
}

/** A network that lists a pharmacy, from NDH's Network Reference extension on its HealthcareService. */
export interface PharmacyNetwork {
  /** The network's Organization id: `Organization-part-d-H2406-013-000-retail`. */
  id: string;
  /** The network's name, as the reference's display gives it. */
  name: string | undefined;
  /** The Part D plan's id (`H2406-013-000`), read from a Part D network's id; undefined for any other network. */
  plan: string | undefined;
  /** The Part D network's kind, read from its id; undefined for any other network. */
  kind: PartDNetworkKind | undefined;
}

/**
 * One matched HealthcareService of a search page, a pharmacy on a pharmacy search: the plain values a
 * row shows, read from it and from the Organization and store the page holds for it, what Medicare
 * Part D says of it, and the three FHIR resources as the API served them.
 */
export interface PharmacyView {
  /** The NPI: the Organization's identifier in `http://hl7.org/fhir/sid/us-npi`. */
  npi: string | undefined;
  /** The service's name, or else the Organization's. */
  name: string | undefined;
  /** The first of its Locations with an address, the store's, or else the Organization's first address. */
  address: Address | undefined;
  /** The first phone number of the service, then of its Locations, then of its Organization. */
  phone: string | undefined;
  /** Whether the service is active, as it says; a pharmacy deactivated in NPPES is `false`. */
  active: boolean | undefined;
  /** The service's codes in NUCC's provider taxonomy (`http://nucc.org/provider-taxonomy`): its kinds of pharmacy. */
  specialties: Coding[];
  /**
   * What Medicare Part D says of it, from haau3's Part D Listing extension. Undefined means not known,
   * never not listed: the API could not read Part D's files, and says so in the page's
   * OperationOutcome ({@link Haau3.outcomes}), or the service is not a pharmacy.
   */
  partD: PartDListing | undefined;
  /**
   * The networks that list it, each once, from NDH's Network Reference extension. On a pharmacy search
   * narrowed by `network`, each of that Part D plan's networks that lists it, one to four.
   */
  networks: PharmacyNetwork[];
  /**
   * Whether the plan prefers it: true when one of its Part D networks is `preferred-retail` or
   * `preferred-mail-order`, false when Part D networks are named and none is, and undefined when none
   * is named, as on a search not narrowed by `network`.
   */
  preferred: boolean | undefined;
  /** The matched HealthcareService. */
  service: HealthcareService;
  /** The Organization that provides it, which holds the NPI. */
  organization: Organization | undefined;
  /** Its Locations, the pharmacy's store, each once, in the order the service names them. */
  locations: Location[];
}

/** The Bundle entry a resource is held in: itself, or for a contained resource the one containing it. */
type Holders = Map<Resource, Resource>;

/**
 * The resource a reference names, of one of `types`, found from `from` by FHIR's rules for a Bundle,
 * with no request. A contained resource resolves from the entry that contains it, as FHIR says. A
 * resource of another type than the element allows is left out, as one the page does not hold is.
 */
function follow<K extends FhirResource["resourceType"]>(
  page: Bundle,
  holders: Holders,
  reference: Reference | undefined,
  from: Resource,
  types: readonly K[],
): Extract<FhirResource, { resourceType: K }> | undefined {
  return ofType(find(page, holders, reference, from), types);
}

/** The resource a reference names, of any type, found from `from` by FHIR's rules for a Bundle. */
function find(page: Bundle, holders: Holders, reference: Reference | undefined, from: Resource): Resource | undefined {
  const holder = holders.get(from) ?? from;
  const found = resolveIn(page, reference, { from: holder });
  if (found !== undefined && !holders.has(found)) holders.set(found, reference?.reference?.startsWith("#") ? holder : found);
  return found;
}

/** A resource found, when it is of one of `types`; one of another type is left out. */
function ofType<K extends FhirResource["resourceType"]>(found: Resource | undefined, types: readonly K[]): Extract<FhirResource, { resourceType: K }> | undefined {
  if (found === undefined || !(types as readonly string[]).includes(found.resourceType)) return undefined;
  return found as Extract<FhirResource, { resourceType: K }>;
}

function once<T>(list: T[], item: T): void {
  if (!list.includes(item)) list.push(item);
}

const ACTOR_TYPES = ["Location", "PractitionerRole", "Practitioner", "HealthcareService"] as const;

/** What a Schedule names and reaches in one page, found by FHIR's reference rules, with no request. */
function reached(page: Bundle, holders: Holders, schedule: Schedule): ScheduleView {
  const view: ScheduleView = { schedule, locations: [], practitionerRoles: [], practitioners: [], healthcareServices: [], virtual: false };
  for (const actor of schedule.actor ?? []) {
    const found = follow(page, holders, actor, schedule, ACTOR_TYPES);
    if (found?.resourceType === "Location") once(view.locations, found);
    else if (found?.resourceType === "PractitionerRole") once(view.practitionerRoles, found);
    else if (found?.resourceType === "Practitioner") once(view.practitioners, found);
    else if (found?.resourceType === "HealthcareService") once(view.healthcareServices, found);
  }
  for (const role of view.practitionerRoles) {
    const practitioner = follow(page, holders, role.practitioner, role, ["Practitioner"]);
    if (practitioner) once(view.practitioners, practitioner);
  }
  for (const service of view.healthcareServices) {
    for (const reference of service.location ?? []) {
      const location = follow(page, holders, reference, service, ["Location"]);
      if (location) once(view.locations, location);
    }
  }
  view.virtual = view.locations.some(isVirtual);
  return view;
}

/** Whether a Location says it is virtual: its physical type is HL7's `vi`. Otherwise it is physical. */
function isVirtual(location: Location): boolean {
  return (location.physicalType?.coding ?? []).some((coding) => coding.system === LOCATION_PHYSICAL_TYPE && coding.code === "vi");
}

/** The value of the first extension under `url` that carries the value it is read for. */
function extensionValue<T>(holder: { extension?: Extension[] | undefined }, url: string, read: (extension: Extension) => T | undefined): T | undefined {
  for (const extension of holder.extension ?? []) {
    if (extension.url !== url) continue;
    const value = read(extension);
    if (value !== undefined) return value;
  }
  return undefined;
}

const isPatientType = (code: string | undefined): code is PatientType => (PATIENT_TYPES as readonly (string | undefined)[]).includes(code);

/**
 * Each Schedule a search page matched, with its Locations and provider; see
 * {@link Haau3.scheduleViews}.
 */
export function scheduleViews(page: Bundle): ScheduleView[] {
  const holders: Holders = new Map();
  return matchesIn(page, "Schedule").map((schedule) => reached(page, holders, schedule));
}

/** Each Slot a search page matched, with its Schedule, Locations and provider; see {@link Haau3.slotViews}. */
export function slotViews(page: Bundle): SlotView[] {
  const holders: Holders = new Map();
  return matchesIn(page, "Slot").map((slot) => {
    const schedule = follow(page, holders, slot.schedule, slot, ["Schedule"]);
    if (!schedule) {
      throw new Haau3Error(
        "A Slot in this page names a Schedule the page does not hold. Every Slot names one, and a search with its includes " +
          "holds it: search with searchSlotWithIncludes, or send _include=Slot:schedule.",
      );
    }
    return {
      slot,
      ...reached(page, holders, schedule),
      bookingLink: extensionValue(slot, BOOKING_DEEP_LINK, (e) => e.valueUrl),
      bookingPhone: extensionValue(slot, BOOKING_PHONE, (e) => e.valueContactPoint?.value),
      patientType: extensionValue(slot, PATIENT_TYPE, (e) =>
        e.valueCoding?.system === ACCEPTING_PATIENTS && isPatientType(e.valueCoding.code) ? e.valueCoding.code : undefined,
      ),
    };
  });
}

/** Whether a HealthcareService says it is a pharmacy: category `pharm`, as the API serves every pharmacy. */
function isPharmacy(service: HealthcareService): boolean {
  return (service.category ?? []).some((concept) =>
    (concept.coding ?? []).some((coding) => coding.system === SERVICE_CATEGORY && coding.code === "pharm"),
  );
}

/** Whether a reference names an entry by its address, which a search's include brings: not `#id`, not an identifier alone. */
function namesAnEntry(reference: Reference | undefined): boolean {
  const target = reference?.reference;
  return typeof target === "string" && target !== "" && !target.startsWith("#");
}

/**
 * The resource a pharmacy names, of `type`. A pharmacy naming one the page holds no entry for was
 * searched without its includes, and that throws, naming the fix; a resource of another type is left
 * out. Any other service leaves out a resource the page does not hold.
 */
function reach<K extends "Organization" | "Location">(
  page: Bundle,
  holders: Holders,
  reference: Reference | undefined,
  service: HealthcareService,
  type: K,
  pharmacy: boolean,
): Extract<FhirResource, { resourceType: K }> | undefined {
  const found = find(page, holders, reference, service);
  if (found === undefined && pharmacy && namesAnEntry(reference)) {
    throw new Haau3Error(
      `A pharmacy in this page names ${type === "Organization" ? "an Organization" : "a Location"} the page does not hold. A pharmacy ` +
        "search with its includes holds each pharmacy's Organization and store: search with searchHealthcareServiceWithIncludes, " +
        "or send _include=HealthcareService:organization and _include=HealthcareService:location.",
    );
  }
  return ofType(found, [type]);
}

/** A non-empty string, or undefined. */
const text = (value: string | undefined): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

/** The first phone number among telecoms, in order. */
function firstPhone(...telecoms: (ContactPoint[] | undefined)[]): string | undefined {
  for (const telecom of telecoms) {
    for (const point of telecom ?? []) {
      if (point.system === "phone" && text(point.value)) return point.value;
    }
  }
  return undefined;
}

/** The Part D Listing's three parts, from the first of its extensions that carries all three. */
function partDListing(service: HealthcareService): PartDListing | undefined {
  return extensionValue(service, PART_D_LISTING, (extension) => {
    const part = (url: string) => (extension.extension ?? []).find((sub) => sub.url === url);
    const listed = part("listed")?.valueBoolean;
    const asOf = text(part("asOf")?.valueDate);
    const contractYear = text(part("contractYear")?.valueDate);
    return typeof listed === "boolean" && asOf !== undefined && contractYear !== undefined ? { listed, asOf, contractYear } : undefined;
  });
}

/** The networks a service's Network References name, each once; a reference naming no Organization by id is left out. */
function networksOf(service: HealthcareService): PharmacyNetwork[] {
  const networks: PharmacyNetwork[] = [];
  for (const extension of service.extension ?? []) {
    if (extension.url !== NETWORK_REFERENCE) continue;
    const target = extension.valueReference?.reference;
    const id = typeof target === "string" ? ORGANIZATION_ID.exec(target)?.[1] : undefined;
    if (id === undefined || networks.some((network) => network.id === id)) continue;
    const partD = PART_D_NETWORK_ID.exec(id);
    networks.push({
      id,
      name: text(extension.valueReference?.display),
      plan: partD?.[1],
      kind: partD?.[2] as PartDNetworkKind | undefined,
    });
  }
  return networks;
}

/** Each HealthcareService a search page matched, as a pharmacy's row; see {@link Haau3.pharmacyViews}. */
export function pharmacyViews(page: Bundle): PharmacyView[] {
  const holders: Holders = new Map();
  return matchesIn(page, "HealthcareService").map((service) => {
    const pharmacy = isPharmacy(service);
    const organization = reach(page, holders, service.providedBy, service, "Organization", pharmacy);
    const locations: Location[] = [];
    for (const reference of service.location ?? []) {
      const location = reach(page, holders, reference, service, "Location", pharmacy);
      if (location) once(locations, location);
    }
    const networks = networksOf(service);
    const kinds = networks.flatMap((network) => (network.kind ? [network.kind] : []));
    return {
      npi: text(organization?.identifier?.find((identifier) => identifier.system === NPI_SYSTEM && text(identifier.value))?.value),
      name: text(service.name) ?? text(organization?.name),
      address: locations.find((location) => location.address)?.address ?? organization?.address?.[0],
      phone: firstPhone(service.telecom, ...locations.map((location) => location.telecom), organization?.telecom),
      active: service.active,
      specialties: (service.specialty ?? []).flatMap((concept) => (concept.coding ?? []).filter((coding) => coding.system === NUCC)),
      partD: partDListing(service),
      networks,
      preferred: kinds.length === 0 ? undefined : kinds.some((kind) => kind.startsWith("preferred-")),
      service,
      organization,
      locations,
    };
  });
}

/**
 * Refuses an include passed to a helper anyway, from code the types do not check, rather than
 * replacing it, since the call would then answer something other than what its caller wrote.
 */
export function refuseIncludes(helper: string, plain: string, params: object | undefined): void {
  const given = (params ?? {}) as Record<string, unknown>;
  for (const name of ["_include", "_include:iterate"]) {
    if (given[name] !== undefined) {
      throw new Haau3Error(`${helper} sends every include its search serves, so it takes no ${name}: to send your own, call ${plain}.`);
    }
  }
}
