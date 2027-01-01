/**
 * Live FHIR reads via the /api/fhir-proxy route. Every clinical page reads
 * from here so SPEHR-side writes appear within the same ~30–60s window
 * Medblocks already provides. No local Supabase snapshot involved.
 */
import { useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useCallback } from "react";
import { fhirProxy } from "./fhir-proxy-client";

/* ------------ FHIR resource types (only the fields we use) ------------- */

export interface FhirBundle<T> {
  resourceType: "Bundle";
  entry?: Array<{ resource?: T }>;
}

export interface FhirMeta {
  lastUpdated?: string;
  tag?: Array<{ system?: string; code?: string }>;
}

export interface FhirPatient {
  resourceType: "Patient";
  id: string;
  name?: Array<{ text?: string; given?: string[]; family?: string; use?: string }>;
  gender?: string;
  birthDate?: string;
  telecom?: Array<{ system?: string; value?: string; use?: string }>;
  address?: Array<{ text?: string; line?: string[]; city?: string; state?: string; postalCode?: string; country?: string }>;
  identifier?: Array<{ system?: string; value?: string }>;
  contact?: Array<{
    name?: { text?: string; given?: string[]; family?: string };
    telecom?: Array<{ system?: string; value?: string }>;
    relationship?: Array<{ text?: string; coding?: Array<{ display?: string }> }>;
  }>;
  meta?: FhirMeta;
}

export interface FhirCoding {
  system?: string;
  code?: string;
  display?: string;
}

export interface FhirCodeableConcept {
  text?: string;
  coding?: FhirCoding[];
}

export interface FhirMedicationRequest {
  resourceType: "MedicationRequest";
  id: string;
  status?: string; // active | on-hold | cancelled | completed | stopped | draft
  statusReason?: FhirCodeableConcept;
  intent?: string; // order | plan | proposal
  authoredOn?: string;
  medicationCodeableConcept?: FhirCodeableConcept;
  medicationReference?: { display?: string };
  dosageInstruction?: Array<{ text?: string }>;
  requester?: { display?: string; reference?: string };
  category?: FhirCodeableConcept[];
  meta?: FhirMeta;
}

export interface FhirCondition {
  resourceType: "Condition";
  id: string;
  code?: FhirCodeableConcept;
  clinicalStatus?: FhirCodeableConcept;
  verificationStatus?: FhirCodeableConcept;
  category?: FhirCodeableConcept[];
  bodySite?: FhirCodeableConcept[];
  onsetDateTime?: string;
  recordedDate?: string;
  note?: Array<{ text?: string }>;
  meta?: FhirMeta;
}

export interface FhirAllergyIntolerance {
  resourceType: "AllergyIntolerance";
  id: string;
  code?: FhirCodeableConcept;
  criticality?: string;
  reaction?: Array<{
    manifestation?: FhirCodeableConcept[];
    severity?: string;
    description?: string;
  }>;
  clinicalStatus?: FhirCodeableConcept;
  meta?: FhirMeta;
}

export interface FhirObservationComponent {
  code?: FhirCodeableConcept;
  valueQuantity?: { value?: number; unit?: string };
  valueString?: string;
}

export interface FhirObservation {
  resourceType: "Observation";
  id: string;
  status?: string;
  code?: FhirCodeableConcept;
  category?: FhirCodeableConcept[];
  effectiveDateTime?: string;
  issued?: string;
  valueQuantity?: { value?: number; unit?: string };
  valueString?: string;
  valueCodeableConcept?: FhirCodeableConcept;
  component?: FhirObservationComponent[];
  referenceRange?: Array<{ low?: { value?: number; unit?: string }; high?: { value?: number; unit?: string }; text?: string }>;
  interpretation?: FhirCodeableConcept[];
  performer?: Array<{ display?: string; reference?: string }>;
  meta?: FhirMeta;
}

export interface FhirEncounter {
  resourceType: "Encounter";
  id: string;
  status?: string;
  class?: { code?: string; display?: string };
  type?: FhirCodeableConcept[];
  period?: { start?: string; end?: string };
  reasonCode?: FhirCodeableConcept[];
  location?: Array<{ location?: { display?: string } }>;
  serviceProvider?: { display?: string };
  meta?: FhirMeta;
}

export interface FhirCompositionSection {
  title?: string;
  code?: FhirCodeableConcept;
  text?: { status?: string; div?: string };
  section?: FhirCompositionSection[];
  entry?: Array<{ reference?: string; display?: string }>;
}

export interface FhirComposition {
  resourceType: "Composition";
  id: string;
  status?: string;
  date?: string;
  title?: string;
  type?: FhirCodeableConcept;
  section?: FhirCompositionSection[];
  author?: Array<{ display?: string; reference?: string }>;
  meta?: FhirMeta;
}

export interface FhirAppointment {
  resourceType: "Appointment";
  id: string;
  status?: string;
  description?: string;
  appointmentType?: FhirCodeableConcept;
  serviceType?: FhirCodeableConcept[];
  start?: string;
  end?: string;
  comment?: string;
  participant?: Array<{
    actor?: { reference?: string; display?: string; type?: string };
    status?: string;
  }>;
  location?: Array<{ display?: string }>;
  meta?: FhirMeta;
}

/** True for a spehr-originated post-discharge recall Appointment (Phase D):
 * appointmentType coded v2-0276 FOLLOWUP, or the `urn:spehr:appointment-origin`
 * tag set to `recall`. */
export function isRecallAppointment(a: FhirAppointment): boolean {
  const typeCode = a.appointmentType?.coding?.some((c) => c.code === "FOLLOWUP");
  const originTag = (a.meta?.tag ?? []).some(
    (t) => t.system === "urn:spehr:appointment-origin" && t.code === "recall",
  );
  return !!typeCode || originTag;
}

export interface FhirExtension {
  url?: string;
  valueString?: string;
  valueDecimal?: number;
  valueMoney?: { value?: number; currency?: string };
}

export interface FhirChargeItem {
  resourceType: "ChargeItem";
  id: string;
  status?: string;
  code?: FhirCodeableConcept;
  subject?: { reference?: string };
  quantity?: { value?: number };
  priceOverride?: { value?: number; currency?: string };
  extension?: FhirExtension[];
  supportingInformation?: Array<{ reference?: string }>;
  performer?: Array<{ actor?: { display?: string; reference?: string } }>;
  meta?: FhirMeta;
}

export interface FhirInvoiceFull {
  resourceType: "Invoice";
  id: string;
  status?: string;
  date?: string;
  totalGross?: { value?: number; currency?: string };
  totalNet?: { value?: number; currency?: string };
  identifier?: Array<{ value?: string; system?: string }>;
  type?: FhirCodeableConcept;
  issuer?: { display?: string; reference?: string };
  subject?: { reference?: string; display?: string };
  meta?: FhirMeta;
}

export interface FhirDocumentReference {
  resourceType: "DocumentReference";
  id: string;
  status?: string;
  date?: string;
  description?: string;
  type?: FhirCodeableConcept;
  content?: Array<{ attachment?: { contentType?: string; url?: string; data?: string; title?: string } }>;
  meta?: FhirMeta;
}

/* ---------- Utilities ---------- */

function entries<T>(bundle: FhirBundle<T> | null | undefined, kind: string): T[] {
  return (bundle?.entry ?? [])
    .map((e) => e.resource)
    .filter((r): r is T => !!r && (r as { resourceType?: string }).resourceType === kind);
}

/** Strip XHTML narrative (`text.div`) into readable text. */
export function stripNarrative(div: string | undefined | null): string {
  if (!div) return "";
  return div
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Turn stripped narrative into an array of bullet-friendly lines. */
export function narrativeToLines(div: string | undefined | null): string[] {
  const text = stripNarrative(div);
  if (!text) return [];
  return text
    .split(/\n+|(?:^|\s)[•·]\s+/)
    .map((s) => s.replace(/^[-*·•\s]+/, "").trim())
    .filter(Boolean);
}

/* ---------- Generic hook ---------- */

interface UseLiveFhirOpts<TOut> {
  key: readonly unknown[];
  path: string;
  query?: Record<string, string | number | undefined | null>;
  select: (raw: unknown) => TOut;
  enabled?: boolean;
  refetchIntervalMs?: number;
}

export function useLiveFhir<TOut>(opts: UseLiveFhirOpts<TOut>): UseQueryResult<TOut, Error> & {
  refresh: () => Promise<unknown>;
  /** The latest read failed, or cannot run offline. Unlike `isError`, this stays true while a page
   * that never loaded is trying again, so its error does not blink away. */
  failed: boolean;
} {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: opts.key,
    enabled: opts.enabled ?? true,
    staleTime: 15_000,
    refetchOnWindowFocus: true,
    refetchInterval: opts.refetchIntervalMs ?? 30_000,
    queryFn: async () => {
      const res = await fhirProxy({ method: "GET", path: opts.path, query: opts.query });
      if (!res.ok) throw new Error(`FHIR ${res.status}: ${res.raw.slice(0, 200) || "request failed"}`);
      return opts.select(res.data);
    },
  });
  const refresh = useCallback(() => qc.invalidateQueries({ queryKey: opts.key }), [qc, opts.key]);
  // Paused: the phone is offline, so the read cannot even start.
  const failed = q.isError || q.isPaused || (q.data === undefined && q.errorUpdateCount > 0);
  return Object.assign(q, { refresh, failed });
}

/* ---------- Resource-specific helpers ---------- */

export function useFhirPatient(mrn: string | null) {
  return useLiveFhir<FhirPatient | null>({
    key: ["fhir", "Patient", mrn],
    path: `/Patient/${mrn ?? ""}`,
    enabled: !!mrn,
    select: (raw) =>
      raw && (raw as { resourceType?: string }).resourceType === "Patient"
        ? (raw as FhirPatient)
        : null,
  });
}

export function useFhirMedications(mrn: string | null) {
  return useLiveFhir<FhirMedicationRequest[]>({
    key: ["fhir", "MedicationRequest", mrn],
    path: "/MedicationRequest",
    query: { subject: `Patient/${mrn}`, _sort: "-authoredon", _count: 200 },
    enabled: !!mrn,
    select: (raw) => entries<FhirMedicationRequest>(raw as FhirBundle<FhirMedicationRequest>, "MedicationRequest"),
  });
}

export function useFhirConditions(mrn: string | null) {
  return useLiveFhir<FhirCondition[]>({
    key: ["fhir", "Condition", mrn],
    path: "/Condition",
    query: { subject: `Patient/${mrn}`, _count: 200 },
    enabled: !!mrn,
    select: (raw) => entries<FhirCondition>(raw as FhirBundle<FhirCondition>, "Condition"),
  });
}

export function useFhirAllergies(mrn: string | null) {
  return useLiveFhir<FhirAllergyIntolerance[]>({
    key: ["fhir", "AllergyIntolerance", mrn],
    path: "/AllergyIntolerance",
    query: { patient: `Patient/${mrn}`, _count: 200 },
    enabled: !!mrn,
    select: (raw) =>
      entries<FhirAllergyIntolerance>(raw as FhirBundle<FhirAllergyIntolerance>, "AllergyIntolerance"),
  });
}

export function useFhirVitals(mrn: string | null) {
  return useLiveFhir<FhirObservation[]>({
    key: ["fhir", "Observation", "vital-signs", mrn],
    path: "/Observation",
    query: { subject: `Patient/${mrn}`, category: "vital-signs", _sort: "-date", _count: 200 },
    enabled: !!mrn,
    select: (raw) => entries<FhirObservation>(raw as FhirBundle<FhirObservation>, "Observation"),
  });
}

export function useFhirLabs(mrn: string | null) {
  return useLiveFhir<FhirObservation[]>({
    key: ["fhir", "Observation", "laboratory", mrn],
    path: "/Observation",
    query: { subject: `Patient/${mrn}`, category: "laboratory", _sort: "-date", _count: 200 },
    enabled: !!mrn,
    select: (raw) => entries<FhirObservation>(raw as FhirBundle<FhirObservation>, "Observation"),
  });
}

export function useFhirEncounters(mrn: string | null) {
  return useLiveFhir<FhirEncounter[]>({
    key: ["fhir", "Encounter", mrn],
    path: "/Encounter",
    query: { subject: `Patient/${mrn}`, _sort: "-date", _count: 100 },
    enabled: !!mrn,
    select: (raw) => entries<FhirEncounter>(raw as FhirBundle<FhirEncounter>, "Encounter"),
  });
}

export function useFhirComposition(mrn: string | null) {
  return useLiveFhir<FhirComposition[]>({
    key: ["fhir", "Composition", mrn],
    path: "/Composition",
    query: { subject: `Patient/${mrn}`, _sort: "-date", _count: 20 },
    enabled: !!mrn,
    select: (raw) => entries<FhirComposition>(raw as FhirBundle<FhirComposition>, "Composition"),
  });
}

export function useFhirDocumentReferences(mrn: string | null) {
  return useLiveFhir<FhirDocumentReference[]>({
    key: ["fhir", "DocumentReference", mrn],
    path: "/DocumentReference",
    query: { subject: `Patient/${mrn}`, _sort: "-date", _count: 50 },
    enabled: !!mrn,
    select: (raw) =>
      entries<FhirDocumentReference>(raw as FhirBundle<FhirDocumentReference>, "DocumentReference"),
  });
}

/* ---------- Field helpers ---------- */

export function conceptText(c?: FhirCodeableConcept | null): string {
  if (!c) return "";
  if (c.text) return c.text;
  const d = c.coding?.find((x) => x.display)?.display;
  return d ?? "";
}

export function conceptListText(list?: FhirCodeableConcept[] | null): string {
  if (!list?.length) return "";
  return list.map(conceptText).filter(Boolean).join(", ");
}

export function fhirName(p: FhirPatient | null | undefined): { full: string; first: string } {
  if (!p) return { full: "", first: "" };
  const official = p.name?.find((n) => n.use === "official") ?? p.name?.[0];
  if (!official) return { full: "", first: "" };
  const first = official.given?.[0] ?? "";
  const full = official.text ?? [official.given?.join(" "), official.family].filter(Boolean).join(" ");
  return { full: full || first || "", first: first || full || "" };
}

export function medicationName(m: FhirMedicationRequest): string {
  return (
    conceptText(m.medicationCodeableConcept) ||
    m.medicationReference?.display ||
    "Medication"
  );
}

/**
 * Group a MedicationRequest by SPEHR's clinical bucketing:
 *   - `active` + inpatient category → Administered (given during encounter)
 *   - `active` + no encounter link / outpatient category → Outpatient
 *   - anything else that isn't clearly outpatient → Prescribed
 * We only have `status` and free-text category to work with; use best effort.
 */
export type MedGroup = "administered" | "prescribed" | "outpatient";

export function medicationGroup(m: FhirMedicationRequest): MedGroup {
  const status = (m.status ?? "").toLowerCase();
  const cats = (m.category ?? []).map((c) => conceptText(c).toLowerCase());
  const isInpatient = cats.some((c) => c.includes("inpatient") || c.includes("discharge") === false && c.includes("hospital"));
  const isOutpatient = cats.some((c) => c.includes("outpatient") || c.includes("community") || c.includes("discharge"));
  // "stopped" is also how SPEHR sends an order it rejected (e.g. an allergy
  // conflict), so it must never read as a medicine the patient was given.
  if (status === "completed") return "administered";
  if (status === "active" && isInpatient) return "administered";
  if (status === "active" && isOutpatient) return "outpatient";
  if (status === "active") return "outpatient";
  return "prescribed";
}

export function useFhirAppointments(mrn: string | null) {
  return useLiveFhir<FhirAppointment[]>({
    key: ["fhir", "Appointment", mrn],
    path: "/Appointment",
    query: { patient: `Patient/${mrn}`, _sort: "-date", _count: 100 },
    enabled: !!mrn,
    select: (raw) => entries<FhirAppointment>(raw as FhirBundle<FhirAppointment>, "Appointment"),
  });
}

export function useFhirObservationsAll(mrn: string | null) {
  return useLiveFhir<FhirObservation[]>({
    key: ["fhir", "Observation", "all", mrn],
    path: "/Observation",
    query: { subject: `Patient/${mrn}`, _sort: "-date", _count: 500 },
    enabled: !!mrn,
    select: (raw) => entries<FhirObservation>(raw as FhirBundle<FhirObservation>, "Observation"),
  });
}

// QA L24: raw UCUM unit codes ("Cel", "mm[Hg]") were being shown verbatim
// instead of the human-readable symbols a patient expects.
const UCUM_UNIT_DISPLAY: Record<string, string> = {
  Cel: "°C",
  "[degF]": "°F",
  "mm[Hg]": "mmHg",
};

/** "37.4" + "Cel" → "37.4°C" (no space before a degree symbol); anything
 * else → "value unit" with the UCUM code swapped for its display form. */
function formatQuantity(value: number, unit: string | undefined): string {
  if (!unit) return `${value}`;
  if (unit === "Cel" || unit === "[degF]") {
    return `${value}${UCUM_UNIT_DISPLAY[unit]}`;
  }
  return `${value} ${UCUM_UNIT_DISPLAY[unit] ?? unit}`;
}

/** Observation value → single display string ("120/80 mmHg", "98 %"). */
export function observationValue(o: FhirObservation): string {
  if (o.valueQuantity?.value !== undefined) {
    return formatQuantity(o.valueQuantity.value, o.valueQuantity.unit);
  }
  if (o.valueString) return o.valueString;
  if (o.valueCodeableConcept) return conceptText(o.valueCodeableConcept);
  if (o.component?.length) {
    const quantities = o.component
      .map((c) => c.valueQuantity)
      .filter((q): q is { value?: number; unit?: string } => q?.value !== undefined);
    // Two same-unit components (the normal shape for a systolic/diastolic
    // blood-pressure panel) render as "120/80 mmHg", not "120 mmHg / 80
    // mmHg" — see combineBloodPressure below, which also funnels through
    // this same path for the two-separate-Observations case (QA L24).
    if (quantities.length === 2 && quantities[0].unit === quantities[1].unit) {
      const unit = quantities[0].unit;
      const display = unit ? ` ${UCUM_UNIT_DISPLAY[unit] ?? unit}` : "";
      return `${quantities[0].value}/${quantities[1].value}${display}`;
    }
    return o.component
      .map((c) => {
        if (c.valueQuantity?.value !== undefined) {
          return formatQuantity(c.valueQuantity.value, c.valueQuantity.unit);
        }
        return c.valueString ?? "";
      })
      .filter(Boolean)
      .join(" / ");
  }
  return "—";
}

/* ---------- Deduplication helpers ---------- */

/**
 * One row per medicine, status and instruction. SPEHR sends the same order
 * twice after discharge, "10 mg PO" and "10 mg PO Daily": when one instruction
 * is the start of the other, only the fuller one is kept.
 */
export function dedupeMedications(list: FhirMedicationRequest[]): FhirMedicationRequest[] {
  const sig = (m: FhirMedicationRequest) =>
    (m.dosageInstruction?.[0]?.text ?? "").toLowerCase().trim();
  const extendsSig = (long: string, short: string) =>
    long === short || short === "" || long.startsWith(`${short} `);
  const out: FhirMedicationRequest[] = [];
  for (const m of list) {
    const same = out.findIndex(
      (o) =>
        medicationName(o).toLowerCase().trim() === medicationName(m).toLowerCase().trim() &&
        (o.status ?? "").toLowerCase() === (m.status ?? "").toLowerCase() &&
        (extendsSig(sig(o), sig(m)) || extendsSig(sig(m), sig(o))),
    );
    if (same < 0) {
      out.push(m);
      continue;
    }
    const kept = out[same];
    const [full, other] = sig(m).length > sig(kept).length ? [m, kept] : [kept, m];
    out[same] = {
      ...full,
      authoredOn: full.authoredOn ?? other.authoredOn,
      requester: full.requester ?? other.requester,
    };
  }
  return out;
}

/**
 * Bare numeric/string value for dedup purposes — deliberately omits the
 * unit that `observationValue()` appends for display. Two Observation
 * resources for the same real result (e.g. one synced without a unit)
 * otherwise produce dedup keys of "14.6 g/dL" vs "14.6", which never
 * collide, so both rows survived `dedupeObservations()` (H6).
 */
function dedupeValueKey(o: FhirObservation): string {
  if (o.valueQuantity?.value !== undefined) return String(o.valueQuantity.value);
  if (o.valueString) return o.valueString;
  if (o.valueCodeableConcept) return conceptText(o.valueCodeableConcept);
  if (o.component?.length) {
    return o.component
      .map((c) =>
        c.valueQuantity?.value !== undefined
          ? String(c.valueQuantity.value)
          : (c.valueString ?? ""),
      )
      .filter(Boolean)
      .join(" / ");
  }
  return "";
}

/** How much usable detail an Observation carries — used to pick a winner
 * among duplicates instead of arbitrarily keeping whichever came first. */
function observationRichness(o: FhirObservation): number {
  let score = 0;
  if (o.valueQuantity?.unit) score++;
  if (o.referenceRange?.length) score++;
  if (o.interpretation?.length) score++;
  if (o.performer?.length) score++;
  return score;
}

export function dedupeObservations(list: FhirObservation[]): FhirObservation[] {
  const bestByKey = new Map<string, FhirObservation>();
  const order: string[] = [];
  for (const o of list) {
    const key = [
      conceptText(o.code).toLowerCase().trim(),
      o.effectiveDateTime ?? o.issued ?? "",
      dedupeValueKey(o),
    ].join("|");
    const existing = bestByKey.get(key);
    if (!existing) {
      bestByKey.set(key, o);
      order.push(key);
    } else if (observationRichness(o) > observationRichness(existing)) {
      // Same test/time/value as one already kept (a true duplicate) —
      // keep the more complete copy, e.g. the one that actually carries a
      // unit, instead of whichever duplicate happened to come first.
      bestByKey.set(key, o);
    }
  }
  return order.map((k) => bestByKey.get(k)!);
}

/* ---------- Vital-sign classification ---------- */

export type VitalKind = "hr" | "bp" | "rr" | "spo2" | "temp";

const LOINC_TO_VITAL: Record<string, VitalKind> = {
  "8867-4": "hr",
  "85354-9": "bp",
  "8480-6": "bp",
  "8462-4": "bp",
  "9279-1": "rr",
  "2708-6": "spo2",
  "59408-5": "spo2",
  "8310-5": "temp",
  "8331-1": "temp",
};

export const VITAL_LABEL: Record<VitalKind, string> = {
  hr: "Heart Rate",
  bp: "Blood Pressure",
  rr: "Respiratory Rate",
  spo2: "SpO₂",
  temp: "Body Temperature",
};

export function vitalKind(o: FhirObservation): VitalKind | null {
  const codes = o.code?.coding ?? [];
  for (const c of codes) {
    if (c.code && LOINC_TO_VITAL[c.code]) return LOINC_TO_VITAL[c.code];
  }
  const text = conceptText(o.code).toLowerCase();
  if (!text) return null;
  // Before "pulse": "Oxygen saturation … by Pulse oximetry" is not a heart
  // rate, while "Heart rate by Pulse oximetry" is.
  if (!/(heart|pulse|respiratory|resp) rate/.test(text) && /(oxygen|spo2|sp02|sao2|oximetry)/.test(text)) return "spo2";
  if (/(heart rate|pulse)/.test(text)) return "hr";
  if (/(blood pressure|systolic|diastolic|bp)/.test(text)) return "bp";
  if (/(respiratory rate|resp rate)/.test(text)) return "rr";
  if (/(temperature|temp)/.test(text)) return "temp";
  return null;
}

export function isVitalSign(o: FhirObservation): boolean {
  const cats = o.category ?? [];
  for (const cat of cats) {
    for (const c of cat.coding ?? []) {
      if (c.code === "vital-signs") return true;
    }
    if ((cat.text ?? "").toLowerCase().includes("vital")) return true;
  }
  return vitalKind(o) !== null;
}

const BP_LOINC = { systolic: "8480-6", diastolic: "8462-4" } as const;

function obsLoincCode(o: FhirObservation): string | null {
  return o.code?.coding?.find((c) => c.code)?.code ?? null;
}

/** Combine a separately-recorded systolic + diastolic Observation into one
 * synthetic Observation with both as `component`s, so `observationValue`
 * renders "120/80 mmHg" for it exactly like a real FHIR BP panel. QA L24:
 * spehr sometimes writes systolic (8480-6) and diastolic (8462-4) as two
 * independent Observation resources instead of one 85354-9 panel with
 * components — the old code mapped both codes to the same "bp" kind and
 * kept only whichever sorted first, silently dropping the other half of
 * the pair (rendering as a single bare number like "121 mm[Hg]"). */
function combineBloodPressure(
  systolic: FhirObservation | undefined,
  diastolic: FhirObservation | undefined,
): FhirObservation | null {
  if (!systolic && !diastolic) return null;
  const base = systolic ?? diastolic!;
  const sysQ = systolic?.valueQuantity;
  const diaQ = diastolic?.valueQuantity;
  if (sysQ?.value === undefined || diaQ?.value === undefined) {
    // Only one half was ever recorded — show it plainly instead of
    // fabricating a pair.
    return base;
  }
  return { ...base, valueQuantity: undefined, component: [{ valueQuantity: sysQ }, { valueQuantity: diaQ }] };
}

/** Return the latest single observation per canonical vital sign kind. */
export function latestVitalsByKind(list: FhirObservation[]): Array<{ kind: VitalKind; label: string; obs: FhirObservation }> {
  const sorted = [...list].sort((a, b) => {
    const ta = new Date(a.effectiveDateTime ?? a.issued ?? 0).getTime();
    const tb = new Date(b.effectiveDateTime ?? b.issued ?? 0).getTime();
    return tb - ta;
  });
  const seen = new Map<VitalKind, FhirObservation>();
  let latestSystolic: FhirObservation | undefined;
  let latestDiastolic: FhirObservation | undefined;
  for (const o of sorted) {
    const k = vitalKind(o);
    if (!k) continue;
    if (k === "bp") {
      const code = obsLoincCode(o);
      if (code === BP_LOINC.systolic) {
        if (!latestSystolic) latestSystolic = o;
        continue;
      }
      if (code === BP_LOINC.diastolic) {
        if (!latestDiastolic) latestDiastolic = o;
        continue;
      }
      // A panel-style Observation (85354-9) that already carries both
      // values via `component` — use it as-is.
      if (!seen.has("bp")) seen.set("bp", o);
      continue;
    }
    if (seen.has(k)) continue;
    seen.set(k, o);
  }
  if (!seen.has("bp")) {
    const combined = combineBloodPressure(latestSystolic, latestDiastolic);
    if (combined) seen.set("bp", combined);
  }
  const order: VitalKind[] = ["hr", "bp", "rr", "spo2", "temp"];
  return order
    .filter((k) => seen.has(k))
    .map((k) => ({ kind: k, label: VITAL_LABEL[k], obs: seen.get(k)! }));
}

/** Up to `limit` numeric readings for a vital kind, oldest → newest, for a
 * lightweight trend sparkline (QA L24 asked to show a short history where
 * simple — this reuses the vitals/observations already fetched for the
 * page, no extra network round trip). For "bp" the trend line follows the
 * systolic value, matching the larger number shown in "120/80 mmHg". */
export function vitalHistoryPoints(
  list: FhirObservation[],
  kind: VitalKind,
  limit = 12,
): Array<{ t: number; v: number }> {
  const points: Array<{ t: number; v: number }> = [];
  for (const o of list) {
    if (vitalKind(o) !== kind) continue;
    const t = new Date(o.effectiveDateTime ?? o.issued ?? "").getTime();
    if (Number.isNaN(t)) continue;
    let v: number | undefined;
    if (kind === "bp") {
      if (obsLoincCode(o) === BP_LOINC.diastolic) continue;
      v = o.valueQuantity?.value ?? o.component?.[0]?.valueQuantity?.value;
    } else {
      v = o.valueQuantity?.value;
    }
    if (v === undefined || Number.isNaN(v)) continue;
    points.push({ t, v });
  }
  points.sort((a, b) => a.t - b.t);
  const deduped = points.filter((p, i) => i === 0 || p.t !== points[i - 1].t);
  return deduped.slice(-limit);
}
