import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Compact strip shown at the top of every live-FHIR clinical page.
 * Renders "Live · Updated Xs ago" and a manual refresh button so patients
 * (and the SPEHR team, during field debugging) can see and trust freshness.
 */
export function LiveMeta({
  updatedAt,
  onRefresh,
  isFetching,
  failed = false,
}: {
  updatedAt: number | null | undefined;
  onRefresh: () => void | Promise<unknown>;
  isFetching: boolean;
  /** The latest read failed: say so instead of claiming the page is live. */
  failed?: boolean;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(t);
  }, []);
  // QA L23: this used to show "Live · updated just now" right above "As of
  // 17:43", which either duplicates the same fact twice in two different
  // vocabularies or — if `now` has ticked forward since the last fetch while
  // `label` hasn't been recomputed yet — can briefly look contradictory.
  // Pick ONE honest freshness statement: the stable, absolute clock time
  // up top (it doesn't change every render tick), and the relative "Xs ago"
  // phrasing only in the secondary explanatory line below, where it reads
  // as a plain-language gloss on that timestamp rather than a second,
  // competing claim.
  const label = updatedAt ? formatAgo(now - updatedAt) : null;
  const asOf = updatedAt
    ? new Date(updatedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : null;
  return (
    <div className="mb-3 px-1">
      <div className="flex items-center justify-between gap-3 text-[11px] uppercase tracking-[0.1em] text-muted-foreground">
        <span className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              "inline-block shrink-0 w-1.5 h-1.5 rounded-full",
              failed ? "bg-amber-400/90" : asOf ? "bg-emerald-400/90" : "bg-muted-foreground/50",
            )}
          />
          {failed
            ? asOf
              ? `Not updated since ${asOf}`
              : "Not loaded"
            : asOf
              ? `Live · as of ${asOf}`
              : "Loading"}
        </span>
        <button
          type="button"
          onClick={() => void onRefresh()}
          disabled={isFetching}
          className="-my-3 -mr-2 inline-flex h-11 shrink-0 items-center gap-1.5 px-2 text-muted-foreground hover:text-foreground disabled:opacity-60 transition-colors"
        >
          <RefreshCw className={cn("w-3 h-3", isFetching && "animate-spin")} />
          Refresh
        </button>
      </div>
      <p className="mt-1 text-[11px] normal-case tracking-normal text-muted-foreground">
        {label && !failed ? `Updated ${label}. ` : ""}
        New chart entries can take five to ten minutes to show up here.
      </p>
    </div>
  );
}

function formatAgo(ms: number): string {
  if (ms < 5_000) return "just now";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  return `${h}h ago`;
}
