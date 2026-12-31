import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import { resolveAppointmentProvidersFromDischarge } from "@/lib/fhir-provider-resolution.functions";
import { useFhirAppointments, conceptListText, isRecallAppointment, type FhirAppointment } from "@/lib/fhir-live";
import { useActiveMrn } from "../_shared/use-active-mrn";
import type { AppointmentRow } from "./types";

/** AppointmentRow plus a client-side-only flag (never persisted) marking a
 * spehr-originated post-discharge recall Appointment, so the UI can show a
 * "Hospital recall" chip. */
export type AppointmentRowWithMeta = AppointmentRow & { isRecall?: boolean };

/**
 * Subscribes to the active patient's scheduled and proposed appointments.
 * Merges the local Supabase mirror with the live FHIR /Appointment feed so
 * SPEHR-originated bookings (or fresh MySPEHR PUTs) show up regardless of
 * which side wrote them.
 */
/**
 * Pick the provider participant out of a FHIR Appointment, skipping the
 * patient (and the location, if it's modeled as a participant rather than
 * the top-level `location` field).
 *
 * QA finding H11: the old version here was
 * `.find((p) => p.actor?.reference?.startsWith("Practitioner/") ||
 * p.actor?.display)`. Both myspehr's own writes (appointments.tsx) and
 * spehr's outbound push (`buildAppointment` in fhir-outbound-poll) put the
 * practitioner in a participant with NO `reference` at all (just a
 * `display`) — so the `||` fell through to "first participant with any
 * display", which is the PATIENT (always listed first, and always has a
 * display). That's why a confirmed appointment showed the patient's own
 * name as "Provider:". Exclude the patient (and location) explicitly
 * instead of trying to positively identify "the practitioner one".
 */
function findProviderParticipant(
  participants: FhirAppointment["participant"],
): { reference?: string; display?: string; type?: string } | null {
  for (const p of participants ?? []) {
    const ref = p.actor?.reference ?? "";
    const type = p.actor?.type;
    if (ref.startsWith("Patient/") || type === "Patient") continue;
    if (ref.startsWith("Location/") || type === "Location") continue;
    if (p.actor) return p.actor;
  }
  return null;
}

function fhirToRow(a: FhirAppointment): AppointmentRowWithMeta {
  const start = a.start ?? new Date().toISOString();
  const providerParticipant = findProviderParticipant(a.participant);
  return {
    id: a.id,
    patient_mrn: (a.participant ?? [])
      .map((p) => p.actor?.reference ?? "")
      .find((r) => r.startsWith("Patient/"))
      ?.replace("Patient/", "") ?? "",
    scheduled_for: start,
    status: (a.status ?? "proposed") as AppointmentRow["status"],
    reason: a.description ?? conceptListText(a.serviceType) ?? null,
    description: a.description ?? null,
    appointment_type: conceptListText(a.serviceType) || null,
    provider: providerParticipant?.display ?? null,
    location: a.location?.[0]?.display ?? null,
    notes: a.comment ?? null,
    fhir_id: a.id,
    created_at: null as unknown as string,
    updated_at: null as unknown as string,
    isRecall: isRecallAppointment(a),
  } as AppointmentRowWithMeta;
}

export function useAppointments() {
  const mrn = useActiveMrn();
  const resolveProviders = useServerFn(resolveAppointmentProvidersFromDischarge);
  const attemptedProviderResolution = useRef<Set<string>>(new Set());
  const [rows, setRows] = useState<AppointmentRowWithMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [localFailed, setLocalFailed] = useState(false);
  const activeMrn = useRef<string | null>(null);

  const fhirQ = useFhirAppointments(mrn);

  const fetchRows = useCallback(async (m: string): Promise<AppointmentRow[]> => {
    const { data, error } = await supabase
      .from("appointments")
      .select("*")
      .eq("patient_mrn", m)
      .order("scheduled_for", { ascending: true });
    if (error) throw error;
    return data ?? [];
  }, []);

  const load = useCallback(async (m: string) => {
    let rows: AppointmentRow[];
    try {
      rows = await fetchRows(m);
    } catch (e) {
      console.error("[appointments] saved visits did not load", e);
      if (activeMrn.current !== m) return;
      // Keep whatever is already on screen; the page says it may be out of date.
      setLocalFailed(true);
      setLoading(false);
      return;
    }
    if (activeMrn.current !== m) return;
    setRows(rows);
    setLocalFailed(false);
    setLoading(false);
    if (!rows.some((row) => !row.provider) || attemptedProviderResolution.current.has(m)) return;
    attemptedProviderResolution.current.add(m);
    // Filling in a missing provider name is a bonus: the visits are already shown.
    try {
      const result = await resolveProviders({ data: { mrn: m } });
      if (result.provider && result.updated > 0) {
        const updated = await fetchRows(m);
        if (activeMrn.current === m) setRows(updated);
      }
    } catch (e) {
      console.error("[appointments] provider lookup failed", e);
    }
  }, [fetchRows, resolveProviders]);

  useEffect(() => {
    activeMrn.current = mrn;
    setRows([]);
    setLocalFailed(false);
    if (!mrn) {
      setLoading(false);
      return;
    }
    setLoading(true);
    void load(mrn);
    const channel = supabase
      .channel(`appointments-${mrn}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "appointments",
          filter: `patient_mrn=eq.${mrn}`,
        },
        () => void load(mrn),
      )
      .subscribe();
    const interval = window.setInterval(() => void load(mrn), 20_000);
    return () => {
      void supabase.removeChannel(channel);
      window.clearInterval(interval);
    };
  }, [mrn, load]);

  const appointments = useMemo(() => {
    const byKey = new Map<string, AppointmentRowWithMeta>();
    for (const r of rows) {
      const k = r.fhir_id ?? r.id;
      byKey.set(k, r);
    }
    for (const a of fhirQ.data ?? []) {
      const k = a.id;
      // Prefer FHIR-derived status (fresher) but keep local-only fields.
      const local = byKey.get(k);
      const fhirRow = fhirToRow(a);
      byKey.set(k, local ? { ...local, ...fhirRow, notes: local.notes ?? fhirRow.notes } : fhirRow);
    }
    return Array.from(byKey.values()).sort(
      (a, b) => new Date(a.scheduled_for).getTime() - new Date(b.scheduled_for).getTime(),
    );
  }, [rows, fhirQ.data]);

  // A query that has never succeeded drops its error while it tries again; keep
  // counting it as failed so the page doesn't flip back to "loading" each time.
  const fhirFailed = !!fhirQ.error || (!fhirQ.data && fhirQ.errorUpdateCount > 0);

  return {
    mrn,
    appointments,
    // Until both sources have answered, an empty list doesn't mean "no visits".
    loading: loading || (fhirQ.isLoading && !fhirFailed),
    /** At least one of the two sources could not be read. */
    failed: localFailed || fhirFailed,
    isFetching: fhirQ.isFetching,
    refresh: () => Promise.all([mrn ? load(mrn) : Promise.resolve(), fhirQ.refresh()]),
  };
}
