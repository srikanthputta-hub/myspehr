import { useSharedPatientData } from "../_shared/patient-data-store";
import { useActiveMrn } from "../_shared/use-active-mrn";
import {
  useFhirMedications,
  useFhirComposition,
  useFhirObservationsAll,
} from "@/lib/fhir-live";

export interface ProviderItem {
  id: string;
  name: string;
  role: string;
  organization?: string | null;
  isFallback?: boolean;
}

function slug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

const NON_HUMAN_PATTERNS = [
  /central laboratory/i,
  /^lab(oratory)?$/i,
  /radiology/i,
  /pharmacy/i,
  /imaging/i,
  /support desk/i,
  /system/i,
  /^unknown$/i,
  // QA L25: automation/process names that showed up in MedicationRequest
  // .requester, Composition.author, etc. and passed the two-capitalized-
  // tokens heuristic below (e.g. "Auto Doc", "Admission Intake" are both
  // two properly-capitalized English words) — they're not clinicians and
  // must never be presented in the patient-facing "Care team" list under a
  // clinical role like "Prescriber" or "Discharging Physician".
  /\bauto\b/i,
  /\bbot\b/i,
  /\bengine\b/i,
  /\bintake\b/i,
  /\badmission\b/i,
  /\bautomation\b/i,
  /\bcoding\s+engine\b/i,
  /\bai\b/i,
  /^s\.?p\.?e\.?h\.?r\b/i, // self-referential "S.P.E.H.R ..." process names
];

function looksLikePerson(name: string | undefined | null): boolean {
  if (!name) return false;
  const trimmed = name.trim();
  if (trimmed.length < 3) return false;
  if (NON_HUMAN_PATTERNS.some((r) => r.test(trimmed))) return false;
  // Accept if it has a Dr. prefix or two capitalized tokens.
  if (/\bdr\.?\b/i.test(trimmed)) return true;
  const tokens = trimmed.replace(/[,.]/g, "").split(/\s+/).filter(Boolean);
  const caps = tokens.filter((t) => /^[A-Z][a-zA-Z'-]+$/.test(t));
  return caps.length >= 2;
}

function normalizeName(name: string): string {
  return name.trim().replace(/[,;]+$/, "").replace(/\s+/g, " ");
}

/** Someone who recorded a result or a reading may be a doctor, a nurse or a lab
 * technician; go by the letters after the name rather than guessing. */
function performerRole(name: string | undefined): string {
  if (/\b(CLT|MLT|MLS|CLS)\b/.test(name ?? "")) return "Lab technician";
  if (/\b(RN|LPN|LVN|BSN|MSN)\b/.test(name ?? "")) return "Nurse";
  if (/\bdr\b|\b(md|do|mbbs)$/i.test((name ?? "").trim())) return "Attending";
  return "Care team member";
}

/**
 * Care team for the active MRN. Priority order:
 *   1. Discrete FHIR CareTeam.participant (via local snapshot).
 *   2. Human names parsed out of MedicationRequest.requester,
 *      Observation.performer, and Composition.author.
 *   3. Hospital support-desk fallback derived from encounter facility.
 */
export function useProviders(): {
  providers: ProviderItem[];
  loading: boolean;
  /** Part or all of the care team could not be read. */
  failed: boolean;
  isFetching: boolean;
  refresh: () => Promise<unknown>;
} {
  const mrn = useActiveMrn();
  const { careTeam, encounters, loading } = useSharedPatientData(mrn);
  const medsQ = useFhirMedications(mrn);
  const compsQ = useFhirComposition(mrn);
  const obsQ = useFhirObservationsAll(mrn);

  const queries = [medsQ, compsQ, obsQ];
  const isFetching = queries.some((q) => q.isFetching);
  const refresh = () => Promise.all(queries.map((q) => q.refresh()));
  // A query that has never succeeded drops its error while it tries again.
  const hasFailed = (q: (typeof queries)[number]) =>
    !!q.error || (!q.data && q.errorUpdateCount > 0);
  const failed = queries.some(hasFailed);
  const stillLoading = queries.some((q) => q.isLoading && !hasFailed(q));

  // 1) Discrete CareTeam
  if (careTeam.length > 0) {
    const seen = new Set<string>();
    const providers: ProviderItem[] = [];
    for (const m of careTeam) {
      // Same non-human filter as the parsed path below (QA L25) — a
      // discrete CareTeam resource can carry an automation participant
      // too, and it shouldn't be shown to the patient as a clinician here
      // either just because it came from a more "trusted" FHIR resource.
      if (NON_HUMAN_PATTERNS.some((r) => r.test(m.name.trim()))) continue;
      const id = slug(m.name) || slug(m.member_key);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      providers.push({
        id,
        name: m.name,
        role: m.role?.trim() || "Care team member",
        organization: m.organization,
      });
    }
    if (providers.length > 0) return { providers, loading, failed: false, isFetching, refresh };
  }

  // 2) Expanded human-name parse
  const parsed: ProviderItem[] = [];
  const seenIds = new Set<string>();

  const add = (rawName: string | undefined | null, role: string, organization?: string | null) => {
    if (!looksLikePerson(rawName)) return;
    const name = normalizeName(rawName!);
    const id = slug(name);
    if (!id || seenIds.has(id)) return;
    seenIds.add(id);
    parsed.push({ id, name, role, organization: organization ?? null });
  };

  for (const m of medsQ.data ?? []) {
    add(m.requester?.display, "Prescriber");
  }
  for (const c of compsQ.data ?? []) {
    for (const author of c.author ?? []) {
      add(author.display, "Discharging Physician");
    }
  }
  for (const o of obsQ.data ?? []) {
    const performers = (o as unknown as { performer?: Array<{ display?: string; reference?: string }> }).performer ?? [];
    for (const p of performers) {
      add(p.display, performerRole(p.display));
    }
  }

  if (parsed.length > 0) {
    return {
      providers: parsed,
      loading: stillLoading,
      failed,
      isFetching,
      refresh,
    };
  }

  // 3) Hospital support-desk fallback
  const facility =
    encounters.find((e) => e.facility?.trim())?.facility?.trim() ?? null;
  const fallbackName = facility
    ? `${facility} Support Desk`
    : "Hospital Support Desk";

  return {
    providers: [
      {
        id: "support-desk",
        name: fallbackName,
        role: "Patient support",
        organization: facility,
        isFallback: true,
      },
    ],
    loading: stillLoading,
    failed,
    isFetching,
    refresh,
  };
}
