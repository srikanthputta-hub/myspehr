import { createFileRoute } from "@tanstack/react-router";
import { BedDouble } from "lucide-react";
import {
  DetailPageShell,
  CardShell,
  LoadError,
  StatusBadge,
  sectionColors,
} from "@/components/spehr-ui";
import { LiveMeta } from "@/components/live-meta";
import { Skeleton } from "@/components/ui/skeleton";
import { useActiveMrn } from "@/features/_shared/use-active-mrn";
import { useFhirEncounters, conceptListText, type FhirEncounter } from "@/lib/fhir-live";

export const Route = createFileRoute("/admissions")({
  head: () => ({ meta: [{ title: "Admissions — My SPEHR Link" }] }),
  component: AdmissionsPage,
});

const TYPE_COLOR: Record<string, string> = {
  inpatient: "oklch(0.62 0.13 200)",
  imp: "oklch(0.62 0.13 200)",
  outpatient: "oklch(0.72 0.08 185)",
  amb: "oklch(0.72 0.08 185)",
  emergency: "oklch(0.65 0.18 25)",
  emer: "oklch(0.65 0.18 25)",
};

const CLASS_LABEL: Record<string, string> = {
  IMP: "Inpatient",
  AMB: "Outpatient",
  EMER: "Emergency",
};

function fmt(iso: string | undefined) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function encounterType(e: FhirEncounter): string {
  const code = e.class?.code ?? "";
  return (
    conceptListText(e.type) || e.class?.display || CLASS_LABEL[code.toUpperCase()] || code
  );
}

// QA L23: the page used to interpolate the raw FHIR Encounter.status code
// (e.g. "finished") straight into the UI. These are the standard FHIR
// encounter-status codes — map each to a label a patient would understand.
const ENCOUNTER_STATUS_LABEL: Record<string, string> = {
  planned: "Scheduled",
  arrived: "Checked in",
  triaged: "Triaged",
  "in-progress": "In progress",
  onleave: "On leave",
  finished: "Discharged",
  cancelled: "Cancelled",
  "entered-in-error": "Entered in error",
  unknown: "Status unknown",
};

function encounterStatusLabel(status?: string): string {
  if (!status) return "";
  const known = ENCOUNTER_STATUS_LABEL[status.toLowerCase()];
  if (known) return known;
  // Fall back to a readable version of whatever code shows up (e.g.
  // "my-custom-status" → "My custom status") rather than hiding it.
  const spaced = status.replace(/[-_]+/g, " ").trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** "3 days 4 hours" / "6 hours" style length-of-stay, or null when either end of the stay
 * is missing/unparseable. Shown alongside the discharge date (QA L23: the
 * page previously showed neither). */
function lengthOfStay(startIso?: string, endIso?: string): string | null {
  if (!startIso || !endIso) return null;
  const start = new Date(startIso).getTime();
  const end = new Date(endIso).getTime();
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return null;
  const totalHours = Math.round((end - start) / 3_600_000);
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  if (totalHours === 0) return "less than an hour";
  const count = (n: number, unit: string) => (n ? `${n} ${unit}${n === 1 ? "" : "s"}` : "");
  return [count(days, "day"), count(hours, "hour")].filter(Boolean).join(" ");
}

/** The stay in plain words, one fact per line, without repeating a date or a status. */
function stayLines(e: FhirEncounter): string[] {
  const status = e.status?.toLowerCase();
  const statusLabel = encounterStatusLabel(e.status);
  const start = e.period?.start ? fmt(e.period.start) : "";
  if (status === "planned") return [start ? `Scheduled for ${start}` : "Scheduled"];
  if (status === "cancelled" || status === "entered-in-error")
    return [start ? `${statusLabel} · ${start}` : statusLabel];

  const admitted = start ? `Admitted ${start}` : "Admission date not recorded";
  if (e.period?.end) {
    const los = lengthOfStay(e.period.start, e.period.end);
    return [admitted, `Discharged ${fmt(e.period.end)}`, ...(los ? [`Length of stay: ${los}`] : [])];
  }
  if (status === "finished") return [admitted, "Discharged, date not recorded"];
  if (!status || status === "unknown") return statusLabel ? [admitted, statusLabel] : [admitted];
  return [admitted, status === "in-progress" ? "Not yet discharged" : `${statusLabel} · not yet discharged`];
}

function AdmissionsPage() {
  const mrn = useActiveMrn();
  const q = useFhirEncounters(mrn);
  const encounters = q.data ?? [];
  // A query that has never succeeded drops its error while it tries again.
  const failed = !!q.error || (!q.data && q.errorUpdateCount > 0);

  return (
    <DetailPageShell
      title="Admissions"
      subtitle="Hospital stays & visits"
      icon={BedDouble}
      color={sectionColors.admissions}
    >
      <LiveMeta
        updatedAt={q.dataUpdatedAt}
        onRefresh={q.refresh}
        isFetching={q.isFetching}
        failed={failed}
      />
      {failed && !q.data ? (
        <LoadError what="your hospital stays" onRetry={q.refresh} retrying={q.isFetching} />
      ) : q.isLoading ? (
        <div className="space-y-3">
          {[0, 1].map((i) => (
            <Skeleton key={i} className="h-24 w-full rounded-2xl" />
          ))}
        </div>
      ) : encounters.length === 0 ? (
        <p className="text-sm text-muted-foreground">No hospital stays or visits on file yet.</p>
      ) : (
        <div className="space-y-3">
          {encounters.map((e) => {
            const type = encounterType(e);
            const color = TYPE_COLOR[type.toLowerCase()] ?? sectionColors.admissions;
            const reason = conceptListText(e.reasonCode) || "Hospital visit";
            const facility = e.serviceProvider?.display || e.location?.[0]?.location?.display || "";
            return (
              <CardShell key={e.id} icon={BedDouble} color={color} title={reason}>
                <div className="space-y-1.5">
                  {type && <StatusBadge label={type} color={color} />}
                  {facility && <p className="text-sm break-words">{facility}</p>}
                  {stayLines(e).map((line) => (
                    <p key={line} className="text-xs text-muted-foreground">
                      {line}
                    </p>
                  ))}
                </div>
              </CardShell>
            );
          })}
        </div>
      )}
    </DetailPageShell>
  );
}
