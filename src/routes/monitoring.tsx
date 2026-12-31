import { createFileRoute } from "@tanstack/react-router";
import { Activity, FlaskConical } from "lucide-react";
import { DetailPageShell, CardShell, LoadError, sectionColors } from "@/components/spehr-ui";
import { LiveMeta } from "@/components/live-meta";
import { Skeleton } from "@/components/ui/skeleton";
import { useActiveMrn } from "@/features/_shared/use-active-mrn";
import {
  useFhirVitals,
  useFhirObservationsAll,
  observationValue,
  isVitalSign,
  latestVitalsByKind,
  vitalHistoryPoints,
  conceptText,
  dedupeObservations,
  type FhirObservation,
  type VitalKind,
} from "@/lib/fhir-live";

export const Route = createFileRoute("/monitoring")({
  head: () => ({ meta: [{ title: "Monitoring — My SPEHR Link" }] }),
  component: MonitoringPage,
});

function fmt(iso: string | undefined) {
  if (!iso) return "";
  return new Date(iso).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function obsTime(o: FhirObservation): number {
  return new Date(o.effectiveDateTime ?? o.issued ?? 0).getTime();
}

/** QA L24: the page only ever showed one snapshot per vital with no sense
 * of trend. This is a small inline-SVG sparkline (no charting dependency)
 * over the readings already fetched for the page — oldest to newest, last
 * point highlighted. Renders nothing when there's fewer than 2 points. */
function Sparkline({ points, color }: { points: Array<{ t: number; v: number }>; color: string }) {
  if (points.length < 2) return null;
  const w = 80;
  const h = 28;
  const pad = 4;
  const values = points.map((p) => p.v);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;
  const coords = points.map((p, i) => {
    const x = pad + (i / (points.length - 1)) * (w - pad * 2);
    // Unchanged readings draw a level line through the middle.
    const y = span ? pad + (1 - (p.v - min) / span) * (h - pad * 2) : h / 2;
    return [x, y] as const;
  });
  const [lastX, lastY] = coords[coords.length - 1];
  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      className="h-7 w-20 shrink-0"
      role="img"
      aria-label="Recent trend"
    >
      <polyline
        points={coords.map(([x, y]) => `${x},${y}`).join(" ")}
        fill="none"
        stroke={color}
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx={lastX} cy={lastY} r={2.5} fill={color} />
    </svg>
  );
}

function MonitoringPage() {
  const mrn = useActiveMrn();
  const primary = useFhirVitals(mrn);
  const fallback = useFhirObservationsAll(mrn);

  const primaryList = primary.data ?? [];
  const allObs = fallback.data ?? [];
  const vitalsSource =
    primaryList.length > 0 ? primaryList : allObs.filter(isVitalSign);
  const vitals = latestVitalsByKind(vitalsSource);

  // Fallback: 5 most-recent observations of any kind when no vitals exist.
  const latest = vitals.length === 0
    ? dedupeObservations([...allObs].sort((a, b) => obsTime(b) - obsTime(a))).slice(0, 5)
    : [];

  // The vitals read is enough when it returned readings. Otherwise the page
  // relies on the read of all observations, and only a clean pair of reads
  // may say there are no vitals on file.
  const primaryFailed = !!primary.error || primary.isPaused;
  const fallbackFailed = !!fallback.error || fallback.isPaused;
  const usesPrimary = primaryList.length > 0 && vitals.length > 0;
  const failed = usesPrimary
    ? primaryFailed
    : fallbackFailed || (primaryFailed && vitals.length === 0);
  const hasData = vitals.length > 0 || (!!primary.data && !!fallback.data);
  const updatedAt = usesPrimary ? primary.dataUpdatedAt : fallback.dataUpdatedAt;
  const isFetching = primary.isFetching || fallback.isFetching;
  const refresh = () => Promise.all([primary.refresh(), fallback.refresh()]);

  return (
    <DetailPageShell
      title="Monitoring"
      subtitle="Vital signs (BP, HR, RR, SpO₂, Temp)"
      icon={Activity}
      color={sectionColors.medications}
    >
      <LiveMeta updatedAt={updatedAt} onRefresh={refresh} isFetching={isFetching} failed={failed} />
      {!hasData && failed ? (
        <LoadError what="your vital signs" onRetry={refresh} retrying={isFetching} />
      ) : !hasData ? (
        <div className="space-y-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-20 w-full rounded-2xl" />
          ))}
        </div>
      ) : vitals.length > 0 ? (
        <div className="space-y-3">
          {vitals.map(({ kind, label, obs }) => {
            const history = vitalHistoryPoints(vitalsSource, kind as VitalKind);
            return (
              <CardShell
                key={kind}
                icon={Activity}
                color={sectionColors.medications}
                title={label}
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="break-words text-lg font-semibold">{observationValue(obs)}</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {fmt(obs.effectiveDateTime ?? obs.issued)}
                    </p>
                  </div>
                  <Sparkline points={history} color={sectionColors.medications} />
                </div>
              </CardShell>
            );
          })}
        </div>
      ) : latest.length > 0 ? (
        <div className="space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-foreground">Last recorded readings</h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              No vital signs recorded for this encounter — showing the latest observations on file.
            </p>
          </div>
          {latest.map((o) => (
            <CardShell
              key={o.id}
              icon={FlaskConical}
              color={sectionColors.medications}
              title={conceptText(o.code) || "Observation"}
            >
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <p className="min-w-0 break-words text-lg font-semibold">{observationValue(o)}</p>
                {!isVitalSign(o) && (
                  <span className="shrink-0 text-[11px] leading-4 font-medium uppercase tracking-wide rounded-full px-2 py-0.5 bg-sky-400/10 text-sky-300 ring-1 ring-sky-400/30">
                    Lab
                  </span>
                )}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {fmt(o.effectiveDateTime ?? o.issued)}
              </p>
            </CardShell>
          ))}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">No vitals or observations on file yet.</p>
      )}
    </DetailPageShell>
  );
}
