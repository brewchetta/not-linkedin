"use client";

// The interactive part of the app feature cost estimator (see /resources/cost-estimator).
//
// WHY a Client Component? Everything here reacts to typing and dragging: change the number of
// users and the whole estimate must update at once, without a round trip to the server. The
// estimator needs no server and no outside API: the prices are bundled JSON files and the maths
// is in `src/lib/estimator-*.ts` (pure functions, unit tested). This file only holds the state and
// draws it.
//
// Styling is deliberately plain (existing classes only): the page will be redesigned later.
import { useMemo, useState } from "react";
import { LLM, VENDORS, isStale } from "@/lib/estimator-catalog";
import { count, fullCount, mauToPos, money, moneyPrecise, posToMau } from "@/lib/estimator-format";
import { CATEGORY_META, METERS } from "@/lib/estimator-meters";
import {
  DEFAULT_AI,
  DEFAULT_MAU,
  MAX_MAU,
  MIN_MAU,
  PRESETS,
  clampMau,
  evaluate,
  newAiFeature,
  operatingCost,
  parseAmount,
  sweepScaling,
  withOverride,
  type CategoryEval,
  type Overrides,
  type Selection,
} from "@/lib/estimator-model";
import { DEFAULT_PRICING, pricePoint, requiredPrice, type PricingSettings } from "@/lib/estimator-pricing";
import { MAX_AI_FEATURES, type AiFeature } from "@/lib/estimator-schema";

/** The shares of paying users shown in the "what if" table. */
const SHARES = [1, 2, 5, 10, 25, 50, 100];

const KIND_LABEL: Record<AiFeature["kind"], string> = { chat: "Chat", rag: "Document Q&A", agent: "Agent" };

// Every section of the estimator sits in its own card (owner, Dec 17 2026). `font-bold` makes all the text in a card
// heavier (owner: "make the font bolder"); inputs inherit it. `[&>h2:first-child]:mt-0` removes the worker look's
// big space above an h2 so a heading at the top of a card doesn't float. The things INSIDE a card (one row per part
// of the stack, one per AI feature) are plain bordered boxes on the page colour, not more cards: a card inside a
// card would be the same colour as the one around it, and on the worker side the torn edge is a clip-path, which
// would also cut a border. (Black cards with white text were tried and taken back out at the owner's request.)
// Tailwind only sees complete class strings, so these are written out.
const SECTION = "card p-6 sm:p-8 font-bold [&>h2:first-child]:mt-0";
const ITEM = "border border-line bg-page p-5";
// Phones (owner, Dec 18 2026): a small table becomes a stack, each row a block with its cells one under the other and
// centred (`!` beats the cells' own `text-right`). From `sm` up the tables are ordinary tables again.
// The explicit `role` attributes on every table, row and cell below are deliberate. On a phone the STACKED rules
// below turn rows and cells into `display: block`, and several browsers then DROP the table meaning, so a screen reader
// would read loose lines with no "row 2 of 5" or column names. Writing the roles out keeps them (WCAG 1.3.1).
const STACKED = "max-sm:[&_tr]:mb-3 max-sm:[&_tr]:block max-sm:[&_td]:block max-sm:[&_td]:!text-center max-sm:[&_th]:block max-sm:[&_th]:!text-center";

export default function CostEstimator({ nowIso }: { nowIso: string }) {
  const [mau, setMau] = useState(DEFAULT_MAU);
  const [sel, setSel] = useState<Selection>({});
  const [ov, setOv] = useState<Overrides>({});
  const [ai, setAi] = useState<AiFeature[]>(DEFAULT_AI);
  const [pricing, setPricing] = useState<PricingSettings>(DEFAULT_PRICING);
  // Counter for new AI feature ids (an id only has to be unique within this page).
  const [nextId, setNextId] = useState(1);

  // `useMemo` recomputes only when an input changes, so typing in an unrelated box doesn't redo
  // the (cheap but not free) pricing of 54 plans.
  const scenario = useMemo(() => ({ mau, sel, ov, ai }), [mau, sel, ov, ai]);
  const ev = useMemo(() => evaluate(scenario), [scenario]);
  const { cost, paymentsExcluded } = operatingCost(ev);
  const price = requiredPrice(cost, mau, pricing);
  const point = price.feasible ? pricePoint(price.pricePerPayer) : null;
  const sweep = useMemo(() => sweepScaling(scenario), [scenario]);
  const now = new Date(nowIso);

  const updateAi = (id: string, change: Partial<AiFeature>) =>
    setAi((list) => list.map((f) => (f.id === id ? { ...f, ...change } : f)));

  // Every line of the breakdown, biggest first.
  const breakdown = [
    ...ev.categories
      .filter((c) => c.mode !== "off" && c.chosen)
      .map((c) => ({ label: CATEGORY_META[c.id].label, detail: `${c.chosen!.vendor.name} · ${c.chosen!.plan.name}`, amount: c.amount })),
    { label: "AI", detail: `${ev.ai.features.length} feature${ev.ai.features.length === 1 ? "" : "s"}`, amount: ev.ai.total },
  ].sort((a, b) => b.amount - a.amount);

  return (
    // Phones (owner, Dec 18 2026): everything below is centred and stacked one item under the next instead of
    // side by side (`flex-col items-center`, tables turned into stacks); from `sm` up the layout is unchanged.
    <div className="mt-8 space-y-8 text-center sm:text-left">
      {/* ---- the headline number ---- */}
      <section aria-labelledby="est-total" className={SECTION}>
        <h2 id="est-total">Estimated monthly cost</h2>
        <p className="m-0 font-heading text-5xl">
          {money(ev.total)} <span className="text-2xl">/ month</span>
        </p>
        <p className="text-muted">
          {moneyPrecise(ev.total / Math.max(1, mau))} per user · {money(ev.total * 12)} per year
        </p>
        {price.feasible && (
          <p className="text-muted">
            Break-even: {moneyPrecise(price.pricePerPayer)} per paying user a month, if {pricing.share}% of users pay.
          </p>
        )}

        <p className="eyebrow m-0 text-muted">Monthly active users: {fullCount(mau)}</p>
        <div className="mt-2 flex flex-col items-center gap-4 sm:flex-row sm:flex-wrap">
          <div className="w-full sm:w-44">
            <NumberBox label="Type an exact number" value={mau} min={MIN_MAU} max={MAX_MAU} onChange={(n) => setMau(clampMau(n))} />
          </div>
          <input
            type="range"
            min={0}
            max={1000}
            value={mauToPos(mau)}
            aria-label="Monthly active users (log scale, 10 to 10 million)"
            // The slider's raw value is a 0 to 1000 position on a log scale, which means nothing when read out. `aria-valuetext`
            // is what a screen reader says instead: the actual number of users (WCAG 4.1.2).
            aria-valuetext={`${fullCount(mau)} monthly active users`}
            onChange={(e) => setMau(posToMau(Number(e.target.value)))}
            className="w-full sm:min-w-56 sm:flex-1"
          />
        </div>
        <div className="mt-3 flex flex-col items-center gap-3 sm:flex-row sm:flex-wrap">
          {PRESETS.map((p) => (
            <button
              key={p.label}
              type="button"
              onClick={() => setMau(p.mau)}
              // A bare <button> gets the global button fill; `bg-transparent` (a utility) overrides it so the
              // outlined `.chip-off` sits on the page.
              className={`chip ${mau === p.mau ? "chip-on" : "chip-off bg-transparent"}`}
              aria-pressed={mau === p.mau}
            >
              {p.label} {count(p.mau)}
            </button>
          ))}
        </div>
      </section>

      {ev.problems.length > 0 && (
        <div role="alert" className="alert">
          <p className="m-0 font-bold">
            {ev.problems.length === 1 ? "One selected plan" : `${ev.problems.length} selected plans`} can&apos;t handle this
            usage and {ev.problems.length === 1 ? "is" : "are"} left out of the total.
          </p>
          <ul className="m-0">
            {ev.problems.map((p) => (
              <li key={p.category}>
                {p.plan.vendor.name} · {p.plan.plan.name}: {p.plan.result.reasons[0] ?? "over its limits"}
              </li>
            ))}
          </ul>
          <p className="m-0">Choose a higher plan, or set the category to Cheapest available.</p>
        </div>
      )}

      {/* ---- where the money goes ---- */}
      <section aria-labelledby="est-breakdown" className={SECTION}>
        <h2 id="est-breakdown">Where it goes</h2>
        <table role="table" className={`w-full text-left ${STACKED} max-sm:[&_thead]:hidden`}>
          <thead role="rowgroup">
            <tr role="row" className="eyebrow text-muted">
              <th role="columnheader">Part</th>
              <th role="columnheader">Plan</th>
              <th role="columnheader" className="text-right">Per month</th>
            </tr>
          </thead>
          <tbody role="rowgroup">
            {breakdown.map((r) => (
              <tr role="row" key={r.label}>
                <td role="cell">{r.label}</td>
                <td role="cell" className="text-muted">{r.detail}</td>
                <td role="cell" className="text-right">{money(r.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {/* ---- the stack: one panel per category ---- */}
      <section aria-labelledby="est-stack" className={SECTION}>
        <h2 id="est-stack">Your stack</h2>
        <p className="text-muted">
          Pick a plan for each part, or let the estimator choose the cheapest plan that can serve your usage. Open a row to
          see its line items and change the usage assumptions.
        </p>
        <ul className="m-0 mt-4 list-none space-y-4 p-0">
          {ev.categories.map((c) => (
            <CategoryRow
              key={c.id}
              c={c}
              ov={ov}
              usage={ev.usage}
              onSelect={(value) => setSel((s) => ({ ...s, [c.id]: value }))}
              onOverride={(meterId, value) => setOv((o) => withOverride(o, meterId, value))}
            />
          ))}
        </ul>
      </section>

      {/* ---- AI features ---- */}
      <section aria-labelledby="est-ai" className={SECTION}>
        <h2 id="est-ai">AI features</h2>
        <p className="text-muted">
          Token costs depend on the model, on prompt caching and, for agents, on how many steps a run takes.
        </p>
        <div className="mt-4 flex flex-col items-center gap-3 sm:flex-row sm:flex-wrap">
          {(["chat", "rag", "agent"] as const).map((kind) => (
            <button
              key={kind}
              type="button"
              className="btn-secondary min-h-11"
              disabled={ai.length >= MAX_AI_FEATURES}
              onClick={() => {
                setAi((list) => [...list, newAiFeature(kind, `f${nextId}`)]);
                setNextId((n) => n + 1);
              }}
            >
              Add {KIND_LABEL[kind]}
            </button>
          ))}
        </div>
        {ai.length === 0 && <p>No AI features yet. Add one to see what it costs.</p>}
        <ul className="m-0 mt-4 list-none space-y-4 p-0">
          {ai.map((f) => {
            const r = ev.ai.features.find((x) => x.feature.id === f.id)?.result;
            const isAgent = f.kind === "agent";
            return (
              <li key={f.id} className={ITEM}>
                <div className="flex flex-col items-center gap-4 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
                  <div>
                    <p className="eyebrow m-0 text-muted">{KIND_LABEL[f.kind]}</p>
                    <input
                      aria-label="Feature name"
                      value={f.name}
                      maxLength={60}
                      onChange={(e) => updateAi(f.id, { name: e.target.value || f.name })}
                    />
                  </div>
                  <div className="sm:text-right">
                    <p className="m-0 text-2xl">{money(r?.monthly ?? 0)}</p>
                    <p className="m-0 text-sm text-muted">
                      {r ? `${moneyPrecise(r.perRun)} per ${isAgent ? "run" : "request"}` : "Unknown model"}
                    </p>
                  </div>
                </div>
                <div className="mt-4 grid gap-4 sm:grid-cols-3">
                  <label className="block">
                    <span className="eyebrow text-muted">Model</span>
                    <select value={f.model} onChange={(e) => updateAi(f.id, { model: e.target.value })} className="w-full">
                      {LLM.models.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name} (${m.inputPerM} in / ${m.outputPerM} out per 1M)
                        </option>
                      ))}
                    </select>
                  </label>
                  <NumberBox label={isAgent ? "Runs per user / month" : "Requests per user / month"} value={f.requestsPerUser} min={0} max={100000} onChange={(v) => updateAi(f.id, { requestsPerUser: v })} />
                  <NumberBox label={isAgent ? "Starting context (tokens)" : "Input tokens per request"} value={f.inputTokens} min={0} max={10000000} onChange={(v) => updateAi(f.id, { inputTokens: v })} />
                  <NumberBox label={isAgent ? "Output tokens per step" : "Output tokens per request"} value={f.outputTokens} min={0} max={10000000} onChange={(v) => updateAi(f.id, { outputTokens: v })} />
                  {isAgent && (
                    <>
                      <NumberBox label="Steps per run" value={f.steps} min={1} max={1000} onChange={(v) => updateAi(f.id, { steps: v })} />
                      <NumberBox label="Context added per step (tokens)" value={f.contextGrowth} min={0} max={10000000} onChange={(v) => updateAi(f.id, { contextGrowth: v })} />
                    </>
                  )}
                  <NumberBox label="Prompt cache hit rate (%)" value={Math.round(f.cacheHit * 100)} min={0} max={100} onChange={(v) => updateAi(f.id, { cacheHit: v / 100 })} />
                  <NumberBox label="Share sent via batch API (%)" value={Math.round(f.batchShare * 100)} min={0} max={100} onChange={(v) => updateAi(f.id, { batchShare: v / 100 })} />
                </div>
                <button type="button" className="btn-secondary mt-4 min-h-11" onClick={() => setAi((list) => list.filter((x) => x.id !== f.id))}>
                  Remove
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      {/* ---- what to charge ---- */}
      <section aria-labelledby="est-price" className={SECTION}>
        <h2 id="est-price">What to charge</h2>
        <p className="text-muted">
          The monthly price per paying user that covers everything above, including payment processing fees and an optional
          profit margin.
        </p>
        {price.feasible ? (
          <>
            <p className="m-0 font-heading text-4xl">{moneyPrecise(price.pricePerPayer)}</p>
            <p>
              per paying user, per month.{" "}
              {point && <>Charge {moneyPrecise(point)} to land on a friendly price point. </>}
              {count(Math.round(price.payers))} paying users out of {count(mau)} cover {pricing.margin > 0 ? "costs and your margin" : "your costs"}.
            </p>
          </>
        ) : (
          <p role="alert" className="alert">
            {price.payers <= 0
              ? "Nobody pays at these settings."
              : "Fees and margin add up to 100% of revenue, so no price can cover costs. Lower the margin or the fee rate."}
          </p>
        )}
        <div className="mt-4 grid gap-4 sm:grid-cols-3">
          <NumberBox label="Users who pay (%)" value={pricing.share} min={0.1} max={100} step="any" onChange={(v) => setPricing((p) => ({ ...p, share: v }))} />
          <NumberBox label="Target margin (%)" value={pricing.margin} min={0} max={90} step="any" onChange={(v) => setPricing((p) => ({ ...p, margin: v }))} />
          <label className="flex items-end gap-3 pb-2 max-sm:flex-col max-sm:items-center">
            <input type="checkbox" checked={pricing.fees} onChange={(e) => setPricing((p) => ({ ...p, fees: e.target.checked }))} />
            <span>Include payment fees</span>
          </label>
          {pricing.fees && (
            <>
              <NumberBox label="Fee per charge (%)" value={pricing.feePercent} min={0} max={20} step="any" onChange={(v) => setPricing((p) => ({ ...p, feePercent: v }))} />
              <NumberBox label="Plus fixed fee (USD)" value={pricing.feeFixed} min={0} max={5} step="any" onChange={(v) => setPricing((p) => ({ ...p, feeFixed: v }))} />
            </>
          )}
        </div>
        {price.feasible && (
          <table role="table" className={`mt-6 w-full text-left ${STACKED}`}>
            <tbody role="rowgroup">
              <tr role="row"><td role="cell">Operating costs</td><td role="cell" className="text-right">{money(price.operatingCost)}</td></tr>
              {pricing.fees && <tr role="row"><td role="cell">Payment processing</td><td role="cell" className="text-right">{money(price.fees)}</td></tr>}
              <tr role="row"><td role="cell">{pricing.margin > 0 ? "Profit" : "Profit (break-even)"}</td><td role="cell" className="text-right">{money(price.profit)}</td></tr>
              <tr role="row" className="font-bold"><td role="cell">Revenue needed</td><td role="cell" className="text-right">{money(price.revenue)}</td></tr>
            </tbody>
          </table>
        )}
        {paymentsExcluded && (
          <p className="text-sm text-muted">
            Payments in your stack is left out of operating costs here, because processing fees are covered by the settings above.
          </p>
        )}
        <h3 className="mt-8">If a different share of users pay</h3>
        <table role="table" className={`w-full text-left ${STACKED}`}>
          <tbody role="rowgroup">
            {SHARES.map((share) => {
              const x = requiredPrice(cost, mau, { ...pricing, share });
              return (
                <tr role="row" key={share}>
                  <td role="cell">{share}% pay{Math.abs(share - pricing.share) < 1e-9 && <span className="tag ml-2">current</span>}</td>
                  <td role="cell" className="text-right">{x.feasible ? `${moneyPrecise(x.pricePerPayer)} / mo` : "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      {/* ---- how cost scales ---- */}
      <section aria-labelledby="est-scaling" className={SECTION}>
        <h2 id="est-scaling">How cost scales</h2>
        <p className="text-muted">
          The same stack priced from 10 to 10 million users. Parts set to Cheapest available switch plans as usage grows.
        </p>
        {/* A region that can scroll sideways must be reachable by keyboard, or people who cannot use a mouse can never
            scroll it: `tabIndex={0}` makes it focusable (arrow keys then scroll), and `role="region"` plus a name says what it
            is (WCAG 2.1.1, axe "scrollable-region-focusable"). */}
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Cost at different numbers of users">
          <table role="table" className="w-full text-left">
            <thead role="rowgroup">
              <tr role="row" className="eyebrow text-muted">
                <th role="columnheader">Users</th>
                <th role="columnheader" className="text-right">Per month</th>
                <th role="columnheader" className="text-right">Per user</th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {sweep.data.filter((_, i) => i % 3 === 0 || i === sweep.data.length - 1).map((p) => (
                <tr role="row" key={p.mau}>
                  <td role="cell">{fullCount(p.mau)}</td>
                  <td role="cell" className="text-right">{money(p.total)}</td>
                  <td role="cell" className="text-right">{moneyPrecise(p.total / p.mau)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <h3 className="mt-8">Automatic plan switches</h3>
        {sweep.switches.length === 0 ? (
          <p className="text-muted">No automatic plan switches between 10 and 10M users.</p>
        ) : (
          <ul>
            {sweep.switches.map((s, i) => (
              <li key={i}>
                {CATEGORY_META[s.category].label}: {s.from} → {s.to} at about {fullCount(s.at)} users
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* ---- where the prices come from ---- */}
      <section aria-labelledby="est-sources" className={SECTION}>
        <h2 id="est-sources">Sources</h2>
        <p className="text-muted">
          Prices are USD, researched by hand from each vendor&apos;s public pricing page. Treat them as planning estimates.
          Prices not re-checked for 45 days are marked as possibly out of date.
        </p>
        <ul className="m-0 list-none space-y-1 p-0">
          {VENDORS.map((v) => (
            <li key={v.id}>
              <a href={v.sourceUrl} target="_blank" rel="noopener noreferrer">{v.name}</a>{" "}
              <span className="text-sm text-muted">
                checked {v.lastVerified} · {v.confidence} confidence
              </span>
              {isStale(v, now) && <span className="tag ml-2">may be out of date</span>}
            </li>
          ))}
        </ul>
        <p className="mt-4 text-sm text-muted">AI model prices were checked {LLM.lastVerified}.</p>
      </section>
    </div>
  );
}

/**
 * A labelled number field. It keeps what the visitor is typing as text, so they can clear the box
 * or type "1." on the way to "1.5"; only a valid number inside [min, max] is passed on.
 */
function NumberBox({
  label, value, min, max, step, onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: string;
  onChange: (v: number) => void;
}) {
  const [text, setText] = useState(String(value));
  // If the value changed from outside (a preset button), show it; otherwise keep the typed text.
  const shown = parseAmount(text, min, max) === value ? text : String(value);
  return (
    <label className="block">
      <span className="eyebrow text-muted">{label}</span>
      <input
        type="number"
        min={min}
        max={max}
        step={step}
        value={shown}
        onChange={(e) => {
          setText(e.target.value);
          const n = parseAmount(e.target.value, min, max);
          if (n !== null) onChange(n);
        }}
        className="w-full"
      />
    </label>
  );
}

/** One category of the stack: a plan picker, the price, and (opened) line items and usage inputs. */
function CategoryRow({
  c, ov, usage, onSelect, onOverride,
}: {
  c: CategoryEval;
  ov: Overrides;
  usage: Record<string, number>;
  onSelect: (value: string) => void;
  onOverride: (meterId: string, value: number | null) => void;
}) {
  const meta = CATEGORY_META[c.id];
  const meters = METERS.filter((m) => m.category === c.id);
  const value = c.mode === "manual" ? (c.chosen?.id ?? "auto") : c.mode;
  return (
    <li className={ITEM}>
      <div className="flex flex-col items-center gap-4 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
        <div>
          <h3 className="m-0">{meta.label}</h3>
          <p className="m-0 text-sm text-muted">{meta.blurb}</p>
        </div>
        <div className="sm:text-right">
          <p className="m-0 text-2xl">{c.mode === "off" ? "Off" : money(c.amount)}</p>
          {c.chosen && <p className="m-0 text-sm text-muted">{c.chosen.vendor.name} · {c.chosen.plan.name}</p>}
          {c.mode === "auto" && !c.chosen && <p className="m-0 text-sm text-muted">No plan fits: needs a custom quote</p>}
        </div>
      </div>
      <label className="mt-4 block">
        <span className="eyebrow text-muted">Plan</span>
        <select value={value} onChange={(e) => onSelect(e.target.value)} className="w-full">
          <option value="auto">Cheapest available</option>
          <option value="off">Not used</option>
          {c.options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.vendor.name} · {o.plan.name} ({o.result.feasible ? money(o.result.total) : "can't serve this usage"})
            </option>
          ))}
        </select>
      </label>
      {c.mode !== "off" && (
        <details className="mt-4">
          <summary>Line items and usage</summary>
          {c.chosen && (
            <>
              <table role="table" className={`mt-2 w-full text-left ${STACKED}`}>
                <tbody role="rowgroup">
                  {c.chosen.result.lines.map((l, i) => (
                    <tr role="row" key={i}>
                      <td role="cell">{l.label}</td>
                      <td role="cell" className="text-right">{money(l.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {c.chosen.plan.notes.length > 0 && (
                <ul className="text-sm text-muted">
                  {c.chosen.plan.notes.map((n, i) => <li key={i}>{n}</li>)}
                </ul>
              )}
            </>
          )}
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            {meters.map((m) => (
              <label key={m.id} className="block">
                <span className="eyebrow text-muted">{m.label} ({m.unit})</span>
                <input
                  type="number"
                  min={0}
                  // Empty box = use the automatic guess, shown as the placeholder.
                  value={Object.hasOwn(ov, m.id) ? ov[m.id] : ""}
                  placeholder={`auto: ${count(usage[m.id])}`}
                  onChange={(e) => onOverride(m.id, parseAmount(e.target.value, 0))}
                  className="w-full"
                />
              </label>
            ))}
          </div>
        </details>
      )}
    </li>
  );
}
