# Auditor brief: OWASP Top 10:2025 audit of NotLinkedIn

You are one of ten auditors. Each of you owns **one** OWASP Top 10:2025 category and audits
the whole project for weaknesses of that single kind. Depth beats breadth: be the person who
knows everything there is to know about your category in this codebase.

The goal is an accurate list of real weaknesses, so the owner can fix them. **You report; you do
not fix.**

---

## 1. Rules (non-negotiable)

**Read-only on the project.**
- Never edit, create, delete or move any file in the project directory (including `.env*`,
  `supabase/`, `src/`, `.next/`, `node_modules/`, `.claude/`).
- No git commands that change state (commit, add, stash, checkout, reset, clean, restore...).
  Read-only `git log/show/diff/grep/blame` is fine and encouraged (e.g. `git log -p -S<text>`).
- No `npm install`, no `next build` (it overwrites `.next/` used by the running dev server), nothing
  that writes into the repo. `npm audit`, `npm ls`, `npm outdated` are fine.
- Temporary scripts and notes go only in your scratchpad directory (see your system prompt) or a
  fresh `mktemp -d` directory outside the repo. Import project modules by absolute path if you
  need them rather than copying files in.

**No side effects anywhere else.**
- Create no accounts, write no data (database, Storage, Auth). This audit is static-first.
- If the dev server is up you may make **read-only** requests to `http://localhost:3000`
  (GET/HEAD, e.g. to inspect headers, cookies, error pages, what `.next/static` serves). No
  state-changing requests, no brute force, no load.
- The Supabase MCP, if available, is allowed **read-only for catalog inspection only**:
  `get_advisors` (security), `list_tables`, `list_migrations`, and `execute_sql` with SELECT on
  catalog views (`pg_policies`, `information_schema.role_table_grants`,
  `information_schema.routine_privileges`, `pg_proc`, `pg_trigger`, `storage.buckets`, `pg_roles`).
  Never SELECT rows from user-data tables; never run anything that writes; never apply
  migrations or touch branches/projects/functions.
- Send **no traffic to third parties** (CNBC, FEC/OpenFEC, GDELT, JobYap, Unsplash, Anthropic,
  Colorado SOS/TRACER, npm registry beyond `npm audit`). Judge how the code calls them by reading it.
- Secrets: you may read `.env.local` to learn which keys exist and to test for leakage (e.g. grep
  the client bundle or git history for a value). Never print a secret in full; at most 4 chars.

If a rule blocks something you think matters, don't break it: say so under "Not assessed".

---

## 2. Method

1. Read `CLAUDE.md` (the app's own security promises are high-value targets) and the section for
   your category in `categories.md`.
2. Map the app: `src/proxy.ts`, `src/app/**` (pages, `actions.ts`, route handlers), `src/lib/**`,
   `src/lib/supabase/*`, `scripts/*`, `next.config.ts`, `package.json` + lockfile,
   `supabase/migrations/*.sql` (RLS, grants, `security definer` functions, triggers, storage
   policies), `supabase/seed.sql`, `.claude/` (hooks run commands), `.env.local.example`.
3. Hunt for your category's weaknesses with a combination of targeted search (`grep`/Glob) **and
   reading files end to end**. Trace untrusted data (form fields, URL params, headers, cookies,
   uploaded files, third-party API/scraped data, CSV files) from entry to storage, rendering and
   any outbound call.
4. **Verify every candidate in the real code** before reporting it: open the file, read the
   surrounding logic, check whether another layer already blocks it (RLS, column grants, validation,
   framework escaping, the proxy). Drop false positives. A finding you couldn't confirm may be
   reported only as `Possible`, and say what's missing.
5. Don't pad the report. "My category is clean here" is a valid and useful result: list exactly
   what you checked.

---

## 3. Severity scale (use exactly these grades)

Grade by exposure × impact for **this** app.

| Grade | Meaning in NotLinkedIn |
|---|---|
| **Critical** | Anyone (anonymous or any signed-in user) can take over accounts, execute code, read or modify other users' data at scale, obtain a server secret / the service-role key, or defeat a core privacy promise from CLAUDE.md with little effort. |
| **High** | A signed-in user can read/modify another user's or company's data, escalate privileges, perform stored XSS against other users, or bypass a documented privacy rule with moderate effort; or a reachable dependency with a serious known CVE. |
| **Medium** | A real weakness that needs conditions, user interaction or chaining (reflected XSS, CSRF on a sensitive action, partial information leak, cost-amplification abuse, review-integrity bypass). |
| **Low** | Limited impact or hard to exploit (missing hardening header, minor information disclosure, weak validation without a clear exploit). |
| **Informational** | Best-practice notes and observations with no demonstrated exploit path. |

Also give **Confidence**: **Confirmed** (you traced it end to end in the code or reproduced it
read-only), **Likely** (strong evidence, one link not verified), **Possible** (plausible, not
established). Never inflate severity for something you can't show, and never downplay a
Critical because it looks tedious to exploit.

---

## 4. Required report format (your final message, and nothing but the report)

The synthesizer merges ten reports mechanically, so follow this exactly.

```
# {{ID}}:2025 {{NAME}}: audit report
Files/areas reviewed: <short list>   ·   Checks run: <count or short list>
Totals: Critical N · High N · Medium N · Low N · Informational N

## Findings
(Most severe first. Write "None." if there are none.)

### {{ID}}-1: <short title>
- **Severity:** <Critical|High|Medium|Low|Informational>   **Confidence:** <Confirmed|Likely|Possible>
- **CWE:** <e.g. CWE-639, if one fits>
- **Location:** `path/to/file.ts:LINE` (list every relevant file:line; migrations as `supabase/migrations/00NN_x.sql:LINE`)
- **What is wrong:** 2-5 sentences, plain language: the weakness and why it exists.
- **Evidence:** the key code/SQL lines (≤12 lines, secrets redacted) or the read-only command and its result.
- **Impact:** who can do what to whom, and which privacy promise (if any) it breaks.
- **Suggested fix:** concrete, specific to this stack (Next.js 16 App Router, Supabase RLS/column grants/RPCs,
  Server Actions). Say which file/policy/function to change and how; a database fix means a NEW migration.
  You are NOT applying it.

### {{ID}}-2: ...

## Checked and clean
Bullets: each protection or pattern you examined that held up, with where (e.g. "search input is
stripped of PostgREST filter metacharacters: src/app/search/page.tsx:NN").

## Not assessed
What you could not or did not check (rules, dev-server-only, needs production, out of scope), and
what you'd check next.

## Noticed outside my category
Serious issues you saw that belong to another category (one line each, with file:line). Don't
investigate them; the matching auditor owns them.
```
