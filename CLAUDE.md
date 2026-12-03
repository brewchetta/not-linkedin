# NotLinkedIn

A LinkedIn-style app with a different vision: transparency about companies and skill-based matching.

## Stack
- Next.js (App Router, TypeScript) — **v16: read `node_modules/next/dist/docs/` before using APIs.** Middleware is now `src/proxy.ts`; `params`/`searchParams` are Promises.
- Supabase (Postgres, Auth, RLS) via `@supabase/ssr`. Schema lives in `supabase/migrations/`.
- Styling: Tailwind CSS v4 (via `@tailwindcss/turbopack`, set up in `next.config.ts`). Design tokens (colors, font) live in `@theme` in `src/app/globals.css`; the look is big, bold, modern (dark ink background, lime/cyan accents, Inter font). The login page and nav are fully styled; other pages only get the base element styles in `globals.css` until they're restyled.

## Conventions
- Server Components + Server Actions (`src/app/actions.ts`) for data; no client fetching unless needed.
- Supabase clients: `src/lib/supabase/server.ts` (server), `client.ts` (browser), `proxy.ts` (session refresh).
- One auth user = one account, `person` or `company` (`accounts.account_type`).

## Code comments (teaching codebase)
This project is used to teach students. **From now on, add thorough comments to all new or changed code**: explain what each file, function and non-obvious line does and *why* (e.g. why a Server Action, why RLS, why column privileges), in plain language aimed at learners. Existing code written before this rule is not yet commented; it will be commented in a dedicated pass later — don't bulk-comment it unprompted.

## Keeping this file current (commit hook)
`.claude/settings.json` registers a `PreToolUse` hook (`.claude/hooks/claude-md-check.mjs`) that pauses any `git commit` Claude runs until this file has been reviewed. It blocks once with instructions; Claude then updates `CLAUDE.md`, stages it, and retries (or retries unchanged if nothing is stale). It only gates commits made through Claude, not ones you run yourself, and it fails open if the script errors.

## Privacy rule (important)
`people.is_job_seeking` must only ever be visible to its owner — not to the company, coworkers, or other users. It is protected by **column-level privileges**, not RLS. Therefore:
- Never `select('*')` on `people`; list columns explicitly (selecting `is_job_seeking` directly errors by design).
- The owner reads/writes it only via RPCs `get_my_job_seeking` / `set_my_job_seeking`.
- Any future recruiter-facing exposure must be explicit and opt-in. The first such exposure is `people.open_to_matches` (migration 0006): a **separate**, off-by-default "let companies find me" flag. It has no column grants (a grant would let any user list who is opted in), so like `is_job_seeking` it is only read/written via owner-only RPCs `get_my_open_to_matches` / `set_my_open_to_matches`. Companies only ever get opted-in people through the `get_match_candidates()` RPC (see below). Never reuse `is_job_seeking` for this.

## Profile photos (Supabase Storage)
- People and companies both upload a photo via `uploadAvatar` / `removeAvatar` (`src/app/actions.ts`). Files go in the public `avatars` bucket as `<user id>/<timestamp>.<ext>` (migration `0004_avatars_storage.sql`); Storage RLS policies only let a user write inside their own folder.
- `accounts.avatar_url` is **server-written only**: users have no update privilege on it (same idea as the `bg_*` columns), so the action writes it with the admin client after a successful upload. Never re-grant it. In fact, migration 0004 limits users to updating only `accounts.display_name` (table-level UPDATE revoked), so `handle` and `account_type` are also not user-editable.
- Render with `src/app/_components/Avatar.tsx` (falls back to an initial). Limit is 2 MB of JPG/PNG/WebP (rules in `src/lib/avatar.ts`, shared by the server check and the `AvatarFileInput` client check); `next.config.ts` raises the Server Action body cap to 3 MB to allow it.

## Setup
1. Create a Supabase project (or `supabase start`), apply every file in `supabase/migrations/` in order (`0004_avatars_storage.sql` creates the `avatars` Storage bucket; `0005_job_postings.sql` creates the job description cache; `0006_job_listings_and_candidate_matches.sql` adds company job listings and the candidate opt-in; `0007_company_news_cache.sql` creates the GDELT news cache).
2. Copy `.env.local.example` to `.env.local` and fill in the URL + anon key. Profile photo uploads (and Unsplash photo saving) also need the server-only `SUPABASE_SERVICE_ROLE_KEY`; without it the upload action shows an error instead of saving.
3. `npm run dev`. For easy local testing, disable email confirmation in Supabase Auth settings.

## Core (current phase)
Sign up / log in (person or company), search companies and people, profiles (work experience, skills, bio, "looking for", work preferences likes/dislikes, private job-seeking toggle, profile photo upload for people and companies).

## Match program (started — future feature #1)
- `/matches` (`src/app/matches/page.tsx`, nav link "Job matches") ranks current job postings by how much of what each job asks for (weighted by "required" vs "nice to have") the signed-in **person** already covers, and shows the job's skills as covered/missing chips. Companies see an explanation instead.
- `src/lib/jobyap.ts` (server-only) wraps the JobYap API (`https://jobyap.com/api/v1`, free, **no API key**). The list endpoint has no descriptions, so `getJobWithDescription` fetches `/jobs/{id}` and caches it in `job_postings` (migration `0005_job_postings.sql`, 7-day freshness). That table has RLS on and **no user grants**: only the service-role client reads/writes it. Without the table or the service key the page still works, just uncached.
- `src/lib/match.ts` is a pure function (`matchSkills`) with **job-side weighting**: it scans the description for every known skill name (the vocabulary is the built-in `src/lib/common-skills.ts` list **plus** the `skills` table plus the person's own skills; the built-in list matters because with a near-empty `skills` table every recognised skill would be one the tester already has, giving 100% everywhere), then weights each by context: markdown section headings ("Requirements" = 3, "Nice to have" = 0.5, else 1), nearby cue words ("required", "a plus"), job-title mention (= required) and repeat mentions (+0.25 each, capped). Score = weighted share of the **job's** skills the person has, with `UNSEEN_REQUIREMENTS_WEIGHT` (1) added to the total for requirements we can't recognise (so the score never hits 100 and a single recognised skill isn't over-trusted); `null` when the description contains no known skills. Matching is whole-word and regex-escaped (`C++`/`C#` work; `C` doesn't match inside `C++`); names of 3 characters or fewer are case-sensitive so `Go` ≠ "go". All tunable numbers/keywords are named constants at the top of the file. No synonyms/AI yet.
- Tests: `npm test` runs `src/lib/match.test.ts` with Node's built-in runner (hence `allowImportingTsExtensions` in `tsconfig.json`).
- Uses only the user's own skills; never reads `people.is_job_seeking`. JobYap terms of service (attribution rules) have not been read yet; the page shows a "Job data from JobYap" credit.

### Company job listings and top candidate matches
- Companies post jobs **on NotLinkedIn itself** (table `job_listings`, migration 0006): add/remove on `/profile/edit` (`addJobListing` / `deleteJobListing` in `actions.ts`; no edit yet, delete and re-add). Anyone signed in can read listings; RLS lets only the owning company insert/delete its own, and the FK to `companies` means person accounts can't post. Listed under "Open positions" on the public company profile and each has a page at `/jobs/[id]`.
- On `/jobs/[id]` the **owning company only** sees the top 5 (`TOP_MATCH_COUNT` in `match.ts`) matching candidates. `analyzeJob` reads the description once, `rankCandidates` scores each candidate with `scoreJob` (same weighting as above), drops people who cover none of the job's skills, and ties keep input order. Candidates come from the `get_match_candidates()` security-definer RPC, which returns only **opted-in** people's public fields (name, handle, photo, headline, skill names), and returns nothing unless the caller is a company account. It is capped at 500 people.
- People opt in with the "Let companies find me in their candidate matches" checkbox on `/profile/edit` (`open_to_matches`, off by default; see the privacy rule).
- Not built yet: editing a listing, showing a company's JobYap postings, shortlisting candidates (future feature #9).

## Company news and tone (started — seeds future features #4 PR status and #5 Stability)
- Company profiles (`/p/[handle]`, company branch) show an "In the news" card (`src/app/_components/CompanyNews.tsx`, wrapped in `<Suspense>` so a slow lookup never blocks the page). It shows the tone of news coverage over ~6 months, a recent-vs-earlier trend, and recent headlines.
- Data comes from the free GDELT DOC 2.0 API (`https://api.gdeltproject.org/api/v2/doc/doc`, **no API key**). `src/lib/gdelt.ts` (server-only) searches by the exact company **name** (`"Name" sourcelang:english`; companies have no ticker/domain column): `mode=TimelineTone&timespan=6m` for daily tone, then `mode=ArtList` (GDELT only lists the last ~3 months of articles) for headlines, only when there is enough coverage.
- GDELT allows **one request per 5 seconds** (HTTP 429 otherwise). So `gdelt.ts` queues requests with a 5.5 s gap, pauses 10 minutes after a 429 (the card just disappears), and caches each company's result for 24 h in `company_news_cache` (migration 0007; RLS on, **no user grants**, service-role only, keyed by lower-cased name). Failed requests are never cached; "no coverage" results are.
- `src/lib/news-tone.ts` is pure (no network): `parseTimeline` / `parseArticles` validate GDELT's JSON (only http(s) links, deduped titles), `summarizeTone` computes average, label (±1), trend (recent 60 days vs earlier, ±0.5) and `hasEnoughCoverage` (≥15 covered days, else the UI says "not enough coverage" instead of a misleading number). All thresholds are named constants at the top. Tests: `src/lib/news-tone.test.ts` (part of `npm test`).
- Caveats: tone measures the *wording* of articles, not company health, and the UI says so. Name search is ambiguous for generic names ("Apex"). GDELT's terms of use were not found; the card credits GDELT. The ArtList JSON shape (`articles[].url/title/domain/seendate`) follows GDELT's documentation but was **not** confirmed against a live response (rate limited while building); the TimelineTone shape was.
- Not built yet: using the tone/volume in a "stability" score, per-article sentiment, disambiguating names (e.g. add the industry), our own headline archive for a full 6 months of articles.

## Future features (do NOT start until core is complete)
1. ~~**Match program**~~ — started, see above. Match user skills to words in company job-posting descriptions.
2. **Pay** — average pay for employees at a company, and industry average for a position.
3. **Pros/cons** — Glassdoor-esque reasons to work at a company.
4. **PR status** — current news stories related to jobs at the company. *Partly started:* the "In the news" card shows recent headlines and coverage tone (see "Company news and tone"); not yet specific to jobs.
5. **Stability** — how long people stay (from `work_experiences` tenure) plus company finances. *Partly started:* news tone/trend is available as one input; tenure and finances are not built.
6. **Reported skills** — skills required for a job as reported by people in that job.
7. **Social recommendations** — recommendations through social media channels.
8. **Work environment** — culture/environment info per company.
9. **Candidate shortlist** — companies shortlist people and view a one-page candidate summary.

Removed vs. LinkedIn: features that don't fit the vision are intentionally omitted (e.g. feed/posts) — ask before adding LinkedIn-style features.

## External APIs (planned; verify endpoints, auth and limits before use)
- JobYap — https://publicapis.dev/resource/jobyap/08outzjv (job postings; for matching). **In use** via `src/lib/jobyap.ts`; no key needed.
- Salary Explorer — https://publicapis.dev/resource/salary-explorer/t3txbbbo (pay data)
- ~~Akta Pro~~ — dropped: it needs a paid subscription. Replaced by GDELT (next line).
- GDELT DOC 2.0 — https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/ (news coverage + tone). **In use** via `src/lib/gdelt.ts`; no key needed.
Keep API keys server-side only; call from Server Actions/Route Handlers.
