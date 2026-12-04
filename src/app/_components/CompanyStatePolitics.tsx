// The "Colorado state giving" part of a company's political-giving card
// (rendered by CompanyPolitics.tsx, under the federal FEC section).
//
// Data comes from getCompanyStateGiving() (src/lib/state-giving.ts): numbers added up earlier from
// a Colorado Secretary of State TRACER file that a person downloaded and loaded with
// `npm run ingest:tracer`. If nothing has been loaded for this company, this renders NOTHING (no
// empty box), so companies without Colorado data look exactly like before.
//
// Like the federal card: AGGREGATES only (totals, the kind of committee each dollar went to,
// the biggest recipient committees), never individual donors.
import { Suspense } from "react";
import { getCompanyStateGiving } from "@/lib/state-giving";
import { BUCKET_LABELS, type CommitteeBucket, type StateGivingBreakdown } from "@/lib/tracer";

const CARD = "rounded-2xl border border-white/10 bg-ink-soft p-6";

// The part CompanyPolitics uses. The Suspense boundary has no fallback: this is a quick
// database read, and until it finishes there is simply nothing to show.
export default function CompanyStatePolitics({ companyId, companyName }: { companyId: string; companyName: string }) {
  return (
    <Suspense fallback={null}>
      <StateDetails companyId={companyId} companyName={companyName} />
    </Suspense>
  );
}

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const day = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });

// One colour per kind of committee. Always paired with a text legend, so the information never
// depends on colour alone.
const BUCKET_COLORS: Record<CommitteeBucket, string> = {
  candidate: "bg-cyan-glow",
  party: "bg-electric",
  political: "bg-lime-pop",
  small_donor: "bg-amber-400",
  issue: "bg-fuchsia-400",
  other: "bg-white/30",
};
const BUCKET_ORDER: CommitteeBucket[] = ["candidate", "party", "political", "small_donor", "issue", "other"];

async function StateDetails({ companyId, companyName }: { companyId: string; companyName: string }) {
  const data = await getCompanyStateGiving(companyId);
  if (!data) return null; // nothing loaded for this company: show nothing

  return (
    <div className={`${CARD} mt-6 space-y-8`}>
      <div>
        <h3 className="mb-1 text-lg font-bold">Colorado state giving</h3>
        <p className="m-0 text-sm text-white/70">
          Donations to Colorado committees: by people who list {companyName} as their employer (personal choices,
          not company positions) and by the company itself, which Colorado allows for political and issue
          committees but not candidate committees.
        </p>
      </div>

      {data.years.map((y) => (
        <div key={y.year} className="space-y-6">
          <h4 className="mb-0 text-base font-semibold">Reported in {y.year}</h4>
          {y.company && <GivingBlock giving={y.company} label={`given by ${companyName} itself`} />}
          {y.employee && <GivingBlock giving={y.employee} label="given by employees" />}
        </div>
      ))}

      <p className="m-0 text-sm text-white/50">
        Data from the{" "}
        <a href="https://tracer.sos.colorado.gov" target="_blank" rel="noopener noreferrer">
          Colorado Secretary of State&apos;s TRACER system
        </a>
        {data.asOf && <> · file as of {day.format(new Date(data.asOf))}</>}. Itemized donations only, and the
        employer is whatever each donor typed, so some employees are missed. Colorado&apos;s records have no party
        for committees, so we show the kind of committee instead. We show totals only, never individual donors.
      </p>
    </div>
  );
}

// The total, a bar split by kind of recipient committee, and the biggest recipients.
function GivingBlock({ giving, label }: { giving: StateGivingBreakdown; label: string }) {
  const parts = BUCKET_ORDER.map((b) => ({ key: b, amount: giving.byBucket[b] })).filter((p) => p.amount > 0);
  return (
    <div className="space-y-3">
      <p className="m-0">
        <span className="text-2xl font-extrabold tracking-tight">{dollars.format(giving.total)}</span>{" "}
        <span className="text-white/60">
          {label} · {giving.count.toLocaleString("en-US")} itemized donations
        </span>
      </p>
      <div>
        {/* The bar is decoration (aria-hidden); the legend text carries the real numbers. */}
        <div className="flex h-3 w-full overflow-hidden rounded-full bg-white/10" aria-hidden="true">
          {parts.map((p) => (
            <div key={p.key} className={BUCKET_COLORS[p.key]} style={{ width: `${(p.amount / giving.total) * 100}%` }} />
          ))}
        </div>
        <ul className="m-0 mt-2 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-sm text-white/70">
          {parts.map((p) => (
            <li key={p.key} className="flex items-center gap-2">
              <span className={`inline-block h-2.5 w-2.5 rounded-full ${BUCKET_COLORS[p.key]}`} aria-hidden="true" />
              {BUCKET_LABELS[p.key]} {Math.round((p.amount / giving.total) * 100)}%
            </li>
          ))}
        </ul>
      </div>
      <ol className="m-0 list-none space-y-1 p-0 text-sm">
        {giving.top.map((r) => (
          <li key={r.id} className="flex justify-between gap-4">
            <span>
              {r.name} <span className="text-white/50">· {BUCKET_LABELS[r.bucket]}</span>
            </span>
            <span className="font-semibold">{dollars.format(r.total)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
