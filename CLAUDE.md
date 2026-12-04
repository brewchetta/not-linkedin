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
1. Create a Supabase project (or `supabase start`), apply every file in `supabase/migrations/` in order (`0004_avatars_storage.sql` creates the `avatars` Storage bucket; `0005_job_postings.sql` creates the job description cache; `0006_job_listings_and_candidate_matches.sql` adds company job listings and the candidate opt-in; `0008_company_stock_data.sql` adds `companies.stock_ticker` and the CNBC stock cache; `0009_company_reviews.sql` adds anonymous company reviews; number 0007 belongs to `0007_company_news_cache.sql` on branch `feature/company-news-gdelt`, not yet on main).
2. Copy `.env.local.example` to `.env.local` and fill in the URL + anon key. Profile photo uploads (and Unsplash photo saving) also need the server-only `SUPABASE_SERVICE_ROLE_KEY`; without it the upload action shows an error instead of saving. The CNBC stock cache needs it too: without it every company profile view scrapes CNBC live, so the once-a-day limit doesn't hold.
3. `npm run dev`. For easy local testing, disable email confirmation in Supabase Auth settings.
4. Optional test data: `supabase/seed.sql` (run automatically by `supabase db reset`, or paste into the SQL editor; safe to re-run) also adds 10 fictional employees per company below (people accounts `5eed0000-0000-4000-9000-…`, each with a work experience and one review; see "Company reviews") and adds four public company profiles with stock tickers: `/p/nvidia` (NVDA), `/p/adobe` (ADBE), `/p/berkshire-hathaway` (BRK-B, exercises the dash→dot retry) and `/p/vodafone` (VOD-GB, a London listing). They are auth users with no password (can't log in) and fixed ids `5eed0000-…`, so view them while signed in as any other account. Already applied to the hosted project.

## Core (current phase)
Sign up / log in (person or company), search companies and people, profiles (work experience, skills, bio, "looking for", work preferences likes/dislikes, private job-seeking toggle, profile photo upload for people and companies).

## Match program (started — future feature #1)
- `/matches` (`src/app/matches/page.tsx`, nav link "Job matches") ranks current job postings by how much of what each job asks for (weighted by "required" vs "nice to have") the signed-in **person** already covers, and shows the job's skills as covered/missing chips. Companies see an explanation instead.
- `src/lib/jobyap.ts` (server-only) wraps the JobYap API (`https://jobyap.com/api/v1`, free, **no API key**). The list endpoint has no descriptions, so `getJobWithDescription` fetches `/jobs/{id}` and caches it in `job_postings` (migration `0005_job_postings.sql`, 7-day freshness). That table has RLS on and **no user grants**: only the service-role client reads/writes it. Without the table or the service key the page still works, just uncached.
- `src/lib/match.ts` is a pure function (`matchSkills`) with **job-side weighting**: it scans the description for every known skill name (the vocabulary is the built-in `src/lib/common-skills.ts` list **plus** the `skills` table plus the person's own skills; the built-in list matters because with a near-empty `skills` table every recognised skill would be one the tester already has, giving 100% everywhere), then weights each by context: markdown section headings ("Requirements" = 3, "Nice to have" = 0.5, else 1), nearby cue words ("required", "a plus"), job-title mention (= required) and repeat mentions (+0.25 each, capped). Score = weighted share of the **job's** skills the person has, with `UNSEEN_REQUIREMENTS_WEIGHT` (1) added to the total for requirements we can't recognise (so the score never hits 100 and a single recognised skill isn't over-trusted); `null` when the description contains no known skills. Matching is whole-word and regex-escaped (`C++`/`C#` work; `C` doesn't match inside `C++`); names of 3 characters or fewer are case-sensitive so `Go` ≠ "go". All tunable numbers/keywords are named constants at the top of the file. No synonyms/AI yet.
- Tests: `npm test` runs every `src/lib/*.test.ts` with Node's built-in runner (hence `allowImportingTsExtensions` in `tsconfig.json`).
- Uses only the user's own skills; never reads `people.is_job_seeking`. JobYap terms of service (attribution rules) have not been read yet; the page shows a "Job data from JobYap" credit.

### Company job listings and top candidate matches
- Companies post jobs **on NotLinkedIn itself** (table `job_listings`, migration 0006): add/remove on `/profile/edit` (`addJobListing` / `deleteJobListing` in `actions.ts`; no edit yet, delete and re-add). Anyone signed in can read listings; RLS lets only the owning company insert/delete its own, and the FK to `companies` means person accounts can't post. Listed under "Open positions" on the public company profile and each has a page at `/jobs/[id]`.
- On `/jobs/[id]` the **owning company only** sees the top 5 (`TOP_MATCH_COUNT` in `match.ts`) matching candidates. `analyzeJob` reads the description once, `rankCandidates` scores each candidate with `scoreJob` (same weighting as above), drops people who cover none of the job's skills, and ties keep input order. Candidates come from the `get_match_candidates()` security-definer RPC, which returns only **opted-in** people's public fields (name, handle, photo, headline, skill names), and returns nothing unless the caller is a company account. It is capped at 500 people.
- People opt in with the "Let companies find me in their candidate matches" checkbox on `/profile/edit` (`open_to_matches`, off by default; see the privacy rule).
- Not built yet: editing a listing, showing a company's JobYap postings, shortlisting candidates (future feature #9).

## Company stock + news from CNBC (started)
- Companies can set an optional `companies.stock_ticker` on `/profile/edit` (migration 0008; CHECK `^[A-Z0-9][A-Z0-9.\-]{0,11}$`, mirrored by `normalizeTicker` in `src/lib/cnbc.ts`). Not unique; no new grant (companies already update their own row).
- `src/lib/cnbc.ts` scrapes `https://www.cnbc.com/quotes/<TICKER>` with plain `fetch` (no Python/headless browser): the page embeds all its data as JSON in `window.__s_data`, which `extractEmbeddedJson` cuts out (string-aware brace matching) and `parseCnbcQuotePage` maps to our own `StockSnapshot` (quote fields as CNBC's display strings + up to `MAX_NEWS_ITEMS` headlines, CNBC's own first then partner sites; https links only; `dedupeNews` drops repeated links, and for repeated titles at different links (reprints/edits) keeps only the most recent). Unknown ticker = HTTP 404; on a 404, share-class tickers written with a dash (`BRK-B`, one letter after the dash) are retried once with CNBC's dot spelling (`BRK.B`) via `cnbcAlternateSpelling`, while two-letter suffixes are CNBC market codes (`VOD-GB`) and are left alone. The embedded object is JavaScript, not strict JSON (e.g. `"latestVideo":undefined` for stocks with no video), so the extractor turns bare `undefined` into `null`. No `server-only`/`@/` imports so Node can run it in tests and `npm run scrape:cnbc -- XEL` (live check, `scripts/scrape-cnbc.ts`).
- `src/lib/stock-snapshot.ts` (`getCompanyStockSnapshot`, server-only) enforces **at most one scrape per ticker per 24 h**: the `claim_stock_scrape(ticker)` function (service_role only) atomically claims the scrape, so racing page views can't both scrape, and failed attempts count too (old data is kept, `error` is set). Cache table `company_stock_snapshots` is keyed by ticker, RLS on, no user grants (service-role only, like `job_postings`). Without the service key or migration it scrapes live, uncached.
- Unofficial source: CNBC can change the JSON shape at any time, and its terms likely restrict automated collection (robots.txt doesn't disallow `/quotes/` for general agents). Keep the honest User-Agent and the 24 h limit; a licensed API is the production swap (only `cnbc.ts` would change).
- Shown on the public company profile (`src/app/p/[handle]/page.tsx`) by `src/app/_components/CompanyStock.tsx`: no ticker → an empty card saying the company isn't publicly traded (no scrape); with a ticker → an async Server Component inside `<Suspense>` calls `getCompanyStockSnapshot` (scraping only if the cache is >24 h old) and streams in price/change, key stats, up to 10 headlines (new tab, Pro badge) and a "from CNBC, refreshed at most once a day" credit; failures show the last good data with a note, or a friendly message (e.g. unknown ticker). Times are shown in US Eastern.
- Not built yet: reconciling with the GDELT "In the news" card on branch `feature/company-news-gdelt`, which also adds news to company profiles.

## Company reviews
- Migration `0009_company_reviews.sql` adds `company_reviews`: one review per person per company (`unique (reviewer_id, company_id)`) with `overall_rating` + five category ratings (culture, compensation, work_life_balance, management, career_growth; all 1-5), a `headline`, and nullable free-text `pros` / `cons` (nullable because endorsing other reviews' pros/cons is planned, see below).
- **Reviews are anonymous (privacy rule).** `reviewer_id` must never be readable by users. Like `is_job_seeking`, this is enforced with **column privileges**, not RLS: users get only an INSERT grant on the form's columns and no select/update/delete. Never grant select on the table or select `reviewer_id` anywhere users can see it. Reads, edits and deletes go through `security definer` RPCs (a plain UPDATE/DELETE would need SELECT on `reviewer_id`): `get_company_reviews(company)` (returns the job title + `is_current_employee` from the linked work experience, never the author), `get_company_review_summary(company)` (count + average ratings), `get_my_company_review(company)`, `update_my_company_review(company, ratings…, headline, pros, cons)` (sets `updated_at`, can't change company/author/experience) and `delete_my_company_review(company)`.
- "Has worked there" is enforced in the database: the insert policy requires `reviewer_id = auth.uid()` and a `work_experience_id` that is the caller's own experience at that company. `reviewer_id` references `people` so companies can't review. Caveat: work experiences are self-reported, so this is only as trustworthy as the person's own profile.
- Each of the five category ratings has an **optional comment** column (`culture_comment`, `compensation_comment`, `work_life_balance_comment`, `management_comment`, `career_growth_comment`; 1-2000 chars, null = none) so a reviewer can explain a score. There is none for `overall_rating` (headline/pros/cons cover it). They are returned by `get_company_reviews` / `get_my_company_review` and are part of the insert grant and the `update_my_company_review` parameters. The seed leaves them null.
- **Form requirement: explain every rating category next to its input** so reviewers all mean the same thing by it (and readers can interpret the averages). Keep these definitions in one shared constant when the form is built, and reuse them wherever category ratings are displayed:
  - Overall: your overall experience working at the company.
  - Culture: values, how colleagues treat each other, collaboration, inclusion, trust, and how openly the company communicates.
  - Compensation: salary, bonuses, equity, benefits (health, retirement, paid leave), and how fair pay and raises are.
  - Work-life balance: working hours, overtime and on-call, breaks, time off, schedule and remote flexibility, being able to switch off.
  - Management: your direct manager and senior leadership: support, feedback, fairness, communication, clear direction.
  - Career growth: promotions, learning and training, mentoring, chances to build new skills or move to other teams.
- **UI (built).** Review form at `/p/[handle]/review` (`src/app/p/[handle]/review/page.tsx`): people only; the same page pre-fills and edits an existing review (one per company) and has a "Delete my review" button. Server Actions `submitCompanyReview` / `deleteCompanyReview` (`actions.ts`) validate with `parseReviewForm` and go through the insert / `update_my_company_review` / `delete_my_company_review` / `get_my_company_review` paths above, never selecting `company_reviews`. `src/lib/reviews.ts` holds the shared category definitions (`RATING_CATEGORIES`, shown next to each input by `RatingInput.tsx` and as tooltips on the averages), limits, validation and `describeReviewer`; `npm test` covers it. `CompanyReviews.tsx` (on the public company profile, `#reviews`) shows average ratings, the 5 most recent reviews (`RECENT_REVIEW_COUNT`, from `get_company_reviews`) and a Write/Edit button for people.
- **Linking experiences to companies:** `addExperience` only stores a company *name* (`work_experiences.company_id` stays null), but the insert policy needs `company_id`. So the review form offers the person's jobs whose `company_id` is this company, or whose name matches it (`sameCompanyName`: ignores case/punctuation), and `submitCompanyReview` links the chosen one (sets `company_id`) before inserting. Self-reported, as noted above.
- Not built yet: a page listing all of a company's reviews (the profile shows only the latest 5), and **endorsements**: once a company has 10+ reviews, a reviewer can endorse pros/cons from existing reviews ("same experience") instead of writing their own (likely a separate `review_endorsements` table with the same hidden-identity approach). Highly endorsed pros/cons are meant to be surfaced on the company profile; placement and threshold are undecided.
- The seed reviews are fictional and deliberately skewed per company with a few outliers: NVIDIA and Berkshire Hathaway positive, Adobe neutral, Vodafone negative.

## Future features (do NOT start until core is complete)
1. ~~**Match program**~~ — started, see above. Match user skills to words in company job-posting descriptions.
2. **Pay** — average pay for employees at a company, and industry average for a position.
3. **Pros/cons** — Glassdoor-esque reasons to work at a company. (Started via anonymous company reviews, see above.)
4. **PR status** — current news stories related to jobs at the company. (Started via CNBC headlines, see above.)
5. **Stability** — how long people stay (from `work_experiences` tenure) plus company finances.
6. **Reported skills** — skills required for a job as reported by people in that job.
7. **Social recommendations** — recommendations through social media channels.
8. **Work environment** — culture/environment info per company.
9. **Candidate shortlist** — companies shortlist people and view a one-page candidate summary.

Removed vs. LinkedIn: features that don't fit the vision are intentionally omitted (e.g. feed/posts) — ask before adding LinkedIn-style features.

## External APIs (planned; verify endpoints, auth and limits before use)
- JobYap — https://publicapis.dev/resource/jobyap/08outzjv (job postings; for matching). **In use** via `src/lib/jobyap.ts`; no key needed.
- Salary Explorer — https://publicapis.dev/resource/salary-explorer/t3txbbbo (pay data)
- Akta Pro — https://publicapis.dev/resource/akta-pro/f79ymw13
- CNBC quote pages — `https://www.cnbc.com/quotes/<TICKER>` (stock data + headlines). **In use** via `src/lib/cnbc.ts`; not an API, it's scraped (no key), so see the caveats in the CNBC section above.
Keep API keys server-side only; call from Server Actions/Route Handlers.
