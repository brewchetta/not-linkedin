# Plan: "Report a bug" feature

Status: PLAN ONLY (nothing built). Written 2026-12-16 on branch `claude/bug-report-plan-a6fa54`
(starts from `feature/dual-redesign`). Hand this to a build session after the owner answers the
open questions in section 8.

Everything below reuses machinery the repo already has: security-definer RPCs with no table grants
(like `report_board_post`, `get_my_company_review`), `takeBudget` + DB-side limits (like board chat),
the language matcher (`screen_text`), the admin panel pattern (`assert_site_admin`, `/admin/chat`),
`logSecurityEvent`, the moderation emails' one-switch test mode, and `sendResendEmail`.
Nothing new needs an npm package.

---

## 1. User experience

### Who can report
**Signed-in people AND companies only (phase 1).** Reasons: the proxy already redirects every
signed-out request to `/login`; signed-out reporting needs per-IP budgets and a CAPTCHA (still an open
item, audit F7); and a reporter we can identify can be told the outcome. (A bug *on the login page
itself* is the one real gap: see open question 1.)

Note: the brief mentions an existing `/login` "contact us" stand-in. **I found none on this branch**
(`src/app/login`, `layout.tsx`, `SiteNav.tsx` contain no contact/feedback text, and the layout has no
footer at all). Check the other branches before building; if one has it, replace it with a link to this.

### Entry points
1. **A new small site footer** (`src/app/_components/SiteFooter.tsx`, rendered in `layout.tsx` under
   `<main>`, signed-in only): "Report a bug" and "My bug reports". The nav already has 8 links, so no
   new nav item. The link is a tiny client component (`ReportBugLink`) that adds
   `?from=<usePathname()>` (path only, never the query string) so the form knows which page you were on.
2. **A link inside the chat widget** ("Something broken? Report a bug"), same `?from=`. **The chatbot
   must NOT get a "file a bug" tool**: its tool allowlist is a privacy promise pinned by
   `chatbot.test.ts`, and a tool would let page text or a prompt injection file reports. A plain link
   only.
3. **Phase 3: an error page.** There is no `src/app/error.tsx` today. Add one showing "Something went
   wrong" with the Next error `digest` and a "Report this" link carrying `?ref=<digest>` (stored as
   `error_ref`, which lets an admin match the report to the `app.error` security event).

### The form (`/bugs/new`, plain `<form>`, works without JavaScript)
| Field | Required | Limit | Notes |
|---|---|---|---|
| Summary (`title`) | yes | 1-120 | one line |
| What happened (`actual`) | yes | 1-2000 | |
| What you expected (`expected`) | no | 1-500 | |
| Steps to reproduce (`steps`) | no | 1-1500 | textarea, numbered by the person |
| How bad is it (`reporter_severity`) | yes | radio | `cosmetic` "Looks wrong", `annoying` "Works, but badly", `blocked` "I can't do what I came to do" (words, not colour) |
| Page (`page_route`) | auto | | prefilled from `?from=`, shown read-only as "Reported from: /jobs/:id"; person may clear it |
| "This might be a security or privacy problem" (`is_security`) | checkbox | | see section 4 |

No screenshot in phase 1 (see open question 3). The form states plainly, above the button: "Staff can
read this report and your name. Don't paste passwords or other people's private information. We attach
the page, the site version and your browser type, nothing else." The `maxLength` attributes use the
same constants the server checks (exported from `src/lib/bug-report.ts`).

### After sending
Redirect to `/bugs/<id>?notice=sent` (a fixed code, like every board/admin notice): "Thanks. Report
#N is received. Its status shows here." No free text travels in the address.

### Seeing the status of your own reports
- `/bugs`: your reports, newest first (title, `#N`, status tag, date, updated date). 20 per page.
- `/bugs/[id]`: your report as filed, the status (a `.tag` WITH words: Received, Looking into it,
  Need more info, Fixed, Won't fix, Couldn't reproduce, Merged with another report, Closed), and
  the **staff message** if there is one. When staff leave no message the page shows a fixed default
  sentence per status (a constant in `bug-report.ts`, tested). Never shown to the reporter: admin note,
  admin severity, who handled it, other people's reports, GitHub links, the number of the report it was
  merged into.
- No "me too" button and no public list (it would reveal who hit what; dedupe is the admin's job).

### Fitting both looks
Only the semantic tokens and shared classes, no side names: `.card` for each report, `.eyebrow` labels,
`.btn` submit, `.alert` / `.alert-notice` for errors/notices (fixed `?error=` / `?notice=` codes),
`.tag` / `.tag-quiet` / `.tag-accent` for status, `.chip` radio pills for severity (selected state also
shows a tick character, not colour alone), `text-fg-soft` helper text, placeholders `fg-faint` only.
Worker may get a `.scribble` heading and `.tilt-sm` on the confirmation card via `.worker-only`
(decoration only). Contrast floor 4.05:1; error text never colour-only. The footer is one line of
`text-fg-soft` links with `border-t border-line`.

---

## 2. Data and privacy

### Table `bug_reports` (new migration, next free number: 0043 or later, check other branches)
RLS ON, **no policy, `revoke all` from anon and authenticated**; every read and write goes through
security-definer functions with a pinned `search_path` (same approach as `board_post_reports`,
`company_reviews`).

| Column | Notes |
|---|---|
| `id` bigint identity PK | the "#N" shown to people |
| `reporter_id` uuid NOT NULL -> `accounts` ON DELETE CASCADE | deleting an account deletes its reports (privacy over history; staff can copy text out first) |
| `title`, `actual`, `expected`, `steps` | CHECK char_length bounds (120 / 2000 / 500 / 1500), `expected` and `steps` nullable |
| `reporter_severity` | CHECK in (`cosmetic`,`annoying`,`blocked`) |
| `is_security` boolean default false | |
| `page_route` text null | CHECK `^/[A-Za-z0-9/_:.-]*$`, <= 120. **Normalised path only** (see below) |
| `app_version` text null <= 40 | short commit id from `VERCEL_GIT_COMMIT_SHA` (server side), `dev` locally |
| `client_class` text null <= 60 | e.g. `Chrome 131 / Windows / desktop` |
| `site_look` text | `worker` or `corporate` (server-derived from account type: useful because the two looks can have different bugs) |
| `environment` text | `development`/`production`/`test` like `security_events` (dev and prod share the hosted project, audit F21) |
| `error_ref` text null <= 40 | Next error digest |
| `screen_category` text null | soft language flag (section 3) |
| `status` | CHECK in (`new`,`triaged`,`needs_info`,`in_progress`,`fixed`,`wont_fix`,`cannot_reproduce`,`duplicate`,`spam`), default `new` |
| `admin_severity` null | CHECK in (`low`,`medium`,`high`,`critical`) |
| `admin_note` text null <= 1000 | PRIVATE to staff |
| `reporter_message` text null <= 1000 | what the reporter sees |
| `duplicate_of` bigint null -> `bug_reports` ON DELETE SET NULL | CHECK `(status = 'duplicate') = (duplicate_of is not null)`, `duplicate_of <> id`; the function always links to the ROOT report (no chains) |
| `github_issue_url` text null | CHECK `^https://github\.com/[^/]+/[^/]+/issues/[0-9]+$`; admin pastes it |
| `created_at`, `updated_at`, `resolved_at`, `resolved_by` -> accounts SET NULL | CHECK `(status in open-states) = (resolved_at is null)` |

Indexes: `(status, created_at)`, `(reporter_id, created_at desc)`, `(page_route, created_at)` (for
"similar reports"). Unique index `(reporter_id, md5(title || '|' || actual))` so a double click or a
script resend gives 23505 -> "you already sent this" instead of a second row.

### Functions
User-callable (granted to `authenticated` only, revoked from anon/public):
`create_bug_report(...)` (returns the new id or raises), `get_my_bug_reports(limit, offset)`,
`get_my_bug_report(id)`. They use `auth.uid()` inside; `get_my_*` return ONLY the caller's rows and
only the reporter-safe columns (no `admin_note`, `admin_severity`, `github_issue_url`, `duplicate_of`,
`screen_category`). Admin functions (section 4) all start with `assert_site_admin()`.

### Automatic context: what is safe
Attached (server-side, never trusted from the form except `page_route`, which is re-validated):
- **page route, normalised**: path only; UUIDs become `:id`, `/p/<handle>` becomes `/p/:handle`, the
  query string and fragment are dropped (`normalizeRoute`, pure, tested). Good for grouping and for
  privacy: it says "Job page", not "this company's job".
- app version (short commit id), environment, coarse user agent class (`classifyUserAgent`, pure:
  browser family + major version, OS family, desktop/mobile; the raw UA is never stored), site look,
  error digest when the report came from the error page.

Never attached: email, IP address (the security log's `ip_hash` on the `bug_report.created` event
already lets an admin correlate abuse, so the table needs no IP column), raw user agent, referer
(browsers send the full URL with query), cookies, local storage, request/form bodies, console logs,
DOM/screenshots, anything from `people` (never `is_job_seeking` / `open_to_matches`; never
`select('*')`), job/company text, reviews. Whether the reporter is a person or company is a join on
`accounts` at read time, not copied.

### Relation to `security_events`
Separate things. `bug_reports` is product data the owner reads; `security_events` stays the
append-only detection log. A report writes ONE event (`bug_report.created`: actor, severity word,
`security` true/false, `subject` = the report number; never any text, route or title). Reports and events
are correlated by actor + time, no foreign key. The `app.error` event with the same digest is how an
admin ties a report to a server error.

### Retention
- Open reports: kept.
- Closed reports (fixed, wont_fix, cannot_reproduce, duplicate): deleted **365 days after
  `resolved_at`**; `spam`: **30 days** after it was marked. `prune_bug_reports()` runs daily from pg_cron
  (the `prune_security_events` / `prune_board_chat` pattern). Account deletion cascades.
- Free text is user-written and may contain personal data despite the warning; that is why retention
  is bounded and reads are staff-only.

---

## 3. Abuse controls

1. **Per-account, in the database** (anyone with the public API key can call the RPC directly, so
   the limit cannot live only in the Server Action; board chat does the same): `create_bug_report`
   refuses beyond **5 per hour and 15 per day** per account (counted from the table itself, advisory
   lock against races; a new SQLSTATE such as `NL020`, check `migrations/` for the next free `NLxxx`),
   and refuses when the account already has **20 open reports** (stops one account owning the queue).
2. **Per-account in the app** (before the RPC, like `board-actions.ts`): new
   `perAccountBudget.bugReport` 5/h, family `bug-report` added to `ACCOUNT_BUDGET_FAMILIES`; refusals
   log `bug_report.rate_limited`. Admin changes use the existing `perAccountBudget.adminAction` (120/h).
3. **Shared**: a new `SHARED_BUDGETS.bugReportNotices` (20/h) for the owner notification emails, in
   addition to the existing whole-app `emailsSent` (100/h), so a flood can't burn the Resend quota. If
   the GitHub API is ever added (phase 5) it gets `SHARED_BUDGETS.githubIssues` (20/h).
4. **Length limits mirrored by DB CHECKs**, with a drift test reading the migration (the education /
   perks pattern): title 120, actual 2000, steps 1500, expected 500, admin note 1000, reporter message
   1000. Over-long input is REFUSED, not cut (`parseBugForm` returns the first problem as a fixed
   code). Control and direction-override characters are stripped (`cleanLine` / multi-line variant from
   `clean-text.ts`).
5. **Language screen: soft flag, not a block (recommended).** `create_bug_report` runs the existing
   `screen_text(title || actual || steps || expected)` inside the transaction and stores the returned
   category in `screen_category`; the report is SAVED anyway. Reason: people file bug reports when
   angry ("this f***ing page"), the board's hard block would turn a frustrated user away from
   telling us about a bug, and reports are private to staff (nobody else reads them). The flag shows
   as a tag in the admin queue, never counts toward `language_flags`, and a flagged report is **never
   offered for forwarding** (email body excluded, GitHub prefill disabled) until an admin clears it.
   Owner may prefer the hard block: that means adding `'bug_report'` to the `board_blocked_attempts.kind`
   CHECK and returning NULL like the board writers (open question 2).
6. **Spam handling**: admin "Mark as spam" sets `status = 'spam'`; the queue shows each reporter's
   total / spam counts (`admin_get_bug_report` returns them), with a link to the existing
   `/admin/users/<id>` page where an admin can already **disable the account** (existing function).
   `bug_report_flood` alert rule (section 6).
7. **Bans and disabled accounts**: `create_bug_report` calls the existing `assert_can_take_part`, so a
   board-banned or disabled account gets NL001 ("can't send reports right now"). Reading your own
   reports keeps working for banned accounts (not disabled: they can't sign in). Recommended; the
   alternative (let board-banned people still report) is cheap but opens the spam route.
8. **XSS / injection**: all text is rendered by React (escaped); email goes through `escapeHtml` and
   https-only links; GitHub prefill is URL-encoded and shown to the admin before they click; the
   report text is treated as DATA if anyone ever feeds it to a model (no AI triage in this plan).

---

## 4. Triage: the admin side

### Where
New tab **"Bug reports"** in `src/app/admin/layout.tsx` (next to Reports, Chat reports, Blocked words),
pages `/admin/bugs` (list) and `/admin/bugs/[id]` (detail). Three layers admin-only, as everywhere:
the layout's 404 for non-staff, `adminOnly()` in every Server Action, and `assert_site_admin()` inside
every `admin_*` function. Fixed `?error=` / `?notice=` codes; plain forms.

### Queue (`/admin/bugs`)
Tabs: **Open** (new, triaged, needs_info, in_progress), **Security** (is_security, any open status),
**Closed**, **Spam**. 20 per page, order: security first, then admin severity, then reporter severity,
then oldest. Each row: `#N`, title, route, status tag, reporter severity, admin severity, "security",
"language flag", "N similar", reporter handle (link to the existing `/admin/users/<id>`), age. The
existing `/admin` page's "N accounts are flagged" banner pattern gets a sibling: "N new bug reports".

### Detail and actions
Shows the report in full plus the auto context, the reporter (name, handle, account type, their total
and spam count: **never their email**), a **similar reports** list (`admin_get_similar_bug_reports`:
same `page_route`, open or closed in the last 90 days, newest first; plain equality, no `pg_trgm`
needed; a trigram-on-title upgrade is possible later) and one update form:
status (radio), admin severity, private note, **message to the reporter** (labelled "Shown to the
reporter on their report page"), and "This is a duplicate of #__" (admin types the number; the function
resolves it to the root and refuses a missing report, itself, or a spam one). Duplicates share the root's
outcome: when a root is set to `fixed` (or any closed status), the update function also sets its
duplicates to the same status and message in one statement, so every affected reporter sees the
result; a duplicate whose root is reopened goes back to `triaged`.
`admin_update_bug_report(id, status, severity, note, message, duplicate_of, github_url)` is the single
writer (sets `updated_at`, `resolved_at/by` per the CHECK); `admin_get_bug_reports`,
`admin_get_bug_report`, `admin_get_similar_bug_reports`, `admin_bug_report_counts` are the readers.

### What the reporter is told when it is resolved
In-app first: the status tag and the staff message on `/bugs/<id>`, plus the updated date. **Email
second and optional**: reuse the moderation-email machinery (`pickRecipient` + one `rerouteTo` switch;
in test mode everything goes to the owner's allowlisted address, the same one as
`MODERATION_EMAIL_CONFIG.rerouteTo`, with a "[TEST]" subject and the handle in the banner). Production
sends use the opt-in table that already exists: add a topic `bug_report_updates` to
`email_preferences` (CHECK + `EMAIL_TOPICS`, a drift test ties them) so the unsubscribe link works
without new machinery; no row = no email. The email carries only: report number and title, the new
status word, the staff message. Never the admin's name, the note, other reports, or severity.

### Tell the owner
New report => one email to the allowlisted owner address (`BUG_REPORT_EMAIL_CONFIG.notifyTo`, one
switch, pinned by a test, same value as the moderation test-mode address) with report number, title,
severity words, the `security` flag and a link to `/admin/bugs/<id>`; **no body text** (less personal
data in a mailbox). Sent after the save, best-effort (`external.failed`, subject `resend`, fixed reason
word on failure), under `bugReportNotices` + `emailsSent`, **never fails the submit**. Security-flagged
reports also email at once; everything else could later be a daily summary (phase 4).

### GitHub Issues: recommendation
- **Phase 3 (recommended): no token, no API.** The detail page shows a "Copy as GitHub issue" block
  and a link to `https://github.com/<owner>/<repo>/issues/new?title=...&body=...` (prefilled, body cut
  to ~5000 characters so the address stays under limits). The admin's own GitHub login does the filing,
  after reading what will go out. The prefill contains title, normalised route, app version, client
  class, severity and the three text fields, **never** reporter identity, email, report number link or
  `admin_note`. It is disabled for `is_security` reports and for language-flagged text. `GITHUB_ISSUES_REPO`
  is a plain (non-secret) server env var, validated against `^[\w.-]+/[\w.-]+$`. After filing, the admin
  pastes the issue URL into `github_issue_url` (CHECK-validated).
- **Phase 5 (optional, only if the owner wants one-click): server-created issues** with a fine-grained
  token (Issues: read/write on this ONE repo, nothing else), `GITHUB_ISSUES_TOKEN` server-only and
  Sensitive on Vercel (not on Preview), an admin-pressed button per report (never automatic), same
  exclusions as above, `SHARED_BUDGETS.githubIssues`, failures logged as `external.failed` subject
  `github`. Risks that make it a poor first step: a leaked token can write to the repo; a **public**
  repo publishes whatever the reporter typed (names, accidental personal data) and cannot be undone;
  issue text may later be read by other tools/AI (prompt injection); and one more outside service to
  rate-limit. Verify the repo's visibility before building this.

---

## 5. Build order (phases, sizes, tests)

Sizes: S = a few hours, M = about a day, L = 2+ days.

**Phase 0 (owner, 15 min):** answer section 8.

**Phase 1: file a report and see your own (M)**
- Migration A: `bug_reports` + indexes, `create_bug_report`, `get_my_bug_reports`, `get_my_bug_report`,
  the DB rate limits, soft `screen_category`, `prune_bug_reports()` + pg_cron job.
- Code: `src/lib/bug-report.ts` (pure: limits, severities/statuses/labels, default status messages,
  `parseBugForm`, `normalizeRoute`, `classifyUserAgent`, `safeFromPath` (same idea as
  `safeBackPath`), fixed error/notice codes with `Object.hasOwn`, `bugErrorFromDb`, hrefs);
  `src/app/bug-actions.ts` (`submitBugReport`: session user, parse, `takeBudget`, RPC, event, redirect);
  pages `/bugs/new`, `/bugs`, `/bugs/[id]`; `SiteFooter`, `ReportBugLink`, widget link; events
  `bug_report.created`, `.security_flagged`, `.rate_limited` added to `SECURITY_EVENT_TYPES`, the
  `bug-report` budget family, `perAccountBudget.bugReport`.
- Tests: `bug-report.test.ts` (both sides of every limit: title 120/121, actual 2000/2001, steps
  1500/1501, expected 500/501; the route normaliser on UUIDs, handles, queries, fragments, `//evil`,
  `..`; UA classes for 6 real strings; every message names the right field; no user-facing message
  says something it shouldn't; drift tests read the migration for limits, statuses, severities, the 5/h,
  15/day and 20-open numbers, RLS on, no grants, functions pinned `search_path`, `authenticated` only).
  Integration `tests/integration/27-bug-reports.test.ts` (use the next free number): both tables and
  functions closed to anon (`assertNoPrivilege`); person and company can file; `get_my_*` return only
  own rows and the whole JSON never contains another user's report, `admin_note`, `reporter_id` or
  `screen_category`; boundaries at limits; the 5th report passes and the 6th fails; the 21st open
  report fails; duplicate content gives 23505; disabled/banned refused (NL001); a swearing report is
  saved with a flag while a clean one has none; backdated rows prove the prune boundaries (364/365
  days, 29/30 days); account deletion cascades.
- Mutation checks (per CLAUDE.md, back up and restore, never `git checkout`): drop the per-hour limit,
  the open-report cap, the owner filter in `get_my_bug_reports`, the length CHECKs, the `Object.hasOwn`
  lookups, the route normaliser's UUID rule; each must fail a test.

**Phase 2: triage (M)**
- Migration B: `admin_get_bug_reports`, `admin_get_bug_report`, `admin_get_similar_bug_reports`,
  `admin_update_bug_report`, `admin_bug_report_counts` + the alert-rule rows.
- Code: `/admin/bugs`, `/admin/bugs/[id]`, admin layout tab, `adminBugUpdate` action (`adminOnly()`,
  `takeBudget(adminAction)`), `bug-report-email.ts` (pure builders, `BUG_REPORT_EMAIL_CONFIG`) and a
  server-only `bug-report-notify.ts` (owner notification), events `admin.bug_report_updated`.
- Tests: `bug-report-email.test.ts` (escaping, https-only links, no body text, the pinned
  `notifyTo`); integration `28-admin-bug-reports.test.ts` (non-admin gets nothing/42501 from every
  function; update sets `resolved_at`; duplicate rules: self, missing, chain collapses to the root,
  spam target refused; root `fixed` cascades to duplicates; the reporter-safe view still hides admin
  fields afterwards; reopening). Mutation checks: skip `assert_site_admin`, drop the cascade, break the
  chain collapse, break the resolved CHECK.

**Phase 3: polish (S)**: GitHub prefill link + copy block (`bug-report-github.ts`, pure, tested:
encoding, 5000-char cut, exclusion of identity/security/flagged), `src/app/error.tsx` with the digest,
`error_ref`.

**Phase 4: reporter follow-up (S-M)**: email topic `bug_report_updates` (+ unsubscribe wiring),
`needs_info` becomes usable together with a small `bug_report_comments` table (reporter and staff,
owner-only reads, same limits/screen) so the reporter can answer; optional daily owner summary.

**Phase 5: optional (M each)**: private-bucket screenshot (pattern of "Resumes": private bucket, 1 file,
JPG/PNG/WebP 2 MB, real-bytes sniff as in `inspiration-files.ts`, owner + admin read through a route that
checks, never a signed URL, plus a warning that screenshots may show private information); server-side
GitHub issue creation; signed-out reports (needs CAPTCHA + per-IP fingerprint budget + `reporter_id`
nullable + an `ALWAYS_OPEN_PATHS` entry).

**Hosted rollout**: apply each migration to the hosted project via the Supabase MCP with comments
stripped (as every migration so far), then verify with SQL (RLS on, no table grants, functions closed to
anon, cron job present). Ask the owner first; set `GITHUB_ISSUES_REPO` / `RESEND_*` on Vercel as needed.

---

## 6. Security events and alert rules

New event types (`SECURITY_EVENT_TYPES`): `bug_report.created` (info), `bug_report.security_flagged`
(warn), `bug_report.rate_limited` (warn), `admin.bug_report_updated` (info), later `bug_report.forwarded`
(info, details `via: github|email`). The actor is logged; details are only the severity word and a
boolean; **never** title, text, route, or the report's contents. Note `review`, `company`, `email`, `ip`
are forbidden detail keys already; `security` and `severity` are fine.

New rows in `security_alert_rules` (added by migration B, thresholds are data, tunable without a deploy):
- `bug_report_flood`: 10 `bug_report.created` or `.rate_limited` per `actor_id` / hour, warn.
- `bug_report_source_flood`: 20 per `ip_hash` / hour, warn (needs the trusted-proxy note from F7).
- `security_bug_reported`: 1 `bug_report.security_flagged` per 60 min (`group_by = 'none'`), warn: every
  "I think this is a security problem" lands on the alerts dashboard as well as the owner's mailbox.

---

## 7. Documentation and checklists the build session must update

- **CLAUDE.md**: new section "Bug reports" (tables, functions, privacy rules: owner-only reads, no
  admin fields to reporters, what context is attached and what never is, limits, retention, emails and
  the test-mode switch, what is not built); add the new migration to the Setup list; add the footer and
  routes to the page notes; add the `bug_report.*` events to "Security logging"; add the budgets to
  "Limits on outside calls"; update the testing paragraph (test counts, new integration files); add
  `docs/plans/` mention.
- **`.claude/skills/pen-test/tester-brief.md`**: new promises and entry points: reports readable only by
  their author and staff; `get_my_bug_report(<another person's id>)` returns nothing; direct table access
  refused; the DB rate limit and open cap bypassed through the API; `admin_*` functions from a normal
  account; duplicate-of tricks; XSS in every text field and in the admin pages; stored text in email
  and in the GitHub prefill; length limits through the API; `page_route` injection (`javascript:`,
  `//host`).
- **`.claude/skills/owasp-full-audit/categories.md`**: A01 (owner-only reads, admin functions), A02/A05
  (no secrets in the prefill, `GITHUB_ISSUES_REPO` validated, token handling if phase 5), A04 (rate
  limits, retention), A09 (events and alert rules), A10 (the email/GitHub failure path never breaks the
  submit).
- **`knowledge/site/`**: the privacy document must be updated (bug reports exist, staff can read them with
  the reporter's name, what is attached, retention) and optionally a short "how to report a bug"
  document; both must be exactly true; re-run `npm run knowledge:sync` after.
- `.env.local.example`: `GITHUB_ISSUES_REPO` (phase 3), `GITHUB_ISSUES_TOKEN` (phase 5 only).

---

## 8. Risks and open questions (owner decides; my recommendation first)

1. **Signed-out reporting?** Recommend **no** for now (signed-in only). A bug on `/login` or `/signup`
   can be reported by email to the owner until a CAPTCHA exists. The table keeps `reporter_id NOT NULL`;
   relaxing it later is a small migration.
2. **Language screen: block or flag?** Recommend **soft flag** (save, tag, never forward). Hard block
   frustrates exactly the people who most need to report.
3. **Screenshots?** Recommend **defer** (phase 5). They can reveal other people's data, need a private
   bucket and a sniffed-bytes check, and the form can ask for steps instead.
4. **GitHub?** Recommend the **prefilled-link** approach (no token). Decide the repo and confirm
   whether it is public before ever adding the API button.
5. **Who gets emailed?** Recommend: owner notification now (one switch, allowlisted address, no body
   text); reporter emails only in test mode (rerouted) until the owner is happy, then opt-in via
   `email_preferences`. In-app status is the primary channel.
6. **Security-flagged reports**: Recommend a checkbox plus an owner email, and a hard rule that such a
   report is never auto-forwarded. The form should also say "don't post details publicly".
7. **Retention**: Recommend 365 days after closing, 30 days for spam; confirm the numbers.
8. **Reporter severity vs staff severity**: Recommend keeping both (the reporter's is a hint, staff's
   orders the queue).
9. **Account deletion**: Recommend cascade (reports go with the account). Alternative: keep anonymised
   rows, which needs a legal/privacy decision.
10. **Board-banned accounts**: Recommend they cannot report (same `assert_can_take_part`); anyone
    locked out can email the owner.
11. **Dev vs production data**: both share the hosted project, so every row has `environment`, and the
    queue defaults to `production`.
12. **AI triage** (dedupe or summarise with Claude): out of scope. If added later, treat report text as
    untrusted DATA (the `DATA_NOT_INSTRUCTIONS` pattern) and budget it.
13. **Migration numbering race**: 0042 is the highest here, but other branches also claim numbers;
    rename YOUR unmerged files, never main's (see the numbering note in CLAUDE.md).
14. **Not checked in a browser**: like most signed-in pages here, the build session should drive the
    form and both looks in the preview before merging; worker and corporate need a look each, plus phone
    width and keyboard.
