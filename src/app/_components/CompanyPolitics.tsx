// The "Political giving" card on a company's public profile (src/app/p/[handle]/page.tsx).
//
// Four situations:
//   1. The company hasn't linked any FEC records -> a short "not linked" message, and
//      we never call the FEC.
//   2. This server has no FEC API key (or migration 0011 isn't applied) -> a "not set
//      up" message.
//   3. Linked and fetched -> a card per PAC and one for employee donations, each with a
//      Democratic / Republican / other bar and the biggest recipients.
//   4. The latest fetch failed -> we still show the last good data if we have it, or a
//      friendly explanation if we don't.
//
// Same structure as CompanyStock.tsx: an async Server Component inside <Suspense>, so
// a slow FEC download never holds up the rest of the profile. The data comes from
// getCompanyPoliticalData() (src/lib/political-snapshot.ts), which calls the FEC at most
// once a week per company and otherwise reads our saved copy.
//
// What we show is AGGREGATES only (totals, party split, top recipient committees),
// never individual donors: see the privacy note at the top of src/lib/fec.ts.
import { Suspense } from "react";
import { fecCommitteeUrl, hasMapping, type GivingBreakdown, type PacSummary, type PartyBucket, type PoliticalMapping, type PoliticalSnapshot } from "@/lib/fec";
import { getCompanyPoliticalData } from "@/lib/political-snapshot";
import CompanyStatePolitics from "./CompanyStatePolitics";

const CARD = "rounded-2xl border border-white/10 bg-ink-soft p-6";

// The part the profile page uses. `mapping` is what the company linked on /profile/edit.
export default function CompanyPolitics({
  companyId,
  companyName,
  mapping,
}: {
  companyId: string;
  companyName: string;
  mapping: PoliticalMapping;
}) {
  return (
    <section aria-labelledby="politics-heading" className="my-8">
      <h2 id="politics-heading">Political giving</h2>
      {hasMapping(mapping) ? (
        <Suspense fallback={<LoadingCard />}>
          <PoliticsDetails companyId={companyId} companyName={companyName} mapping={mapping} />
        </Suspense>
      ) : (
        // Situation 1: nothing to look up, so we never call the FEC for this company.
        <div className={`${CARD} flex min-h-40 items-center justify-center text-center`}>
          <p className="m-0 text-white/60">
            {companyName} hasn&apos;t linked a political action committee or employer name, so there&apos;s no
            campaign-finance data to show.
          </p>
        </div>
      )}
      {/* State-level giving (Colorado so far) from files loaded with `npm run ingest:tracer`. It
          matches on the same employer names the company listed for the FEC card, and renders
          nothing at all when no state data has been loaded for this company. */}
      {mapping.employerNames.length > 0 && <CompanyStatePolitics companyId={companyId} companyName={companyName} />}
    </section>
  );
}

// Shown while the data loads (the very first view of a company has to download it).
function LoadingCard() {
  return (
    <div className={CARD} role="status">
      <p className="text-white/60">Loading campaign-finance data from the FEC…</p>
      <div className="animate-pulse space-y-3">
        <div className="h-6 w-48 rounded-lg bg-white/10" />
        <div className="h-4 w-full rounded bg-white/10" />
        <div className="h-4 w-2/3 rounded bg-white/10" />
      </div>
    </div>
  );
}

// ---------- Formatting helpers ----------

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const day = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
const formatDay = (iso: string | null) => (iso ? day.format(new Date(iso)) : null);

// A cycle is named for its even year but covers two years: "2024 cycle (2023-2024)".
const cycleLabel = (cycle: number) => `${cycle} cycle (${cycle - 1}–${cycle})`;

// The four party buckets: label, bar colour. Colours are paired with text in the legend,
// so the information never depends on colour alone.
const PARTIES: { key: PartyBucket; label: string; bar: string }[] = [
  { key: "democratic", label: "Democratic", bar: "bg-sky-500" },
  { key: "republican", label: "Republican", bar: "bg-red-500" },
  { key: "other", label: "Other parties", bar: "bg-amber-400" },
  { key: "unclassified", label: "No party on file", bar: "bg-white/30" },
];

function explainError(error: string | null): string {
  if (error === "not configured") return "Campaign-finance data isn't set up on this server yet.";
  return "We couldn't load campaign-finance data right now. Please try again later.";
}

// ---------- The filled card ----------

async function PoliticsDetails({
  companyId,
  companyName,
  mapping,
}: {
  companyId: string;
  companyName: string;
  mapping: PoliticalMapping;
}) {
  // Calls the FEC only if our saved copy is more than a week old (or the mapping changed).
  const data = await getCompanyPoliticalData(companyId, mapping);

  // No usable data at all.
  if (!data?.snapshot) {
    return (
      <div className={`${CARD} flex min-h-40 items-center justify-center text-center`}>
        <p className="m-0 text-white/60">
          {data?.error
            ? explainError(data.error)
            : data?.outdated
              ? `${companyName} just changed its linked records. The new figures will appear shortly.`
              : "Campaign-finance data is being fetched. Refresh in a moment."}
        </p>
      </div>
    );
  }

  const { snapshot, fetchedAt, error } = data;
  return (
    <div className={`${CARD} space-y-8`}>
      {/* The most important thing on the card: say what this money is and isn't. */}
      <p className="m-0 text-sm text-white/70">
        Companies can&apos;t give to federal candidates directly. So this shows two things:{" "}
        <strong>the company&apos;s own political action committee (PAC)</strong>, and{" "}
        <strong>donations made by individuals who list {companyName} as their employer</strong>. Employee donations
        are personal choices, not company positions.
      </p>

      {snapshot.pacs.map((pac) => (
        <PacSection key={pac.committeeId} pac={pac} />
      ))}
      {snapshot.employees && <EmployeeSection snapshot={snapshot} />}

      <p className="m-0 text-sm text-white/50">
        Data from the{" "}
        <a href="https://www.fec.gov/data/" target="_blank" rel="noopener noreferrer">
          Federal Election Commission
        </a>
        {fetchedAt && <> · checked {formatDay(fetchedAt)}</>} · refreshed at most once a week. Totals cover
        itemized donations only (over $200 per person), federal races only, and may lag recent filings.
        Donations made through ActBlue or WinRed are counted for the party each serves, and leadership PACs for
        the party of the politician who runs them. We show totals only,
        never individual donors.
        {snapshot.pacs.map((p) => (
          <span key={p.committeeId}>
            {" "}
            <a href={fecCommitteeUrl(p.committeeId)} target="_blank" rel="noopener noreferrer">
              {p.committeeId} on fec.gov
            </a>
          </span>
        ))}
        {/* The latest weekly attempt failed, but we still have last time's data. */}
        {error && <> The latest update failed, so this may be out of date.</>}
      </p>
    </div>
  );
}

// One PAC: its books and who it gave to, per cycle.
function PacSection({ pac }: { pac: PacSummary }) {
  return (
    <div>
      <h3 className="mb-1 text-lg font-bold">{pac.name}</h3>
      <p className="mt-0 text-sm text-white/50">Company political action committee</p>
      {pac.cycles.length === 0 && (
        <p className="m-0 text-white/60">
          The FEC has no filings for {pac.committeeId} in the last two cycles. Check that the committee id is
          correct.
        </p>
      )}
      <div className="space-y-6">
        {pac.cycles.map(({ totals, giving }) => (
          <div key={totals.cycle}>
            <h4 className="mb-2 text-base font-semibold">{cycleLabel(totals.cycle)}</h4>
            <dl className="m-0 mb-3 grid grid-cols-2 gap-4 sm:grid-cols-3">
              <Stat label="Raised" value={dollars.format(totals.receipts)} />
              <Stat label="Spent" value={dollars.format(totals.disbursements)} />
              <Stat label="Given to candidates" value={dollars.format(totals.toCandidates)} />
            </dl>
            {totals.coverageEnd && <p className="mt-0 text-xs text-white/50">Filings through {formatDay(totals.coverageEnd)}.</p>}
            <GivingDetail
              giving={giving}
              label="given by the PAC to other committees"
              // A new PAC often spends its first months raising money before it gives any
              // away, so say that, rather than a bare "nothing found" that could read as
              // missing data. `totals.receipts` is what the PAC has raised this cycle.
              emptyText={
                totals.receipts > 0
                  ? "This PAC has raised money but hasn't reported giving any to candidates, parties or other committees yet."
                  : "This PAC hasn't reported raising or giving any money this cycle."
              }
            />
          </div>
        ))}
      </div>
    </div>
  );
}

// Donations by people who list the company as their employer, per cycle.
function EmployeeSection({ snapshot }: { snapshot: PoliticalSnapshot }) {
  const employees = snapshot.employees!;
  return (
    <div>
      <h3 className="mb-1 text-lg font-bold">Donations by employees</h3>
      <p className="mt-0 text-sm text-white/50">
        People who gave their employer as: {employees.employerNames.join(", ")}. Self-reported, so some employees
        are missed and some names may overlap with other companies. Gifts to the company&apos;s own PAC are shown
        above, not here.
      </p>
      <div className="space-y-6">
        {employees.cycles.map((giving) => (
          <div key={giving.cycle}>
            <h4 className="mb-2 text-base font-semibold">{cycleLabel(giving.cycle)}</h4>
            <GivingDetail giving={giving} label="given by employees" emptyText="No itemized donations found for this cycle." />
          </div>
        ))}
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs uppercase tracking-wide text-white/50">{label}</dt>
      <dd className="m-0 font-semibold">{value}</dd>
    </div>
  );
}

// The total, the party bar with its legend, and the biggest recipients.
// `label` says what the total is, e.g. "given by the PAC". `emptyText` is what to say when
// nothing was given, because the right wording depends on the situation (a PAC that has
// raised money but not given any yet is different from one with no activity at all).
function GivingDetail({ giving, label, emptyText }: { giving: GivingBreakdown; label: string; emptyText: string }) {
  if (giving.total <= 0) {
    return <p className="m-0 text-white/60">{emptyText}</p>;
  }
  return (
    <div className="space-y-3">
      <p className="m-0">
        <span className="text-2xl font-extrabold tracking-tight">
          {giving.truncated && "At least "}
          {dollars.format(giving.total)}
        </span>{" "}
        <span className="text-white/60">
          {label} · {giving.count.toLocaleString("en-US")} itemized donations
        </span>
      </p>
      <PartyBar giving={giving} />
      <ol className="m-0 list-none space-y-1 p-0 text-sm">
        {giving.top.map((r) => (
          <li key={r.id} className="flex justify-between gap-4">
            <span>
              {r.name} <span className="text-white/50">· {PARTIES.find((p) => p.key === r.party)?.label}</span>
            </span>
            <span className="font-semibold">{dollars.format(r.total)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

// A horizontal bar split by party, with a legend underneath. The bar is decoration
// (aria-hidden); the legend text carries the real numbers for screen readers.
function PartyBar({ giving }: { giving: GivingBreakdown }) {
  const parts = PARTIES.map((p) => ({ ...p, amount: giving.partySplit[p.key] })).filter((p) => p.amount > 0);
  return (
    <div>
      <div className="flex h-3 w-full overflow-hidden rounded-full bg-white/10" aria-hidden="true">
        {parts.map((p) => (
          <div key={p.key} className={p.bar} style={{ width: `${(p.amount / giving.total) * 100}%` }} />
        ))}
      </div>
      <ul className="m-0 mt-2 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-sm text-white/70">
        {parts.map((p) => (
          <li key={p.key} className="flex items-center gap-2">
            <span className={`inline-block h-2.5 w-2.5 rounded-full ${p.bar}`} aria-hidden="true" />
            {p.label} {Math.round((p.amount / giving.total) * 100)}%
          </li>
        ))}
      </ul>
    </div>
  );
}
