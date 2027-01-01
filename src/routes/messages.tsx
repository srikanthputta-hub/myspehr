import { createFileRoute, Link, Outlet, useChildMatches } from "@tanstack/react-router";
import { MessageSquare, ChevronRight, UserRound, Building2 } from "lucide-react";
import { DetailPageShell, CardShell, LoadError, sectionColors } from "@/components/spehr-ui";
import { Skeleton } from "@/components/ui/skeleton";
import { useProviders } from "@/features/providers";

export const Route = createFileRoute("/messages")({
  head: () => ({ meta: [{ title: "Messages — My SPEHR Link" }] }),
  component: MessagesRoute,
});

// The conversation is a child route of this list, so it only appears if this
// component makes room for it.
function MessagesRoute() {
  const inConversation = useChildMatches({ select: (m) => m.length > 0 });
  return inConversation ? <Outlet /> : <MessagesPage />;
}

function MessagesPage() {
  const { providers, loading, failed, isFetching, refresh } = useProviders();
  // The support desk is always offered, so on its own it doesn't mean the care team has loaded.
  const onlyDesk = providers.every((p) => p.isFallback);

  return (
    <DetailPageShell
      title="Messages"
      subtitle="Care team"
      icon={MessageSquare}
      color={sectionColors.records}
    >
      {loading && onlyDesk ? (
        <div className="space-y-2">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-20 w-full rounded-2xl" />
          ))}
        </div>
      ) : providers.length === 0 ? (
        <CardShell icon={MessageSquare} color={sectionColors.records} title="No care team yet">
          <p className="text-sm text-muted-foreground">
            Providers will appear here once you have appointments or prescriptions on file.
          </p>
        </CardShell>
      ) : (
        <div className="space-y-3">
          {failed && (
            <LoadError
              what={onlyDesk ? "your care team" : "everyone on your care team"}
              onRetry={refresh}
              retrying={isFetching}
            />
          )}
          {providers.map((p) => (
            <Link
              key={p.id}
              to="/messages/$providerId"
              params={{ providerId: p.id }}
              className="block rounded-2xl border border-white/[0.06] transition-colors hover:border-white/[0.12]"
              style={{ background: "var(--gradient-card)", boxShadow: "var(--shadow-soft)" }}
            >
              <div className="px-5 py-4 flex items-center gap-3">
                <div
                  className="w-10 h-10 rounded-xl shrink-0 grid place-items-center"
                  style={{
                    backgroundColor: `color-mix(in oklab, ${sectionColors.records} 14%, transparent)`,
                  }}
                >
                  {p.isFallback ? (
                    <Building2 className="w-5 h-5" style={{ color: sectionColors.records }} />
                  ) : (
                    <UserRound className="w-5 h-5" style={{ color: sectionColors.records }} />
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-[15px] font-semibold leading-snug text-foreground break-words">
                    {p.name}
                  </p>
                  <p className="mt-0.5 text-xs text-muted-foreground break-words">
                    {p.role}
                    {p.organization && !p.isFallback ? ` · ${p.organization}` : ""}
                  </p>
                </div>
                <ChevronRight className="w-4 h-4 text-muted-foreground shrink-0" />
              </div>
            </Link>
          ))}
        </div>
      )}
    </DetailPageShell>
  );
}
