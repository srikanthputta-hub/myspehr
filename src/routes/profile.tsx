import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { User, IdCard, MapPin, Phone, LifeBuoy } from "lucide-react";
import { DetailPageShell, CardShell, LoadError, sectionColors } from "@/components/spehr-ui";
import { LiveMeta } from "@/components/live-meta";
import { Skeleton } from "@/components/ui/skeleton";
import { patientStore } from "@/lib/patient-store";
import { clearAllChatHistory } from "@/lib/chat-storage";
import { useActiveMrn } from "@/features/_shared/use-active-mrn";
import { useFhirPatient, fhirName, type FhirPatient } from "@/lib/fhir-live";
import { maskMrn } from "@/lib/mrn";

export const Route = createFileRoute("/profile")({
  head: () => ({ meta: [{ title: "Profile — My SPEHR Link" }] }),
  component: ProfilePage,
});

function addressText(p: FhirPatient | null) {
  const a = p?.address?.[0];
  if (!a) return "";
  if (a.text) return a.text;
  return [a.line?.join(", "), a.city, a.state, a.postalCode, a.country].filter(Boolean).join(", ");
}

function phone(p: FhirPatient | null) {
  return p?.telecom?.find((t) => t.system === "phone")?.value ?? "";
}

function fmtBirthDate(iso?: string) {
  if (!iso) return "";
  // Read as local midnight: on its own the date means UTC midnight, which is
  // the day before in the Americas. A year or month alone is shown as it is.
  const d = new Date(`${iso}T00:00:00`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function ProfilePage() {
  const navigate = useNavigate();
  const mrn = useActiveMrn();
  const q = useFhirPatient(mrn);
  const patient = q.data ?? null;
  const { full } = fhirName(patient);

  const onSignOut = () => {
    patientStore.set(null);
    // Prevent a prior patient's typed chat drafts from lingering in
    // localStorage on a shared/public device after sign-out.
    clearAllChatHistory();
    navigate({ to: "/login" });
  };

  const address = addressText(patient);
  const contact = patient?.contact?.[0];
  const contactName =
    contact?.name?.text ??
    [contact?.name?.given?.join(" "), contact?.name?.family].filter(Boolean).join(" ");
  const contactPhone = contact?.telecom?.find((t) => t.system === "phone")?.value;

  return (
    <DetailPageShell
      title="Profile"
      subtitle="Account & demographics"
      icon={User}
      color={sectionColors.records}
    >
      <LiveMeta updatedAt={q.dataUpdatedAt} onRefresh={q.refresh} isFetching={q.isFetching} failed={q.failed} />

      {q.failed && !patient ? (
        <LoadError what="your profile" onRetry={q.refresh} retrying={q.isFetching} />
      ) : (
      <div className="space-y-3">
        <CardShell icon={IdCard} color={sectionColors.records} title="Identity">
          <div className="space-y-3 text-sm">
            <Field label="Name" value={full} loading={q.isLoading} />
            {/* Masked — a screenshot of the Profile page shouldn't leak the
                full, trivially-enumerable MRN (see QA finding C5). */}
            <Field label="MRN" value={maskMrn(mrn)} mono loading={!mrn} />
            <Field label="Date of birth" value={fmtBirthDate(patient?.birthDate)} loading={q.isLoading} />
            <Field label="Gender" value={patient?.gender ?? ""} capitalize loading={q.isLoading} />
          </div>
        </CardShell>

        <CardShell icon={MapPin} color={sectionColors.appointments} title="Address">
          <Field value={address} loading={q.isLoading} block />
        </CardShell>

        <CardShell icon={Phone} color={sectionColors.medications} title="Contact number">
          <Field value={phone(patient)} loading={q.isLoading} block />
        </CardShell>

        <CardShell icon={LifeBuoy} color={sectionColors.allergies} title="Emergency contact">
          {contactName || contactPhone ? (
            <div className="space-y-3 text-sm">
              <Field label="Name" value={contactName} />
              <Field label="Phone" value={contactPhone ?? ""} />
            </div>
          ) : (
            <Field value="" loading={q.isLoading} block />
          )}
        </CardShell>
      </div>
      )}

      <button
        onClick={onSignOut}
        className="mt-4 w-full h-11 rounded-xl border border-border bg-card text-sm font-medium hover:bg-accent transition-colors"
      >
        Sign out
      </button>
    </DetailPageShell>
  );
}

function Field({
  label,
  value,
  mono,
  capitalize,
  loading,
  block,
}: {
  label?: string;
  value: string;
  mono?: boolean;
  capitalize?: boolean;
  loading?: boolean;
  block?: boolean;
}) {
  const content = loading ? (
    <Skeleton className={block ? "h-5 w-40" : "mt-0.5 h-5 w-40"} />
  ) : value ? (
    <p className={`${block ? "" : "mt-0.5"} break-words ${mono ? "font-mono" : ""} ${capitalize ? "capitalize" : ""}`}>{value}</p>
  ) : (
    <p className={`${block ? "" : "mt-0.5"} text-muted-foreground`}>Not on file</p>
  );
  if (block) return <div className="text-sm">{content}</div>;
  return (
    <div>
      {label && <p className="text-[11px] uppercase tracking-[0.18em] text-muted-foreground">{label}</p>}
      {content}
    </div>
  );
}
