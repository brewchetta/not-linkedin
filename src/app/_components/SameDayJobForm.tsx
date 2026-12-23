"use client";
// The "Post a same-day job" form (migration 0058), with checks in the browser (owner, Dec 2026):
//   * On submit, every field is checked with the SAME rules the Server Action uses (jobFormProblems in
//     src/lib/same-day-rules.ts). If anything is wrong the form is NOT sent: each problem is shown in
//     words under its field (never colour alone), the field is marked aria-invalid, and focus moves to
//     the first one. After a failed attempt, the messages update as the company types.
//   * The start time defaults to the top of the next hour (Eastern time) and the end to an hour later.
//     Until the company edits the end by hand, changing the start moves the end with it.
//   * The ZIP and radius only apply to on-site jobs, so they are switched off (and skipped) for remote ones.
//
// WHY A CLIENT COMPONENT: a Server Component can't react to typing. The checks here are a convenience,
// not the protection: the Server Action (createSameDayJob) and the database check everything again,
// including the one thing a browser can't (whether a ZIP is a real one).
//
// `noValidate`: the browser's own pop-up checks would fire first, with different wording and only one
// field at a time; these checks replace them. Without JavaScript the form still posts, and the server's
// error comes back as usual.
import { useRef, useState, type FormEvent } from "react";
import { createSameDayJob } from "../same-day-actions";
import {
  EXPIRY_CHOICES,
  JOB_FORM_FIELDS,
  MAX_DESCRIPTION,
  MAX_SKILLS,
  MAX_SLOTS,
  MAX_TITLE,
  MIN_DESCRIPTION,
  MIN_SLOTS,
  MIN_TITLE,
  SAME_DAY_ERRORS,
  endAnHourAfter,
  jobFormProblems,
  type JobFormField,
  type SameDayErrorCode,
} from "@/lib/same-day-rules";
import { DEFAULT_RADIUS, RADIUS_OPTIONS } from "@/lib/geo";

// The same layout rule as the rest of the page: one field per line on a phone, two on a tablet, three
// on a desktop.
const FORM_ROW = "grid grid-cols-1 items-start gap-6 md:grid-cols-2 lg:grid-cols-3";

// "15 minutes", "1 hour", "12 hours" (kept here so this file needs nothing from same-day.ts, which
// carries the ZIP table).
function expiryLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} minutes`;
  const hours = minutes / 60;
  return hours === 1 ? "1 hour" : `${hours} hours`;
}

type Problems = Partial<Record<JobFormField, SameDayErrorCode>>;

export default function SameDayJobForm({ defaultStart, defaultEnd }: { defaultStart: string; defaultEnd: string }) {
  const form = useRef<HTMLFormElement>(null);
  const endInput = useRef<HTMLInputElement>(null);
  const [problems, setProblems] = useState<Problems>({});
  // Only nag after the first attempt to send; before that, typing shows nothing.
  const [attempted, setAttempted] = useState(false);
  const [workMode, setWorkMode] = useState<"" | "remote" | "onsite">("");
  // Has the company changed the end time itself? Until then it follows the start.
  const endTouched = useRef(false);

  const check = (): Problems => {
    const el = form.current;
    if (!el) return {};
    const data = new FormData(el);
    return jobFormProblems((name) => data.get(name), Date.now());
  };

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    const found = check();
    setAttempted(true);
    setProblems(found);
    const first = JOB_FORM_FIELDS.find((f) => found[f]);
    if (!first) return; // all good: the form action (the Server Action) runs
    e.preventDefault();
    // Focus the first field with a problem, in page order. For the radio pair, the first radio.
    const target = form.current?.querySelector<HTMLElement>(`[name="${first}"]:not([disabled])`);
    target?.focus();
  }

  // After a failed attempt, re-check on every change so a fixed field clears straight away.
  function onChange() {
    if (attempted) setProblems(check());
  }

  function onStartChange(value: string) {
    if (!endTouched.current && endInput.current) {
      const end = endAnHourAfter(value);
      if (end) endInput.current.value = end;
    }
  }

  // The bits each field needs to say it has a problem: aria-invalid, and its message's id added to
  // aria-describedby (after any hint), so a screen reader reads the problem with the field.
  const errorId = (field: JobFormField) => `sd-${field}-error`;
  const describe = (field: JobFormField, ...hints: string[]) => ({
    "aria-invalid": problems[field] ? (true as const) : undefined,
    "aria-describedby": [...hints, problems[field] ? errorId(field) : ""].filter(Boolean).join(" ") || undefined,
  });
  const errorText = (field: JobFormField) =>
    problems[field] ? (
      <span id={errorId(field)} className="text-sm font-bold">
        {/* "Problem:" in words, so the message is never told apart by colour alone. */}
        Problem: {SAME_DAY_ERRORS[problems[field] as SameDayErrorCode]}
      </span>
    ) : null;

  const count = Object.keys(problems).length;
  const onsite = workMode === "onsite";

  return (
    <form ref={form} action={createSameDayJob} onSubmit={onSubmit} onChange={onChange} noValidate className="grid grid-cols-1 gap-8">
      <div className={FORM_ROW}>
        <div className="grid grid-cols-1 gap-1 lg:col-span-2">
          <label htmlFor="sd-title" className="eyebrow text-muted">Job title</label>
          <input id="sd-title" name="title" required minLength={MIN_TITLE} maxLength={MAX_TITLE} {...describe("title")} />
          {errorText("title")}
        </div>
        <div className="grid grid-cols-1 gap-1">
          {/* Short labels, details in the hint: a label that wraps pushes its box below its neighbours'. */}
          <label htmlFor="sd-skills" className="eyebrow text-muted">Skills needed</label>
          <input id="sd-skills" name="skills" required placeholder="e.g. Forklift, Inventory" {...describe("skills", "sd-skills-help")} />
          <span id="sd-skills-help" className="text-sm text-fg-soft">Separate them with commas, up to {MAX_SKILLS}.</span>
          {errorText("skills")}
        </div>
      </div>
      <div className="grid grid-cols-1 gap-1">
        <label htmlFor="sd-description" className="eyebrow text-muted">What the work is</label>
        <textarea
          id="sd-description"
          name="description"
          required
          rows={4}
          minLength={MIN_DESCRIPTION}
          maxLength={MAX_DESCRIPTION}
          {...describe("description", "sd-description-help")}
        />
        <span id="sd-description-help" className="text-sm text-fg-soft">
          {MIN_DESCRIPTION} to {MAX_DESCRIPTION.toLocaleString("en-US")} characters.
        </span>
        {errorText("description")}
      </div>
      <div className={FORM_ROW}>
        <div className="grid grid-cols-1 gap-1">
          <label htmlFor="sd-rate" className="eyebrow text-muted">Hourly rate (US dollars)</label>
          <input id="sd-rate" name="rate" required inputMode="decimal" placeholder="e.g. 25" {...describe("rate", "sd-rate-help")} />
          <span id="sd-rate-help" className="text-sm text-fg-soft">Fixed. Every bid is at least this much.</span>
          {errorText("rate")}
        </div>
        <div className="grid grid-cols-1 gap-1">
          <label htmlFor="sd-slots" className="eyebrow text-muted">Workers needed</label>
          <input id="sd-slots" name="slots" type="number" min={MIN_SLOTS} max={MAX_SLOTS} step={1} defaultValue={1} required {...describe("slots")} />
          {errorText("slots")}
        </div>
        <div className="grid grid-cols-1 gap-1">
          <label htmlFor="sd-expiry" className="eyebrow text-muted">Offer closes in</label>
          <select id="sd-expiry" name="expires_minutes" defaultValue="60" {...describe("expires_minutes", "sd-expiry-help")}>
            {EXPIRY_CHOICES.map((m) => (
              <option key={m} value={m}>{expiryLabel(m)}</option>
            ))}
          </select>
          <span id="sd-expiry-help" className="text-sm text-fg-soft">Or at the start time, if that comes first. After that, no bid can be placed or accepted.</span>
          {errorText("expires_minutes")}
        </div>
      </div>
      <div className={FORM_ROW}>
        <div className="grid grid-cols-1 gap-1">
          <label htmlFor="sd-start" className="eyebrow text-muted">Starts (Eastern time)</label>
          <input
            id="sd-start"
            name="starts_at"
            type="datetime-local"
            required
            defaultValue={defaultStart}
            onChange={(e) => onStartChange(e.currentTarget.value)}
            {...describe("starts_at", "sd-start-help")}
          />
          <span id="sd-start-help" className="text-sm text-fg-soft">Within the next 24 hours.</span>
          {errorText("starts_at")}
        </div>
        <div className="grid grid-cols-1 gap-1">
          <label htmlFor="sd-end" className="eyebrow text-muted">Ends (Eastern time)</label>
          <input
            id="sd-end"
            ref={endInput}
            name="ends_at"
            type="datetime-local"
            required
            defaultValue={defaultEnd}
            onChange={() => {
              endTouched.current = true;
            }}
            {...describe("ends_at", "sd-end-help")}
          />
          <span id="sd-end-help" className="text-sm text-fg-soft">After the start, at most 16 hours later.</span>
          {errorText("ends_at")}
        </div>
      </div>
      {/* Where the work is. Radio buttons in a fieldset, so screen readers announce the question with each
          choice. The ZIP and radius are switched off until "On site" is chosen (a switched-off field is not
          sent, and the Server Action ignores them for remote jobs anyway). */}
      <fieldset className="m-0 grid grid-cols-1 gap-4 border-0 p-0" aria-describedby={problems.work_mode ? errorId("work_mode") : undefined}>
        <legend className="eyebrow mb-2 text-muted">Where is the work?</legend>
        <div className="flex flex-wrap gap-x-10 gap-y-3">
          <label className="flex items-center gap-2">
            <input type="radio" name="work_mode" value="remote" required onChange={() => setWorkMode("remote")} />
            <span>Remote: anyone with the skills, anywhere</span>
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="work_mode" value="onsite" onChange={() => setWorkMode("onsite")} />
            <span>On site: workers within a distance of the job</span>
          </label>
        </div>
        {errorText("work_mode")}
        <div className={FORM_ROW}>
          <div className="grid grid-cols-1 gap-1">
            <label htmlFor="sd-site-zip" className="eyebrow text-muted">Job site ZIP</label>
            <input
              id="sd-site-zip"
              name="site_zip"
              inputMode="numeric"
              maxLength={10}
              placeholder="e.g. 25301"
              disabled={!onsite}
              required={onsite}
              {...describe("site_zip", "sd-site-zip-help", "sd-site-help")}
            />
            <span id="sd-site-zip-help" className="text-sm text-fg-soft">On-site jobs only. US ZIP codes.</span>
            {errorText("site_zip")}
          </div>
          <div className="grid grid-cols-1 gap-1">
            <label htmlFor="sd-radius" className="eyebrow text-muted">Workers within</label>
            <select id="sd-radius" name="radius_mi" defaultValue={String(DEFAULT_RADIUS)} disabled={!onsite} {...describe("radius_mi", "sd-radius-help")}>
              {RADIUS_OPTIONS.map((r) => (
                <option key={r} value={r}>{r} miles</option>
              ))}
            </select>
            <span id="sd-radius-help" className="text-sm text-fg-soft">On-site jobs only.</span>
            {errorText("radius_mi")}
          </div>
        </div>
        <span id="sd-site-help" className="text-sm text-fg-soft">
          Workers you bid on see this ZIP. You&apos;ll see how far away each worker is as a band, never their location.
        </span>
      </fieldset>
      <div className="grid grid-cols-1 justify-items-start gap-3">
        {/* A summary next to the button, read out when it appears, so nobody is left wondering why nothing happened. */}
        <p className="m-0" role="alert">
          {count > 0 && (
            <span className="alert m-0 inline-block">
              {count === 1 ? "1 field needs fixing" : `${count} fields need fixing`} before the job can be posted.
            </span>
          )}
        </p>
        <button type="submit" className="btn">Post job</button>
      </div>
    </form>
  );
}
