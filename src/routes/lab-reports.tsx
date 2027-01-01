import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { FlaskConical } from "lucide-react";
import { DetailPageShell, CardShell, LoadError, sectionColors } from "@/components/spehr-ui";
import { LiveMeta } from "@/components/live-meta";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { useActiveMrn } from "@/features/_shared/use-active-mrn";
import {
  useFhirLabs,
  conceptText,
  conceptListText,
  dedupeObservations,
  type FhirObservation,
} from "@/lib/fhir-live";

export const Route = createFileRoute("/lab-reports")({
  head: () => ({ meta: [{ title: "Lab Reports — My SPEHR Link" }] }),
  component: LabReportsPage,
});

function fmt(iso?: string) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

type LabSeverity = "critical" | "abnormal";

/**
 * Compare a numeric result against its own FHIR referenceRange. Returns
 * null when the value is inside the range (or there's nothing numeric to
 * compare), "abnormal" when it's outside, "critical" when it's far
 * outside (>80% of the range's span beyond the boundary) — mirroring the
 * H/HH, L/LL grading convention.
 *
 * This is authoritative over the upstream `interpretation` coding when
 * both a numeric value and a numeric range are present on THIS
 * observation, specifically so a stale/incorrect upstream interpretation
 * flag can't make an in-range result (e.g. Hemoglobin 14.6 against
 * 12.0–17.0, or WBC 7.5 against 4.5–11.0) show as ABNORMAL (H6).
 */
function rangeSeverity(o: FhirObservation): LabSeverity | null {
  const value = o.valueQuantity?.value;
  const range = numericRange(o);
  if (value === undefined || !range) return null;
  const { lo, hi } = range;
  const span = (hi ?? lo ?? 0) - (lo ?? hi ?? 0) || Math.abs(hi ?? lo ?? 1) || 1;
  if (lo !== undefined && value < lo) {
    return value < lo - span * 0.8 ? "critical" : "abnormal";
  }
  if (hi !== undefined && value > hi) {
    return value > hi + span * 0.8 ? "critical" : "abnormal";
  }
  return null;
}

/** The reference range as numbers. SPEHR sends it only as text: "3.5–5.1" or
 * "<0.04". Anything else written out is left to the lab's flag. */
function numericRange(o: FhirObservation): { lo?: number; hi?: number } | null {
  const range = o.referenceRange?.[0];
  if (!range) return null;
  const lo = range.low?.value;
  const hi = range.high?.value;
  if (lo !== undefined || hi !== undefined) return { lo, hi };
  const text = (range.text ?? "").trim();
  const between = /^(\d+(?:\.\d+)?)\s*[-–]\s*(\d+(?:\.\d+)?)$/.exec(text);
  if (between) return { lo: Number(between[1]), hi: Number(between[2]) };
  const limit = /^([<>≤≥])=?\s*(\d+(?:\.\d+)?)$/.exec(text);
  if (!limit) return null;
  return /[<≤]/.test(limit[1]) ? { hi: Number(limit[2]) } : { lo: Number(limit[2]) };
}

/** True when this result carries a number AND a numeric range to judge it by. */
function hasNumericRange(o: FhirObservation): boolean {
  return o.valueQuantity?.value !== undefined && numericRange(o) !== null;
}

type LabFlag = { severity: LabSeverity | null; direction: "High" | "Low" | null };

/**
 * The lab's own `interpretation`, or null when it sent none. The words win
 * over the code: SPEHR codes both "NORMAL" and "CRITICAL" as "A" and only the
 * text tells them apart. Codes follow v2-0078 ObservationInterpretation.
 */
function labFlag(o: FhirObservation): LabFlag | null {
  const list = o.interpretation ?? [];
  const words = list
    .flatMap((c) => [c.text, ...(c.coding ?? []).map((x) => x.display)])
    .join(" ")
    .toLowerCase();
  const codes = list
    .flatMap((c) => [...(c.coding ?? []).map((x) => x.code), c.text])
    .map((code) => (code ?? "").trim().toUpperCase());
  const has = (...wanted: string[]) => codes.some((c) => wanted.includes(c));
  const direction =
    has("H", "HH", "HU") || /\bhigh\b/.test(words)
      ? "High"
      : has("L", "LL", "LU") || /\blow\b/.test(words)
        ? "Low"
        : null;
  if (/critical/.test(words) || has("HH", "LL", "AA")) return { severity: "critical", direction };
  if (/\bnormal\b/.test(words) || has("N")) return { severity: null, direction: null };
  if (direction || /abnormal/.test(words) || has("A")) return { severity: "abnormal", direction };
  return null;
}

/**
 * Classify a lab's severity for the UI badge. The value-vs-range comparison
 * decides WHETHER a result is out of range (H6); how serious it is comes from
 * the lab's flag, because only the lab knows its critical limits (potassium
 * 6.2 is critical, glucose 188 is just high). Without a flag, or with one that
 * contradicts the number, the span rule in rangeSeverity decides. With no
 * numeric range to compare (e.g. qualitative results) the flag alone decides.
 */
function labSeverity(o: FhirObservation): LabSeverity | null {
  const flag = labFlag(o);
  if (!hasNumericRange(o)) return flag?.severity ?? null;
  const byRange = rangeSeverity(o);
  // A range written as text can hide its exact limit (A1c 5.7 against "<5.7"),
  // so there an in-range number does not overrule the lab's flag.
  const range = o.referenceRange?.[0];
  const textOnly = range?.low?.value === undefined && range?.high?.value === undefined;
  if (!byRange && textOnly) return flag?.severity ?? null;
  if (!byRange || !flag?.severity) return byRange;
  if (flag.severity === "critical") return "critical";
  return flag.direction && flag.direction !== labDirection(o) ? byRange : flag.severity;
}

/** Which side of the range an out-of-range result is on, when known. */
function labDirection(o: FhirObservation): "High" | "Low" | null {
  if (!hasNumericRange(o)) return labFlag(o)?.direction ?? null;
  if (!rangeSeverity(o)) return labSeverity(o) ? (labFlag(o)?.direction ?? null) : null;
  const lo = numericRange(o)?.lo;
  return lo !== undefined && o.valueQuantity!.value! < lo ? "Low" : "High";
}

const FLAG_WORDS: Record<string, string> = {
  HH: "Critically high",
  LL: "Critically low",
  AA: "Critically abnormal",
  H: "High",
  L: "Low",
  A: "Abnormal",
  N: "Normal",
  CRITICAL: "Critical",
  HIGH: "High",
  LOW: "Low",
  NORMAL: "Normal",
};

/** The lab's flag in words: some labs send only the code ("HH"). */
function interpretationText(o: FhirObservation): string {
  const text =
    conceptListText(o.interpretation) ||
    (o.interpretation ?? []).flatMap((c) => (c.coding ?? []).map((x) => x.code)).join(", ");
  return FLAG_WORDS[text.toUpperCase()] ?? text;
}

function ResultValue({ o, unit = true }: { o: FhirObservation; unit?: boolean }) {
  const direction = labDirection(o);
  return (
    <>
      {o.valueQuantity?.value ?? o.valueString ?? "—"}
      {unit && o.valueQuantity?.unit ? ` ${o.valueQuantity.unit}` : ""}
      {direction && (
        <span
          className={`font-medium ${labSeverity(o) === "critical" ? "text-rose-300" : "text-amber-300"}`}
        >
          {` ${direction}`}
        </span>
      )}
    </>
  );
}

/** Small severity pill shared by the table row and the mobile card layout. */
function SeverityBadge({ sev }: { sev: LabSeverity }) {
  return (
    <span
      className={
        sev === "critical"
          ? "inline-flex items-center rounded-full shrink-0 px-2 py-0.5 text-[11px] leading-4 font-medium uppercase tracking-wide ring-1 ring-rose-400/40 bg-rose-400/10 text-rose-300"
          : "inline-flex items-center rounded-full shrink-0 px-2 py-0.5 text-[11px] leading-4 font-medium uppercase tracking-wide ring-1 ring-amber-400/40 bg-amber-400/10 text-amber-300"
      }
    >
      {sev === "critical" ? "Critical" : "Abnormal"}
    </span>
  );
}

/** Render a FHIR referenceRange entry as a short display string. */
function referenceRangeText(o: FhirObservation): string {
  const r = o.referenceRange?.[0];
  if (!r) return "";
  if (r.text) return r.text;
  const unit = r.low?.unit ?? r.high?.unit ?? "";
  if (r.low?.value !== undefined && r.high?.value !== undefined) {
    return `${r.low.value}–${r.high.value}${unit ? ` ${unit}` : ""}`;
  }
  if (r.low?.value !== undefined) return `≥ ${r.low.value}${unit ? ` ${unit}` : ""}`;
  if (r.high?.value !== undefined) return `≤ ${r.high.value}${unit ? ` ${unit}` : ""}`;
  return "";
}

function LabReportsPage() {
  const mrn = useActiveMrn();
  const q = useFhirLabs(mrn);
  const failed = q.failed;
  const labs = dedupeObservations(q.data ?? []);
  const [selected, setSelected] = useState<FhirObservation | null>(null);

  const sorted = [...labs].sort((a, b) => {
    const ta = new Date(a.effectiveDateTime ?? a.issued ?? 0).getTime();
    const tb = new Date(b.effectiveDateTime ?? b.issued ?? 0).getTime();
    return tb - ta;
  });

  return (
    <DetailPageShell
      title="Lab Reports"
      subtitle="Laboratory results"
      icon={FlaskConical}
      color={sectionColors.records}
    >
      <LiveMeta
        updatedAt={q.dataUpdatedAt}
        onRefresh={q.refresh}
        isFetching={q.isFetching}
        failed={failed}
      />
      {!q.data && failed ? (
        <LoadError what="your lab results" onRetry={q.refresh} retrying={q.isFetching} />
      ) : (
        <CardShell icon={FlaskConical} color={sectionColors.records} title="Laboratory Results">
          {!q.data ? (
            <div className="space-y-2">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-9 w-full" />
              ))}
            </div>
          ) : sorted.length === 0 ? (
            <p className="text-sm text-muted-foreground">No lab reports on file yet.</p>
          ) : (
            <>
              {/* Narrow viewports (H17): the 4-column table (Test / Value /
                  Unit / Date-Time) needs ~495px to show every column without
                  truncating, which overflows a ~307px card body at 375px.
                  The table itself scrolls (overflow-auto in ui/table.tsx),
                  but with no visible scrollbar or edge cue there was nothing
                  telling people more content existed, so Unit/Date just read
                  as cut off ("Ur", "g/"). Below `sm` we swap to a stacked
                  card per result — nothing to scroll, nothing to clip. */}
              <div className="sm:hidden space-y-2">
                {sorted.map((o) => {
                  const sev = labSeverity(o);
                  return (
                    <button
                      key={o.id}
                      type="button"
                      onClick={() => setSelected(o)}
                      className="w-full text-left rounded-xl border border-white/[0.06] bg-white/[0.02] px-3.5 py-3 transition-colors hover:bg-white/[0.04]"
                    >
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="flex-1 basis-28 min-w-min max-w-full break-words font-medium leading-snug text-foreground">
                          {conceptText(o.code) || "—"}
                        </span>
                        {sev && <SeverityBadge sev={sev} />}
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                        <span className="min-w-0 break-words tabular-nums">
                          <ResultValue o={o} />
                        </span>
                        <span className="shrink-0">{fmt(o.effectiveDateTime ?? o.issued)}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
              <div className="hidden sm:block -mx-5">
                <Table>
                  <TableHeader>
                    <TableRow className="hover:bg-transparent border-white/[0.06]">
                      <TableHead className="pl-5">Test</TableHead>
                      <TableHead className="text-right">Value</TableHead>
                      <TableHead>Unit</TableHead>
                      <TableHead className="pr-5 text-right">Date/Time</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {sorted.map((o) => {
                      const sev = labSeverity(o);
                      return (
                        <TableRow
                          key={o.id}
                          onClick={() => setSelected(o)}
                          className="border-white/[0.04] cursor-pointer transition-colors hover:bg-white/[0.03]"
                        >
                          <TableCell className="pl-5 font-medium text-foreground">
                            <span className="inline-flex items-center gap-1.5">
                              {conceptText(o.code) || "—"}
                              {sev && <SeverityBadge sev={sev} />}
                            </span>
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            <ResultValue o={o} unit={false} />
                          </TableCell>
                          <TableCell className="text-muted-foreground">
                            {o.valueQuantity?.unit ?? "—"}
                          </TableCell>
                          <TableCell className="pr-5 text-right text-xs text-muted-foreground whitespace-nowrap">
                            {fmt(o.effectiveDateTime ?? o.issued)}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            </>
          )}
        </CardShell>
      )}

      <Dialog open={!!selected} onOpenChange={(o) => !o && setSelected(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader className="px-6 sm:pl-0">
            <DialogTitle className="break-words leading-snug">{conceptText(selected?.code) || "Lab Result"}</DialogTitle>
            <DialogDescription>Result details</DialogDescription>
          </DialogHeader>
          {selected &&
            (() => {
              const sev = labSeverity(selected);
              const refRange = referenceRangeText(selected);
              return (
                <>
                  <dl className="space-y-3 text-sm">
                    <Row label="Value">
                      <span className="tabular-nums font-medium">
                        <ResultValue o={selected} />
                      </span>
                    </Row>
                    <Row label="Unit">{selected.valueQuantity?.unit ?? "—"}</Row>
                    {refRange && <Row label="Reference Range">{refRange}</Row>}
                    <Row label="Category">{conceptListText(selected.category) || "—"}</Row>
                    <Row label="Date and time">
                      {fmt(selected.effectiveDateTime ?? selected.issued)}
                    </Row>
                    {selected.interpretation && (
                      <Row label="Lab's flag">{interpretationText(selected) || "—"}</Row>
                    )}
                  </dl>
                  {sev && (
                    <div
                      className={
                        sev === "critical"
                          ? "mt-3 rounded-xl border border-rose-400/30 bg-rose-400/10 px-3 py-2.5 text-xs leading-relaxed text-rose-200/90"
                          : "mt-3 rounded-xl border border-amber-400/30 bg-amber-400/10 px-3 py-2.5 text-xs leading-relaxed text-amber-200/90"
                      }
                    >
                      <span
                        className={
                          sev === "critical"
                            ? "font-semibold text-rose-300"
                            : "font-semibold text-amber-300"
                        }
                      >
                        {sev === "critical" ? "Critical result: " : "Outside typical range: "}
                      </span>
                      {sev === "critical"
                        ? "This value is flagged as critical. Your care team is usually notified directly when a result comes back like this — if you haven't heard from them and have symptoms you're concerned about, contact your care team or seek care."
                        : "This value falls outside the typical reference range. That doesn't always mean something is wrong — if you have questions about what it means for you, contact your care team."}
                    </div>
                  )}
                </>
              );
            })()}
        </DialogContent>
      </Dialog>
    </DetailPageShell>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4 border-b border-white/[0.05] pb-2 last:border-0">
      <dt className="text-[11px] uppercase tracking-wider text-muted-foreground shrink-0">
        {label}
      </dt>
      <dd className="min-w-0 break-words text-right text-foreground">{children}</dd>
    </div>
  );
}
