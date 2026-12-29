# NotLinkedIn

A LinkedIn-style app with a different vision: transparency about companies and skill-based matching. Features that don't fit (e.g. a post feed) are left out on purpose: ask before adding LinkedIn-style features. Exception: the Happy Hour board.

> **Keep it to about 1300 words (two pages)**; no hook enforces this, so check `wc -w CLAUDE.md` when editing. Detail belongs in code comments, migration headers and tests; add at most one index line per feature. Long version: `git show 454ab85:CLAUDE.md`.

## Stack
- Next.js 16 (App Router, TypeScript): **read `node_modules/next/dist/docs/` before using APIs.** Middleware is `src/proxy.ts`; `params` / `searchParams` are Promises.
- Supabase (Postgres, Auth, RLS) via `@supabase/ssr`; schema in `supabase/migrations/`; clients in `src/lib/supabase/`.
- Server Components + Server Actions (`src/app/*-actions.ts`) for data; no client fetching unless needed.
- One auth user = one account, `person` or `company` (`accounts.account_type`). Signed-out visitors are redirected to `/login`.

## Design: two looks, chosen by who is signed in
- `sideFor(account_type)` (`src/lib/side.ts`) sets `data-side="worker|corporate"` on `<html>`; only an exact `company` gets corporate. Tokens and per-side classes live in `src/app/globals.css`. Design systems: https://claude.ai/artifact/ScbUFAr6ofX2Q8WiGeKJ17 (worker), https://claude.ai/artifact/VCkFcBfs376cb1HbcWMPxm (corporate).
- **Pages never name a side.** Use semantic tokens (`bg-page`, `text-fg-soft`, `border-line`...) and shared classes (`.btn*`, `.card`, `.tag`, `.chip`, `.alert`, `.search-field`, `.on-inverse`...). Worker tilts are `.tilt*`, never `-rotate-*`; never put a Tailwind `display` utility on a `.btn*`.
- Contrast floor 4.05:1 for all text (4.5:1 if small); never colour as the only signal; no yellow or orange; worker red always carries black text; no text under 14px. `font-display` (Rubik Dirt) only for the logo, a few hero lines and big numerals.
- **Accessibility (WCAG 2.2 AA):** every page exports a `metadata` title; destructive buttons use `ConfirmAction` (or `ConfirmDialog`, a modal, in client components); a `grid` label needs `grid-cols-1` (the body clips sideways overflow, it never scrolls).
- Signed-in pages are mostly only typechecked: look at them in a browser before merging (`dev-local-3004` in `.claude/launch.json`).

## Conventions
- **Teaching codebase: add thorough comments to all new or changed code** (what and why: why a Server Action, why RLS, why a column privilege). Don't bulk-comment old code unprompted.
- Keep pure logic in `src/lib` files with no `server-only` / `@/` imports so Node's test runner can import them.
- Errors and notices travel in URLs as short fixed codes looked up with `Object.hasOwn`; never show free text from a URL. Pages show them as toasts (`<ShowToast>`, `toast.ts`); field errors stay inline.
- Never `select('*')` on `people`.

## Privacy and security promises (do not weaken)
- **Private data = column privileges or no grants, plus `security definer` functions that check the caller inside Postgres.** Anyone with the public API key can call RPCs directly, so every rule lives in the database, not only in a Server Action.
- `people.is_job_seeking` is visible only to its owner (owner RPCs). `open_to_matches` is a separate opt-in; companies see opted-in people only via `get_match_candidates()`. Never reuse one for the other.
- **Anonymity** (reviews, board and chat aliases, bug reports, signups, watchlist): no RPC returns an author id; aliases are generated in the database. Before adding a column or RPC nearby, check it can't be joined with readable data to point at one person. Never add `work_experiences.company_id`.
- Server-written columns (`avatar_url`, resume rows, chat and screening rows) have no user write privilege; the server writes them with the admin client after validating. Resumes: private bucket, served only by `/resume`, never signed URLs.
- Admin = a row in `site_admins`; every `admin_*` function re-checks it in Postgres.
- **AI calls:** the model proposes, code decides (strict validators). Untrusted text goes inside DATA markers with `escapeData`, never in the system prompt. **Never force `tool_choice` for `claude-sonnet-5-5`** (HTTP 400): offer the tool, ask in words, let the parser decide; keep `max_tokens` generous (models think first). The chatbot's tool list is an allowlist that never touches other users' data (a test pins it).
- **Outside calls** (paid, scraped, email): take a budget first (`takeBudget`, numbers in `src/lib/api-limits.ts` / `login-limits.ts`) and fail closed.
- **Logging:** `logSecurityEvent()` with fixed event types; log actor and counts only, never text, emails or IPs (HMAC fingerprints only). When a promise, table or entry point is added, update `.claude/skills/pen-test/tester-brief.md` and `owasp-full-audit/categories.md`.
- Anything that writes member-visible text must go through the database language screen (`screen_text`).

## Testing
- `npm test` (Node runner, every `src/lib/*.test.ts`, one file per module, helpers in `test-helpers.ts`), `npm run test:coverage`. Keep importable `src/lib` files at 100% line coverage.
- **Test behaviour, not lines:** both sides of every boundary, the reason for a rejection, hand-computed expectations (never built with the code under test), policy numbers pinned as literals, stubbed `fetch` (never a real request), drift tests that read SQL/config to tie constants to migrations.
- **Mutation-check every new or changed test file:** break one line, confirm a test fails. Back the file up and restore from the copy, **NEVER `git checkout`**.
- **Memory-cap EVERY heavy command:** `typecheck`, `lint`, `build`, tests, coverage, integration. Prefix `systemd-run --user --scope -p MemoryMax=4G timeout 600 <command>` (`2G`, `timeout 60` for one test file). Stop dev servers (`pgrep -a next-server`): leaks once OOM-killed the machine.
- **Integration tests** (`tests/integration`) run only against a throw-away local Supabase in Docker: `npm run db:start`, `npm run test:integration [-- name]`, `db:stop`, `db:reset`. They act as real signed-in users; the admin client is for fixtures only, never to test a permission. A missing grant and an RLS refusal are both 42501 with different text: use `assertNoPrivilege` vs `assertRlsRejected`. Backdate rows, never sleep.
- **CI** (`.github/workflows/ci.yml`): lint, typecheck, test, build, integration, gate `CI passed`. Keep `npm run lint`, `typecheck`, `test`, `build` green before pushing.

## Migrations and environments
- Branches race for the next migration number: rename YOUR unmerged file, never main's (`ls supabase/migrations`). Apply locally with `npx supabase migration up` (if it refuses, pipe the file into psql and record the version).
- Dev and production share ONE hosted project, so integration tests never touch it. Apply a migration to hosted BEFORE or with merging code that calls it (a missing function once blanked every board page): use the Supabase MCP with SQL comments stripped, then verify RLS, grants and function access with SQL.
- Seeds (`supabase/seed*.sql`) are fictional; never show them on a public site. Server-only keys are in `.env.local.example`; a missing key means "unavailable", never a fake success.

## Feature index
- **Core:** profiles, skills, search (people search companies only), avatars (0004), resumes (0025), education (0026), watchlist (0031), resume import, saved brand kits (0048: max 3, owner-only, written only by `save_brand_kit`; 0064 companies only), brand name check (`name-check.ts`), My board (0059, `workboard.ts`: private, own profile only; RPCs wrap internal `workboard_*_as(owner)`; 0060 triggers add cards for your own actions, switchable; 0061 MCP at `/api/mcp` with personal tokens from `/workboard/connect`, `workboard-mcp.ts`, `workboard_mcp` service-role only; 0062 `revision` counter polled by the open board; 0063 own OAuth 2.1 server for board-only tokens, `workboard-oauth.ts`).
- **Match and jobs:** `/matches` (`match.ts`, JobYap), job listings with markdown descriptions (0006), top candidates for the owning company; same-day jobs (0058, `same-day.ts`: own opt-in and minimum rate, remote or on-site radius with Barter's grid and bands, open anonymous bids, expiry computed on read, pay display only; opt-in Mapbox travel estimates, never stored).
- **Company data:** CNBC stock/news, once per ticker per day (0008, 0010); reviews (0009, 0013); score (`company-score.ts`); scoreboard (0024); AI review summary (0040); perks (0041); Wikipedia card (0036); social links and job sharing (0067, `social-links.ts`, `job-share.ts`: host-allowlisted CHECKs, screened; `/jobs/<id>/share` and its `/image` are the ONLY signed-out pages, read only via `get_public_job`); job pay (0067, `job-pay.ts`, required on new postings).
- **AI:** screening chatbot (0016), "First Mate" chatbot (0017), knowledge base (0020, `knowledge/`, `npm run knowledge:sync`), brand kit, ad generator (copy only; browser-drawn PDF, never stored), social media calendar (`social-calendar.ts`: PDF read in the browser by pdf.js, only its text sent; buyer's journey to a 90-day plan; browser-built .xlsx via `xlsx-writer.ts`; nothing stored), cost estimator (`/resources`: **companies only**, every page and action, `resources-access.ts`); pitch deck designer (`/pitch-deck`, **people only**, page and both actions).
- **Happy Hour:** board (0027, 0038, Barter / Swap 0047), trending topics (0069, `trending-topics.ts`: top 10 by posts this week, no author fields; `seed-board.sql`), Barter / Trade (0051, `barter.ts`; own opt-in, distance bands only; match chat 0052, typing 0053), reports and admin panel (0028, 0044), language screen (0029, 0042, 0050), live chat (0039), inactive archive and search (0043), calendar (0032), signups (0033, 0037), collab projects (0055, `collab.ts`; any member scouts by skill and invites; invite opt-out; members-only calendar and reminders 0056, emails allowlisted).
- **Company signup fee:** $5 via Stripe **sandbox** (0068, `signup-fee.ts`, `stripe-server.ts`: `sk_test_` keys only; hosted Checkout, confirmed on return by re-reading the STORED session from Stripe; `company_signup_fees` server-written; unpaid companies get a proxy redirect to `/signup/pay` plus database guards; pre-0068 companies exempt; test fixtures' `createCompany` is pre-paid).
- **New members:** `/search` strip (0065, `new-members.ts`): companies, plus opted-in people for company viewers only (`get_new_members`, names and handles only since 0066). 0065 also hides `accounts.created_at`.
- **Live search:** search forms use `LiveSearch.tsx` (client router, no page reload; pages stay Server Components). Budgeted or cross-page searches are submit-only (`typing` off).
- **Other:** design tools `/resources/design-tools` (browser only except Figma import: styles via REST, pasted token never stored, `figma-import.ts`; `design-tokens*.ts`, `pdf-doc.ts`, Figma export), bug reports (0045), contact form (0046), email sign-in codes (0018, 0019), daily job email on Vercel Schedules (0030, 0035), security log (0015), budgets (0014). News comments (0022) are off the UI but their functions are still callable.
- **Not started (ask first):** pay data, stability, reported skills, social recommendations, work-environment info.

## Tooling
- `.claude/settings.json`: new sessions start in plan mode; a hook updates `main` and asks about a branch; there is no commit hook, so keep this file current yourself.
- Skills `/pen-test`, `/owasp-full-audit`, `/critique`; their reports are git-ignored, never commit them.
