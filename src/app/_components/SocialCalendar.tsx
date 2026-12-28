"use client";

// The Social media calendar (Resources > Social media calendar, companies only): the brief form, then the plan editor.
// NOTHING IS SAVED: the page says so, and the plan lives only in React state.
//
// THE PARTS
//   - the form: the trend report PDF, the brief and the optional buyer's journey notes. It posts to the
//     `generateSocialCalendar` Server Action, which checks the account, the brief, the report text and the budget, and asks
//     Claude.
//   - the editor (SocialCalendarEditor): the plan week by week, every post editable, and the spreadsheet download.
//
// THE PDF STAYS HERE. When a file is picked, this component reads its words in the browser (pdf-text.ts, then
// `joinReportPages`) and keeps them in state; a hidden field sends only that text. The file input has NO `name`, so the
// browser never uploads the file itself (a 20 MB PDF would be refused by the host, which allows 4.5 MB per request).
// Everything is kept in React state, so a refusal from the server wipes nothing, not even the report.
import { useActionState, useRef, useState, type FormEvent } from "react";
import { generateSocialCalendar } from "../social-calendar-actions";
import {
  CALENDAR_FIELDS,
  CALENDAR_PLATFORMS,
  CALENDAR_TEMPORARY_NOTE,
  JOURNEY_STAGES,
  MAX_CAL_AUDIENCE,
  MAX_CAL_COMPANY,
  MAX_CAL_GOAL,
  MAX_CAL_OFFER,
  MAX_CAL_STAGE_NOTE,
  MAX_CAL_TONE,
  MAX_POSTS_PER_WEEK,
  MAX_REPORT_PAGES_READ,
  MAX_START_DAYS_AHEAD,
  MAX_TREND_REPORT_BYTES,
  MIN_POSTS_PER_WEEK,
  MIN_REPORT_CHARS,
  addDays,
  calendarErrorMessage,
  checkTrendReport,
  joinReportPages,
  nextMonday,
  type CalendarState,
  type StageNotes,
} from "@/lib/social-calendar";
import SocialCalendarEditor from "./SocialCalendarEditor";
import { readPdfPages } from "./pdf-text";

// Where the report is: nothing picked, being read, read (with the text to send), or a problem to show.
type ReportState =
  | { status: "none" }
  | { status: "reading" }
  | { status: "ready"; text: string; pagesUsed: number; totalPages: number; truncated: boolean }
  | { status: "error"; message: string };

const IDLE: CalendarState = { status: "idle" };
const RATES = Array.from({ length: MAX_POSTS_PER_WEEK - MIN_POSTS_PER_WEEK + 1 }, (_, i) => MIN_POSTS_PER_WEEK + i);

// "12 of 300 characters": counted in whole characters, like the server.
const count = (text: string, max: number) => `${Array.from(text).length} of ${max} characters.`;

export default function SocialCalendar({ today }: { today: string }) {
  const [state, generate, pending] = useActionState(generateSocialCalendar, IDLE);

  const [company, setCompany] = useState("");
  const [offer, setOffer] = useState("");
  const [audience, setAudience] = useState("");
  const [goal, setGoal] = useState("");
  const [tone, setTone] = useState("");
  // LinkedIn and Instagram ticked to start: the two most common choices for a company. Easy to change.
  const [platforms, setPlatforms] = useState<string[]>(["linkedin", "instagram"]);
  const [rate, setRate] = useState("3");
  const [start, setStart] = useState(nextMonday(today));
  const [notes, setNotes] = useState<StageNotes>({ awareness: "", consideration: "", decision: "", retention: "" });
  const [report, setReport] = useState<ReportState>({ status: "none" });
  const readCount = useRef(0);
  // Shown when the button is pressed before a report has been read.
  const [submitProblem, setSubmitProblem] = useState<string | null>(null);

  const fail = (code: string) => setReport({ status: "error", message: calendarErrorMessage(code) ?? "That file can't be used." });

  // Reads the picked PDF here in the browser. The size is checked before reading a byte; then the real first bytes must
  // be a PDF's; then pdf.js reads the pages and `joinReportPages` decides how much text to keep. A file picked while
  // another is still being read wins: the older read's answer is ignored.
  async function onFile(file: File | undefined) {
    setSubmitProblem(null);
    const read = ++readCount.current; // this read's number; a later pick makes it stale
    const stale = () => read !== readCount.current;
    if (!file) return setReport({ status: "none" });
    // Too big is refused before a single byte is read into memory.
    if (file.size === 0) return fail("report_missing");
    if (file.size > MAX_TREND_REPORT_BYTES) return fail("report_too_big");
    setReport({ status: "reading" });
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (stale()) return;
    const problem = checkTrendReport(bytes);
    if (problem !== null) return fail(problem);
    try {
      const { pages, totalPages } = await readPdfPages(bytes, MAX_REPORT_PAGES_READ);
      if (stale()) return;
      const joined = joinReportPages(pages);
      if (Array.from(joined.text).length < MIN_REPORT_CHARS) return fail("report_no_text");
      setReport({ status: "ready", text: joined.text, pagesUsed: joined.pagesUsed, totalPages, truncated: joined.truncated });
    } catch {
      if (!stale()) fail("report_unreadable");
    }
  }

  // No report text yet (none picked, still reading, or a problem): don't send the form.
  function beforeSubmit(event: FormEvent<HTMLFormElement>) {
    if (report.status === "ready") return setSubmitProblem(null);
    event.preventDefault();
    setSubmitProblem(report.status === "reading" ? "Please wait: the report is still being read." : (calendarErrorMessage("report_missing") ?? "Choose the trend report."));
  }

  const toggle = (id: string) => setPlatforms((list) => (list.includes(id) ? list.filter((p) => p !== id) : [...list, id]));

  return (
    <>
      <form action={generate} onSubmit={beforeSubmit} className="card mt-8 grid max-w-5xl gap-6 p-5" aria-busy={pending}>
        <fieldset className="grid gap-3">
          <legend className="eyebrow max-sm:mx-auto max-sm:text-center">Trend report</legend>
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">Social media trend report (PDF, up to 20 MB)</span>
            {/* No `name`: the file is never sent. Only its text goes, in the hidden field below. */}
            <input type="file" accept="application/pdf,.pdf" className="w-full min-w-0" onChange={(e) => onFile(e.target.files?.[0])} />
            <span className="text-sm text-fg-soft">
              A report you downloaded from a social platform or research firm. Your browser reads the words in it; only those words
              are sent to Anthropic, and we never store them. Charts and pictures aren&apos;t read.
            </span>
          </label>
          {report.status === "ready" && <input type="hidden" name={CALENDAR_FIELDS.reportText} value={report.text} />}
          {/* role="status" so a screen reader hears when reading finishes; problems use role="alert". */}
          <p role="status" className="m-0 text-fg-soft">
            {report.status === "reading" && "Reading the report…"}
            {report.status === "ready" &&
              (report.truncated
                ? `Read. The report is long, so the text of the first ${report.pagesUsed} of ${report.totalPages} pages will be used.`
                : `Read: ${report.totalPages} ${report.totalPages === 1 ? "page" : "pages"}${report.totalPages > MAX_REPORT_PAGES_READ ? ` (the first ${MAX_REPORT_PAGES_READ} were read)` : ""}.`)}
          </p>
          {report.status === "error" && (
            <p role="alert" className="alert m-0">
              {report.message}
            </p>
          )}
        </fieldset>

        <fieldset className="grid gap-4">
          <legend className="eyebrow max-sm:mx-auto max-sm:text-center">Your business</legend>
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">Company or brand name</span>
            <input name={CALENDAR_FIELDS.company} type="text" required maxLength={MAX_CAL_COMPANY} value={company} onChange={(e) => setCompany(e.target.value)} />
          </label>
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">What do you sell?</span>
            <textarea
              name={CALENDAR_FIELDS.offer}
              required
              rows={2}
              maxLength={MAX_CAL_OFFER}
              value={offer}
              onChange={(e) => setOffer(e.target.value)}
              placeholder="For example: bookkeeping software for small cafés and restaurants"
            />
            <span className="text-sm text-fg-soft">{count(offer, MAX_CAL_OFFER)}</span>
          </label>
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">Who buys it?</span>
            <textarea
              name={CALENDAR_FIELDS.audience}
              required
              rows={2}
              maxLength={MAX_CAL_AUDIENCE}
              value={audience}
              onChange={(e) => setAudience(e.target.value)}
              placeholder="For example: owners of independent cafés with 2 to 20 staff"
            />
            <span className="text-sm text-fg-soft">{count(audience, MAX_CAL_AUDIENCE)}</span>
          </label>
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">What should these 90 days achieve?</span>
            <textarea
              name={CALENDAR_FIELDS.goal}
              required
              rows={2}
              maxLength={MAX_CAL_GOAL}
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              placeholder="For example: more free-trial sign-ups from café owners"
            />
            <span className="text-sm text-fg-soft">{count(goal, MAX_CAL_GOAL)}</span>
          </label>
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">Tone (optional)</span>
            <input name={CALENDAR_FIELDS.tone} type="text" maxLength={MAX_CAL_TONE} value={tone} onChange={(e) => setTone(e.target.value)} placeholder="For example: warm, practical, a little funny" />
          </label>
        </fieldset>

        <fieldset className="grid gap-2">
          <legend className="eyebrow max-sm:mx-auto max-sm:text-center">Where will you post?</legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 md:grid-cols-4">
            {CALENDAR_PLATFORMS.map((p) => (
              <label key={p.id} className="flex items-center gap-2">
                <input type="checkbox" name={CALENDAR_FIELDS.platforms} value={p.id} checked={platforms.includes(p.id)} onChange={() => toggle(p.id)} />
                <span>{p.label}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset className="grid gap-4">
          <legend className="eyebrow max-sm:mx-auto max-sm:text-center">How often, and from when?</legend>
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">Posts per week (all platforms together)</span>
            <select name={CALENDAR_FIELDS.postsPerWeek} className="w-full min-w-0" value={rate} onChange={(e) => setRate(e.target.value)}>
              {RATES.map((n) => (
                <option key={n} value={String(n)}>
                  {n} a week (about {n * 13} posts)
                </option>
              ))}
            </select>
          </label>
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">Start date</span>
            <input
              name={CALENDAR_FIELDS.startDate}
              type="date"
              required
              min={addDays(today, -1)}
              max={addDays(today, MAX_START_DAYS_AHEAD)}
              value={start}
              onChange={(e) => setStart(e.target.value)}
            />
            <span className="text-sm text-fg-soft">The plan covers 90 days from this date.</span>
          </label>
        </fieldset>

        {/* The buyer's journey, in the company's own words. All optional: an empty note means the AI uses our general
            description of the stage (shown as the placeholder). */}
        <fieldset className="grid gap-4">
          <legend className="eyebrow max-sm:mx-auto max-sm:text-center">Your buyer&apos;s journey (optional)</legend>
          <p className="m-0 text-fg-soft">What do your buyers need, ask or worry about at each stage? Leave a stage empty to use the general idea shown.</p>
          {JOURNEY_STAGES.map((s) => (
            <label key={s.id} className="grid grid-cols-1 gap-1">
              <span className="eyebrow">{s.label}</span>
              <textarea
                name={CALENDAR_FIELDS.stagePrefix + s.id}
                rows={2}
                maxLength={MAX_CAL_STAGE_NOTE}
                value={notes[s.id]}
                onChange={(e) => setNotes((n) => ({ ...n, [s.id]: e.target.value }))}
                placeholder={s.need}
              />
            </label>
          ))}
        </fieldset>

        {submitProblem && (
          <p role="alert" className="alert m-0">
            {submitProblem}
          </p>
        )}
        {state.status === "error" && (
          <p role="alert" className="alert m-0">
            {calendarErrorMessage(state.error) ?? "Sorry, that didn't work. Please try again."}
          </p>
        )}
        <div className="grid gap-2">
          <button type="submit" className="btn w-fit" disabled={pending || report.status === "reading"}>
            {pending ? "Planning… (this can take up to two minutes)" : "Plan my calendar"}
          </button>
          <p className="eyebrow m-0 text-muted">{CALENDAR_TEMPORARY_NOTE}</p>
        </div>
      </form>

      {/* Keyed on the answer, so a new plan starts fresh edits. */}
      {state.status === "done" && <SocialCalendarEditor key={JSON.stringify(state.plan)} plan={state.plan} brief={state.brief} />}
    </>
  );
}
