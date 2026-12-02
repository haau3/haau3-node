export { Haau3 } from "./client.js";
export { APIPromise, type ResponseMeta, type WithResponse } from "./api-promise.js";
export {
  AuthError,
  ForbiddenError,
  Haau3Error,
  NoAnswerError,
  RefusedError,
  type ClientErrorCode,
  type Haau3ErrorJSON,
  type NoAnswerReason,
} from "./errors.js";
export { markAsTestData } from "./testData.js";
export { escapeSearchValue, searchToken } from "./search.js";
export type {
  AppInfo,
  CallOptions,
  ClientOptions,
  Environment,
  FetchOptions,
  PostOptions,
  QueryValue,
  RawRequest,
  RawResponse,
  RequestOptions,
} from "./transport.js";
export type { BodyOf, HeaderOf, OperationId, QueryOf, ResponseOf } from "./operations.js";
export type { RequestBundle, RequestBundleEntry, RequestParameter, RequestParameters, RequestResource } from "./request.js";
export type { BatchEntry, BatchResult, BatchResults } from "./batch.js";
export { nextCursor, outcomesIn as outcomes, type ResolveOptions, type ResourceOf, type ResourceType } from "./bundles.js";
export {
  NDC_SYSTEM,
  parameter,
  parameters,
  reviewFlags,
  RXNORM_SYSTEM,
  structureDosageRequest,
  type DosageReview,
  type ReviewFlag,
  type StructureDosageInput,
} from "./parameters.js";
export {
  designations,
  lookupResult,
  PREFERRED_FOR_LANGUAGE_USE,
  SYNONYM_USE,
  validationResult,
  type Designation,
  type DesignationFilter,
  type DesignationUse,
  type LookupResult,
  type Property,
  type PropertyParts,
  type ValidationResult,
} from "./terminology.js";
export {
  pharmacyViews,
  scheduleViews,
  slotViews,
  type PartDListing,
  type PartDNetworkKind,
  type PatientType,
  type PharmacyNetwork,
  type PharmacyView,
  type ScheduleView,
  type SearchHealthcareServiceWithIncludesParams,
  type SearchScheduleWithIncludesParams,
  type SearchSlotWithIncludesParams,
  type SlotView,
} from "./views.js";
export type { BatchBuilder } from "./generated/batch.js";
export type * from "./generated/types.js";
export { VERSION } from "./version.js";
export { SPEC_VERSION } from "./generated/spec-version.js";
/** @types/fhir's R4 types, as `fhir4.InsurancePlan` and so on, which every FHIR answer is typed with. */
export type * as fhir4 from "fhir/r4.js";
