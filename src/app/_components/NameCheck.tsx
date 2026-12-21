"use client";

// The "Check this name" button and its result, shown under the Name field of the brand kit editor (KitEditor.tsx).
//
// WHY a Client Component: the person presses a button and waits (up to a minute: the server runs a few web searches),
// so it needs a "pending" flag and somewhere to hold the answer. It sends the name as it is NOW (including edits) and
// the brief's industry id (a choice from our list; never the free-text description of the business).
//
// WHERE THE RULES ARE: the server (`checkBrandName`, name-check-actions.ts) does every check and decides the verdict;
// this file only draws what comes back. Everything it shows is plain text (React escapes it), and the only links are
// ones we vetted: web addresses the search tool really returned (https, checked in `parseNameCheckReply`), and
// Wikipedia article addresses built by us from the title (`wikipediaUrl`).
//
// NOTHING IS STORED: the result lives in this component's state and goes away with the page.
import { useState, useTransition } from "react";
import { checkBrandName } from "../name-check-actions";
import {
  NAME_CHECK_DISCLAIMER,
  NAME_CHECK_MAX_NAME_LENGTH,
  VERDICT_TEXT,
  nameCheckErrorMessage,
  type DomainStatus,
  type NameCheckResult,
  type Source,
} from "@/lib/name-check";
import { wikipediaUrl } from "@/lib/wikipedia";

const DOMAIN_WORDS: Record<DomainStatus, string> = {
  registered: "registered",
  unregistered: "not registered",
  unknown: "could not be checked",
};

export default function NameCheck({ name, industry }: { name: string; industry: string }) {
  const [busy, start] = useTransition();
  const [result, setResult] = useState<NameCheckResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const trimmed = name.trim();
  // The same limits the server applies, so the button is only offered for a name that could be checked. (The server
  // checks again: this is a convenience, not the rule.)
  const usable = trimmed.length >= 2 && Array.from(trimmed).length <= NAME_CHECK_MAX_NAME_LENGTH;

  function run() {
    setError(null);
    start(async () => {
      try {
        const answer = await checkBrandName({ name, industry });
        if (answer.status === "done") {
          setResult(answer.result);
        } else if (answer.status === "error") {
          setResult(null);
          setError(nameCheckErrorMessage(answer.error) ?? "Sorry, that didn't work. Please try again.");
        }
      } catch {
        // The request itself failed (offline, the server restarted): nothing was shown, so say so plainly.
        setResult(null);
        setError("Sorry, that didn't work. Please try again.");
      }
    });
  }

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn-secondary" onClick={run} disabled={busy || !usable}>
          {busy ? "Checking…" : "Check this name"}
        </button>
        {!usable && <span className="text-sm text-fg-soft">Give the kit a name of 2 to {NAME_CHECK_MAX_NAME_LENGTH} characters first.</span>}
      </div>
      <p className="m-0 text-sm text-fg-soft">
        Looks for this name in our company list, in .com and .net domain names, on Wikipedia and across the web. It sends the
        name and the industry you picked to Anthropic (the company behind Claude), which does the web search. It can take up
        to a minute, and nothing is saved.
      </p>

      {/* One live region for the whole result, so a screen reader hears when it appears. */}
      <div aria-live="polite" aria-busy={busy}>
        {busy && <p className="m-0 text-sm text-fg-soft">Searching…</p>}
        {error && (
          <p role="alert" className="alert m-0">
            {error}
          </p>
        )}
        {result && !busy && <Result result={result} />}
      </div>
    </div>
  );
}

function Result({ result }: { result: NameCheckResult }) {
  const text = VERDICT_TEXT[result.verdict];
  return (
    <div className="grid gap-4">
      {/* The verdict is always a WORD (the title), never colour alone. `alert` is for the two "look closer" results. */}
      <div className={result.verdict === "likely_taken" || result.verdict === "similar_found" ? "alert m-0" : "alert-notice m-0"} role="note">
        <p className="m-0">
          <strong>{text.title}</strong> for &ldquo;{result.name}&rdquo;
        </p>
        <p className="m-0 mt-1">{text.detail}</p>
      </div>

      <Section title="Our company list" source={result.companies}>
        {result.companies.items.map((m) => (
          <li key={m.name}>
            {m.name} <span className="tag tag-quiet">{m.closeness === "same" ? "same name" : "similar name"}</span>
          </li>
        ))}
      </Section>

      <Section title="Domain names" source={result.domains} emptyText="Nothing to show.">
        {result.domains.items.map((d) => (
          <li key={d.domain}>
            {d.domain}: {DOMAIN_WORDS[d.status]}
          </li>
        ))}
      </Section>

      <Section title="Wikipedia" source={result.wikipedia}>
        {result.wikipedia.items.map((m) => (
          <li key={m.name}>
            <a href={wikipediaUrl(m.name)} target="_blank" rel="noopener noreferrer">
              {m.name}
            </a>{" "}
            <span className="tag tag-quiet">{m.closeness === "same" ? "same name" : "similar name"}</span>
          </li>
        ))}
      </Section>

      <Section title="The web" source={result.web}>
        {result.web.items.map((f) => (
          <li key={f.url}>
            <a href={f.url} target="_blank" rel="noopener noreferrer">
              {f.name}
            </a>{" "}
            <span className="tag tag-quiet">{f.closeness === "same" ? "same name" : "similar name"}</span>
            <br />
            <span className="text-sm text-fg-soft">{f.what}</span>
          </li>
        ))}
      </Section>

      <p className="m-0 text-sm text-fg-soft">{NAME_CHECK_DISCLAIMER}</p>
    </div>
  );
}

// One source: its heading, "could not be checked" when it failed (words, not colour), then its findings, or a plain
// "nothing found" when it was checked and had none.
function Section<T>({ title, source, emptyText = "Nothing found.", children }: { title: string; source: Source<T>; emptyText?: string; children: React.ReactNode }) {
  return (
    <div>
      <h4 className="m-0 text-base">{title}</h4>
      {!source.ok && <p className="m-0 mt-1 text-sm">Could not be fully checked this time, so a match here may have been missed.</p>}
      {source.items.length > 0 ? (
        <ul className="m-0 mt-1 grid list-none gap-1 p-0">{children}</ul>
      ) : (
        source.ok && <p className="m-0 mt-1 text-sm text-fg-soft">{emptyText}</p>
      )}
    </div>
  );
}
