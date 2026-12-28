"use client";

// The 90-day plan on screen: the phases, the stage mix, the trends from the report, then the calendar itself, one week per
// row, and the spreadsheet download. Every post can be edited or deleted, and posts can be added.
//
// NOTHING IS SAVED. The plan lives in React state only. Until the company has downloaded the latest version, leaving the
// page asks "Leave site?" (the browser's own `beforeunload` question), so a click on a link can't throw away an hour of
// edits. Edits are checked with `checkCalendarPost`, the same validator as the model's answer (an edit is no more trusted
// than the model). They are not run through the server's language check: they never leave this browser and are never
// shown to anyone else, and the spreadsheet only holds what the company itself typed or was shown.
//
// ACCESSIBILITY. Platform and journey stage are always written out as words on each post (never colour alone). Each week is
// a heading; each post is a button whose spoken name says what it is. The edit panel opens right under its week and takes
// focus; deleting asks first (ConfirmDialog, WCAG 3.3.4).
import { useEffect, useMemo, useRef, useState } from "react";
import {
  CALENDAR_DAYS,
  CALENDAR_PHASES,
  CALENDAR_PLATFORMS,
  CALENDAR_WEEKS,
  JOURNEY_STAGES,
  MAX_CAPTION,
  MAX_CTA,
  MAX_HOOK,
  POST_FORMATS,
  calendarFileName,
  calendarWorkbook,
  checkCalendarPost,
  dateToDay,
  dayToDate,
  formatLabel,
  platformLabel,
  postEditErrorMessage,
  sortPosts,
  stageLabel,
  stageMix,
  type CalendarBrief,
  type CalendarPlan,
  type CalendarPost,
} from "@/lib/social-calendar";
import { XLSX_MIME_TYPE, buildXlsx } from "@/lib/xlsx-writer";
import ConfirmDialog from "./ConfirmDialog";

// A post on screen carries a local id (for React and for "which one am I editing"); the id never leaves the browser.
type Row = { id: number; post: CalendarPost };

// The edit form's fields, all as the strings the inputs hold.
type Draft = { date: string; platform: string; stage: string; format: string; hook: string; caption: string; cta: string; hashtags: string; trend: string };

const ALL_PLATFORM_IDS = CALENDAR_PLATFORMS.map((p) => p.id);

// "Mon 4 Jan", worked out in UTC so the shown day is the plan's day wherever the browser is.
const SHORT_DATE = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const showDate = (iso: string) => SHORT_DATE.format(new Date(`${iso}T00:00:00Z`));

const draftOf = (post: CalendarPost, start: string): Draft => ({
  date: dayToDate(start, post.day),
  platform: post.platform,
  stage: post.stage,
  format: post.format,
  hook: post.hook,
  caption: post.caption,
  cta: post.cta,
  hashtags: post.hashtags.join(" "),
  trend: post.trend === null ? "" : String(post.trend),
});

export default function SocialCalendarEditor({ plan, brief }: { plan: CalendarPlan; brief: CalendarBrief }) {
  const start = brief.startDate;
  const [rows, setRows] = useState<Row[]>(() => plan.posts.map((post, i) => ({ id: i + 1, post })));
  const nextId = useRef(plan.posts.length + 1);
  // Which post is open: a row id, or "new" (with the week it is being added to). Null when nothing is open.
  const [editing, setEditing] = useState<{ id: number | "new"; week: number } | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // True once the current version has been downloaded; any change sets it back to false.
  const [saved, setSaved] = useState(false);
  const [downloadProblem, setDownloadProblem] = useState<string | null>(null);
  const panelHeading = useRef<HTMLHeadingElement>(null);

  // Ask before leaving while there is something not yet downloaded (the browser shows its own wording).
  useEffect(() => {
    if (saved) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [saved]);

  // Move focus to the edit panel when it opens, so keyboard and screen reader users land in it.
  useEffect(() => {
    if (editing !== null) panelHeading.current?.focus();
  }, [editing]);

  const posts = useMemo(() => sortPosts(rows.map((r) => r.post)), [rows]);
  const mix = useMemo(() => stageMix(posts), [posts]);
  const lastDate = dayToDate(start, CALENDAR_DAYS);

  function open(row: Row) {
    setEditing({ id: row.id, week: Math.ceil(row.post.day / 7) });
    setDraft(draftOf(row.post, start));
    setProblem(null);
  }

  function openNew(week: number) {
    const day = (week - 1) * 7 + 1;
    // A new post starts on the week's first day, on the first chosen platform, at the stage that leads this part of the plan.
    const stage = day <= 30 ? "awareness" : day <= 60 ? "consideration" : "decision";
    setEditing({ id: "new", week });
    setDraft({ date: dayToDate(start, day), platform: brief.platforms[0] ?? "linkedin", stage, format: "image", hook: "", caption: "", cta: "", hashtags: "", trend: "" });
    setProblem(null);
  }

  function close() {
    setEditing(null);
    setDraft(null);
    setProblem(null);
  }

  // Checks the draft with the same validator as the model's answer, then saves it into the plan.
  function save() {
    if (editing === null || draft === null) return;
    const raw = {
      day: dateToDay(start, draft.date),
      platform: draft.platform,
      stage: draft.stage,
      format: draft.format,
      hook: draft.hook,
      caption: draft.caption,
      cta: draft.cta,
      hashtags: draft.hashtags,
      trend: draft.trend === "" ? null : Number(draft.trend),
    };
    const checked = checkCalendarPost(raw, ALL_PLATFORM_IDS, plan.trends.length);
    if (!checked.ok) {
      setProblem(postEditErrorMessage(checked.error) ?? "Please check this post.");
      return;
    }
    const post = checked.post;
    setRows((list) => (editing.id === "new" ? [...list, { id: nextId.current++, post }] : list.map((r) => (r.id === editing.id ? { ...r, post } : r))));
    setSaved(false);
    close();
  }

  function remove(id: number) {
    setRows((list) => list.filter((r) => r.id !== id));
    setSaved(false);
    close();
  }

  // Builds the spreadsheet here in the browser from what is on screen (edits included): nothing goes to a server.
  function download() {
    setDownloadProblem(null);
    try {
      const bytes = buildXlsx(calendarWorkbook({ ...plan, posts }, brief));
      const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: XLSX_MIME_TYPE }));
      const link = document.createElement("a");
      link.href = url;
      link.download = calendarFileName(start);
      link.click();
      URL.revokeObjectURL(url);
      setSaved(true);
    } catch {
      setDownloadProblem("Sorry, the spreadsheet couldn't be made. Please try again.");
    }
  }

  const set = (field: keyof Draft) => (event: { target: { value: string } }) => setDraft((d) => (d === null ? d : { ...d, [field]: event.target.value }));

  // The edit panel, drawn under the week it belongs to.
  function panel() {
    if (editing === null || draft === null) return null;
    const row = editing.id === "new" ? null : rows.find((r) => r.id === editing.id);
    return (
      <div className="card mt-3 grid gap-4 p-4">
        <h4 ref={panelHeading} tabIndex={-1} className="m-0">
          {row ? "Edit post" : `New post in week ${editing.week}`}
        </h4>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">Date</span>
            <input type="date" min={start} max={lastDate} value={draft.date} onChange={set("date")} />
          </label>
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">Platform</span>
            <select className="w-full min-w-0" value={draft.platform} onChange={set("platform")}>
              {CALENDAR_PLATFORMS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">Journey stage</span>
            <select className="w-full min-w-0" value={draft.stage} onChange={set("stage")}>
              {JOURNEY_STAGES.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">Format</span>
            <select className="w-full min-w-0" value={draft.format} onChange={set("format")}>
              {POST_FORMATS.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="grid grid-cols-1 gap-1">
          <span className="eyebrow">Hook (the opening line)</span>
          <input type="text" maxLength={MAX_HOOK} value={draft.hook} onChange={set("hook")} />
        </label>
        <label className="grid grid-cols-1 gap-1">
          <span className="eyebrow">Caption</span>
          <textarea rows={4} maxLength={MAX_CAPTION} value={draft.caption} onChange={set("caption")} />
          <span className="text-sm text-fg-soft">
            {Array.from(draft.caption).length} of {MAX_CAPTION} characters.
          </span>
        </label>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">Call to action</span>
            <input type="text" maxLength={MAX_CTA} value={draft.cta} onChange={set("cta")} />
          </label>
          <label className="grid grid-cols-1 gap-1">
            <span className="eyebrow">Hashtags (separated by spaces)</span>
            <input type="text" value={draft.hashtags} onChange={set("hashtags")} placeholder="#smallbusiness #cafes" />
          </label>
        </div>
        <label className="grid grid-cols-1 gap-1">
          <span className="eyebrow">Trend from the report</span>
          <select className="w-full min-w-0" value={draft.trend} onChange={set("trend")}>
            <option value="">No particular trend</option>
            {plan.trends.map((t, i) => (
              <option key={i} value={String(i + 1)}>
                {i + 1}. {t.title}
              </option>
            ))}
          </select>
        </label>
        {problem && (
          <p role="alert" className="alert m-0">
            {problem}
          </p>
        )}
        <div className="flex flex-wrap gap-3">
          <button type="button" className="btn" onClick={save}>
            {row ? "Save changes" : "Add post"}
          </button>
          <button type="button" className="btn-secondary" onClick={close}>
            Cancel
          </button>
          {row && (
            <ConfirmDialog
              label="Delete post"
              title="Delete this post?"
              warning="It will be removed from the plan. This can't be undone (nothing is saved anywhere)."
              confirmLabel="Yes, delete this post"
              onConfirm={() => remove(row.id)}
            />
          )}
        </div>
      </div>
    );
  }

  return (
    <section className="mt-10 grid gap-8" aria-labelledby="plan-heading">
      <div className="grid gap-3">
        <h2 id="plan-heading" className="m-0">
          Your 90-day plan
        </h2>
        <p className="m-0">
          {posts.length} posts from {showDate(start)} to {showDate(lastDate)}. Select a post to edit it.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="btn" onClick={download}>
            Download spreadsheet (.xlsx)
          </button>
          <span className="text-fg-soft" role="status">
            {saved ? "Downloaded. Any change after this needs a new download." : "Not downloaded yet: nothing is saved."}
          </span>
        </div>
        {downloadProblem && (
          <p role="alert" className="alert m-0">
            {downloadProblem}
          </p>
        )}
      </div>

      {/* The three phases and how many posts of each stage fall in each: the journey at a glance. */}
      <div className="grid gap-3">
        <h3 className="m-0">The journey, month by month</h3>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {CALENDAR_PHASES.map((phase, i) => (
            <div key={phase.label} className="card grid content-start gap-2 p-4">
              <p className="eyebrow m-0">{phase.label}</p>
              <p className="m-0">
                <strong>{plan.phases[i]?.theme}</strong>
              </p>
              <p className="m-0 text-fg-soft">{plan.phases[i]?.focus}</p>
            </div>
          ))}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[32rem] text-left">
            <caption className="eyebrow pb-2 text-left">Posts per journey stage</caption>
            <thead>
              <tr>
                <th scope="col">Days</th>
                {JOURNEY_STAGES.map((s) => (
                  <th key={s.id} scope="col">
                    {s.label}
                  </th>
                ))}
                <th scope="col">All</th>
              </tr>
            </thead>
            <tbody>
              {mix.map((m) => (
                <tr key={m.label} className="border-t border-line">
                  <th scope="row">{m.label}</th>
                  {JOURNEY_STAGES.map((s) => (
                    <td key={s.id}>{m.counts[s.id]}</td>
                  ))}
                  <td>{m.total}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="grid gap-3">
        <h3 className="m-0">Trends from your report</h3>
        <ol className="m-0 grid gap-2">
          {plan.trends.map((t, i) => (
            <li key={i}>
              <strong>{t.title}</strong>: {t.summary} <span className="text-fg-soft">({posts.filter((p) => p.trend === i + 1).length} posts)</span>
            </li>
          ))}
        </ol>
      </div>

      {/* The calendar: one block per week, seven day cells side by side on wide screens (1280px and up: narrower than that a
          day cell is too thin for a stage label such as "Consideration", which never wraps), stacked below that, where empty days are hidden to save scrolling. */}
      <div className="grid gap-6">
        <h3 className="m-0">The calendar</h3>
        {Array.from({ length: CALENDAR_WEEKS }, (_, w) => w + 1).map((week) => {
          const first = (week - 1) * 7 + 1;
          const days = Array.from({ length: Math.min(7, CALENDAR_DAYS - first + 1) }, (_, i) => first + i);
          const weekRows = rows.filter((r) => Math.ceil(r.post.day / 7) === week);
          return (
            <div key={week} className="grid gap-2">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h4 className="m-0">
                  Week {week} <span className="text-fg-soft">({weekRows.length} posts)</span>
                </h4>
                <button type="button" className="btn-secondary" onClick={() => openNew(week)}>
                  Add a post to week {week}
                </button>
              </div>
              <div className="grid grid-cols-1 gap-2 xl:grid-cols-7">
                {days.map((day) => {
                  const date = dayToDate(start, day);
                  const dayRows = sortRows(weekRows.filter((r) => r.post.day === day));
                  return (
                    <div key={day} className={`grid min-w-0 content-start gap-2 border border-line p-2 ${dayRows.length === 0 ? "max-xl:hidden" : ""}`}>
                      <p className="eyebrow m-0">{showDate(date)}</p>
                      {dayRows.map((r) => (
                        <button
                          key={r.id}
                          type="button"
                          onClick={() => open(r)}
                          aria-label={`Edit post: ${platformLabel(r.post.platform)}, ${stageLabel(r.post.stage)}, ${formatLabel(r.post.format)}, ${showDate(date)}: ${r.post.hook}`}
                          aria-pressed={editing?.id === r.id}
                          className="card grid w-full min-w-0 gap-1 p-2 text-left"
                        >
                          <span className="text-sm font-bold">{platformLabel(r.post.platform)}</span>
                          <span className="tag w-fit max-w-full break-words">{stageLabel(r.post.stage)}</span>
                          <span className="text-sm break-words">{r.post.hook}</span>
                        </button>
                      ))}
                    </div>
                  );
                })}
              </div>
              {editing?.week === week && panel()}
            </div>
          );
        })}
      </div>
    </section>
  );
}

// Rows of one day in the same order the spreadsheet uses (by platform), so screen and file agree.
function sortRows(rows: Row[]): Row[] {
  const order = CALENDAR_PLATFORMS.map((p) => p.id as string);
  return [...rows].sort((a, b) => order.indexOf(a.post.platform) - order.indexOf(b.post.platform));
}
