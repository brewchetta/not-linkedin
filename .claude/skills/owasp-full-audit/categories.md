# Per-category checklists: OWASP Top 10:2025 for NotLinkedIn

Each auditor reads **only its own section** (the others are for context). These are starting
points, not limits: follow the evidence. Category names and ordering follow
https://top10.owasp.org/2025/. File names are the ones known when this was written; confirm
they still exist and look for new files and migrations.

App facts every section builds on: Next.js 16 App Router (Server Components + Server Actions in
`src/app/actions.ts`; `src/proxy.ts` replaces middleware), Supabase (Auth, Postgres with RLS and
**column-level privileges**, `security definer` RPCs, Storage `avatars` bucket), service-role
client used server-side only, third-party data from JobYap / CNBC (scraped) / OpenFEC /
Colorado TRACER files / Anthropic (headline sentiment and the candidate screening assistant) / Unsplash. Privacy promises are listed in
CLAUDE.md; breaking one is serious.

---

## A01: Broken Access Control

Official scope: users acting outside their permissions: viewing/changing others' data, reaching
unauthorized functions; deny-by-default enforced server-side. Includes IDOR/forced browsing
(CWE-639, 284, 285), information exposure (CWE-200), **SSRF** (CWE-918) and **CSRF** (CWE-352).

Check in this app:
- Every table in every migration: RLS enabled? Every policy (`using` / `with check`, `to
  authenticated` vs anon, `for all`)? Table and **column grants** (`grant`/`revoke`, incl. leftover
  grants to `anon`/`authenticated` from early migrations that later ones assumed removed).
- Every `security definer` function: who can execute it (`grant execute`; the default PUBLIC
  execute!), `set search_path`, whether it re-checks `auth.uid()`/account type, what it returns.
  Service-role-only functions (`claim_*`) must not be executable by users.
- Front-page scoreboard (migration 0024, `src/lib/scoreboard-data.ts`, `src/app/_components/Scoreboard.tsx`): signed-out
  visitors can see aggregate scores. `get_scoreboard_inputs()` must be service-role only (revoked from public, anon,
  authenticated), return aggregates only for companies with 3+ reviews and nothing that points at a reviewer; the loader
  must never call `getCompanyStockSnapshot` (it scrapes) and must fail closed (no board) rather than fall back to a
  user client.
- Bug reports (migration 0045, `src/app/bug-actions.ts`, `src/app/admin-bug-actions.ts`, `src/lib/bug-report.ts`): table closed to every
  role, all access through security-definer functions with a pinned search_path; the reporter's functions return only the caller's
  own rows and only reporter-safe columns; `admin_*` functions call `is_site_admin()` / `assert_site_admin()` inside Postgres; the
  rate limits and length limits live in the database; no email, IP or raw user agent is stored (only a normalised route, a short
  commit id, the environment and a coarse browser class); report text is user-written and must stay escaped everywhere.
- Company perks (migration 0041, `src/app/perk-actions.ts`, `src/lib/perks.ts`): RLS only (no admin client): read for every
  signed-in user, insert/delete only by the owning company, no UPDATE grant, no anon privilege, column-limited insert, fixed
  category CHECK, 30-per-company trigger; the action re-checks the session, validates, rate-limits and logs only the actor.
- Company social links and the shared job preview (migration 0067, `src/lib/social-links.ts`, `src/lib/job-share.ts`,
  `src/app/jobs/[id]/share/page.tsx`): the links are written through the default `companies` grant + "update own company" RLS,
  so the per-site host allowlist is a CHECK in the database; `get_public_job` is a security-definer RPC granted to anon that
  returns only advert fields (incl. pay and skill names found in the advert); the proxy opens only `/jobs/<uuid>/share` and
  `/jobs/<uuid>/share/image` (`isJobSharePath`), a signed-in visitor is redirected on. Job pay is CHECKed in the database
  (shape on every row, required on new rows via a `not valid` CHECK).
- Company signup fee (migration 0068, Stripe sandbox): `company_signup_fees` has no member grants and is written only by the
  server (admin client) after `validatePaidSession` (`src/lib/signup-fee.ts`) accepts a session read back from Stripe; an
  unpaid company is refused by restrictive RLS on `job_listings` insert and `companies` update and by `assert_can_take_part`
  (NL001). The proxy redirect to `/signup/pay` is only a convenience (it trusts the editable `user_metadata` to SKIP the
  check, never to allow). `src/lib/stripe-server.ts` refuses any key but `sk_test_` and takes `SHARED_BUDGETS.stripeRequests`;
  each "Pay" press takes `perAccountBudget.signupCheckout`. Check no card data, email or session id is logged.
- AI review summary (migration 0040, `src/lib/review-synthesis*.ts`, `src/app/_components/ReviewSynthesis.tsx`): review text
  reaches Anthropic through a service-role-only, identity-free function (no reviewer id/job/date/employment flag, nothing
  below 10 reviews, random order); the model's output is untrusted (strict `parseSynthesis`, 3-review support floor,
  no links/markup, `containsDistinctiveQuote` anonymity check); the cache table and claim function are service-role only;
  Claude calls are budgeted (`review-synthesis-calls`) and fail closed; failures log only a reason word (A09).
- News comments (migration 0022, `src/app/news-comment-actions.ts`, `src/app/_components/NewsComments.tsx`): the six
  `news_*` tables have RLS on and no user grants; the `security definer` RPCs re-check `auth.uid()`, account type
  (companies may not use an alias), bans (NL001) and visibility (hidden comments / archived stories);
  `get_news_comments` must never return `author_id` or the author of an anonymous comment; `sync_news_stories`
  and `news_comment_report_queue` are service-role only; the actions take the signed-in user from the session
  and re-look-up the company and story.
- Happy Hour board (migration 0027, `src/app/board-actions.ts`, `src/app/happy-hour/`, `src/lib/board.ts`): the five
  tables (`site_admins`, `board_categories`, `board_threads`, `board_posts`, `board_aliases`) have RLS on and no user
  grants; the `security definer` RPCs re-check `auth.uid()`, bans (NL001), the alias rule for companies and the
  staff-only category rule (`site_admins`, 42501); no RPC may return `author_id` or the author of an anonymous post;
  internal helpers (`is_site_admin`, `board_thread_visible`, `board_check_writer`, `get_or_create_board_alias`,
  `add_board_post`) must not be executable by users; "archive" must keep the row and hide it from everyone else; a
  news-story thread has no author. The actions take the user from the session and shape-check every id and slug.
- Happy Hour Trending topics (migration 0069, `src/lib/trending-topics.ts`, `src/app/_components/TrendingTopics.tsx`):
  `get_trending_threads()` is `security definer`, revoked from public and anon, takes no arguments (limit 10 and the
  7-day window are fixed in SQL), counts only posts with `hidden_at is null`, shows only `board_thread_visible`
  threads, and returns no author, alias or account column; the page validates every row (`parseTrendingTopics`).
- Admin panel (migration 0028, `src/app/admin/`, `src/app/admin-actions.ts`, `src/lib/moderation.ts`): `board_post_reports`
  and `account_disables` have RLS on and no user grants; every `admin_*` function must check `site_admins` itself
  (`assert_site_admin()` for writes, `is_site_admin()` for reads) and `assert_site_admin` must stay closed to users; only
  `report_board_post` and `am_i_site_admin` are meant for ordinary members; staff accounts can't be disabled; a disabled
  account must be refused by `assert_can_take_part` (NL001) AND banned in Supabase Auth (service-role key only, in
  `admin-actions.ts`); `admin_get_account` must never return an email; the pages 404 for non-admins and the Server Actions
  re-check; reports/admin events log the admin as actor, never the target, note or text. Admins DO see who is behind an
  alias on a reported post (stated to users in the board forms). IP tracking/blocking is NOT built yet.
- Language screen (migration 0029, `blocked_terms`, `board_blocked_attempts`, `language_flags`, the `screen_*` and
  `record_blocked_attempt` helpers): the three board write functions must screen BEFORE writing and return NULL (not
  raise) for blocked text so the attempt is recorded; the helpers and tables must be closed to users (including `admin_delete_blocked_term`, migration 0050: staff only, anon has no privilege) (the list must not
  be readable or probeable); a blocked attempt must be recorded against the real account even for an alias; the flag
  policy is 3 attempts / 24 h; the admin flag functions check `site_admins`. Known limits: changed letters, lookalike
  alphabets and symbol substitutions are not caught; report details, profile text and display names are not screened.
- The privacy promises: `people.is_job_seeking`, `people.open_to_matches`,
  `company_reviews.reviewer_id` (and what reviewer metadata other columns/RPCs reveal that could
  re-identify a reviewer by joining with other readable tables such as `work_experiences`),
  `accounts.avatar_url`/`handle`/`account_type`/`bg_*`, cache tables (service-role only).
- New members (migration 0065): `accounts.created_at` must NOT be readable by users (column grant without it; also
  try filtering or sorting by it, and `select=*`). `people.spotlight_opt_in` has no user privileges (owner RPCs
  `get_my_spotlight` / `set_my_spotlight` only). `get_new_members()` (replaced in 0066) must return only `handle` and `display_name`, at most 8 rows, never
  new people to a PERSON caller, never non-opted-in people, disabled accounts or the caller, and nothing to anon.
- Every Server Action in `src/app/actions.ts` and every page/route handler: is the caller
  authenticated and the right account type, does it check ownership of the target id (IDOR on
  `/jobs/[id]`, `/p/[handle]/review`, listings, experiences), can extra form fields be
  mass-assigned, can the admin/service client be driven with user-chosen ids?
- Screening (migration 0016, `src/app/screening-actions.ts`, `/jobs/[id]/interview`, `/jobs/[id]/screening/**`,
  `/shortlist`): RLS and column grants on `screening_sessions`, `screening_messages`, `shortlist_entries`
  (candidates must not see flags; companies must see only their own; no user write grants except candidate
  delete and company `status` update); every action re-derives the caller from the session and checks
  ownership (`candidate_id`/`company_id`) before using the admin client; a company can't chat as a candidate.
- Site chatbot (migration 0017, `src/app/chat-actions.ts`, `src/lib/chat-tools.ts`, `src/lib/chatbot.ts`): RLS does
  NOT limit what a tool can read (most tables are `using (true)` for signed-in users), so the **tool allowlist is the
  access control**: verify that none of the seven tools can return another person's data (names, handles, headlines,
  skills, work experiences, review text, `get_match_candidates`, screening tables), that the caller's id comes from
  the session and never from the model, that the person-skills query is filtered to the caller, and that
  `chat_messages` has no insert/update grant for users and own-rows-only select/delete.
- Knowledge library (migration 0020, `src/lib/knowledge-search.ts`, `src/lib/embeddings.ts`, tool `search_knowledge`):
  `knowledge_chunks` must have RLS on and NO grants for anon/authenticated (a user who could write rows could plant
  fake "advice" the chatbot repeats to everyone), and `search_knowledge_chunks` (`security definer`, pinned
  `search_path`) must be executable by the service role only. The tool takes ONLY `{ query }` (audience comes from
  the caller's account type), the admin client is never handed to `chat-tools.ts` (a search function is passed in),
  results are wrapped as DATA and escaped, and the budget `SHARED_BUDGETS.embeddingRequests` is taken BEFORE the
  Voyage call. The question text (written by the model from the user's message) goes to Voyage AI: check that no
  user id, profile data or key goes with it and that nothing from it is logged (`external.failed` subjects `voyage`
  and `supabase.knowledge_search` carry fixed reason words only).
- Storage policies (`0004_avatars_storage.sql`): can a user write/overwrite/delete outside their
  own folder, list others' files, upload to other buckets? Same for the PRIVATE `resumes` bucket and
  `person_resumes` (`0025_resumes.sql`, `GET /resume`): only the owner may read a resume; no signed URLs, no
  public bucket, no user write grant on the table; companies get access only later through a server check.
- Resume import (`src/app/resume-import-actions.ts`, `src/lib/resume-import.ts`) and education (`0026_education.sql`):
  the import runs on the user's own session (no admin client), re-checks consent and every row server-side, and
  must never log resume text or rows; check the `education` RLS (anyone signed in reads, only the owner writes,
  `anon` nothing) and that skills added from a resume can't carry `ilike` wildcards or control characters.
- Saved brand kits (`0048_saved_brand_kits.sql`, `0064_brand_kits_companies_only.sql`, `save_brand_kit()`, `src/app/brand-kit-actions.ts`, `src/lib/saved-kits.ts`):
  the table is PRIVATE (owner-only select and delete policies, no insert or update grant, `anon` nothing); the ONLY
  writer is the `security definer` function, which takes no owner argument and checks `auth.uid()` inside Postgres;
  the cap of 3 is a trigger with a per-account advisory lock (parallel saves can't exceed it); the CHECKs match
  `parseBrandKit` (a drift test reads the SQL); the actions use the user's session (no admin client); logs hold the
  actor only, never kit text. The Social ad generator (`src/app/ad-actions.ts`), the Social media calendar (`src/app/social-calendar-actions.ts`; the PDF never leaves the browser, only its text is posted) and the Pitch deck designer (`src/app/pitch-actions.ts`) store nothing: confirm no write (each action's only database call is one read of the caller's own `accounts` row).
- **Account-type gate** (Pitch deck designer, people only, at `/pitch-deck`): BOTH actions in `pitch-actions.ts` and `pitch-deck/page.tsx` must refuse anything but exactly `person`, read from the session's own `accounts` row (never from the form), before any budget is taken or Claude is called; the nav bar only hides the link. `/resources/pitch-deck` is only a redirect (`next.config.ts`).
- **Account-type gate** (Resources, companies only, Dec 23 2026): the index and every page under `src/app/resources/` must call `mayUseResources()` first, and `generateBrandKit`, `regeneratePalette`, `saveBrandKit`, `generateAdCopy`, `generateSocialCalendar` and `checkBrandName` must call `accountMayUseResources` (`src/lib/resources-access.ts`, exact `company` via `canUseResources`) before any budget or outside call; `save_brand_kit` refuses a non-company inside Postgres (0064). Open on purpose: `deleteBrandKit` (people keep pre-0064 kits) and `ad-image-actions.ts` (shared with the pitch deck). Drift tests in `src/lib/resources.test.ts`.
- Brand name check (`src/app/name-check-actions.ts`, `src/lib/name-check.ts`): stores nothing. Four sources, each of
  which may fail alone: own `companies` rows via the caller's session (never the admin client; the caller's own row is
  excluded; `ilike` terms are `[a-z0-9]` only), RDAP (FIXED host `rdap.verisign.com`, label `[a-z0-9]{2,63}`, ending
  from a list of two, `redirect: "error"`), one Wikipedia search, and Claude with the web search tool (capped at 3
  searches). Check: the budgets are taken BEFORE spending (per account 5/hour, shared 30/hour, RDAP, Wikipedia); the
  model's findings are untrusted (a link is kept only if the search tool returned it; text screened; never "available");
  the verdict is decided in code and a failed source gives "incomplete"; the name sits inside DATA markers (`escapeData`),
  never in the system prompt; logs hold the actor and counts (`namecheck.run`), never the name or findings.
- Company watchlist (`0031_company_watchlist.sql`, `src/app/watchlist-actions.ts`, `get_my_watchlist()`): the table
  must stay PRIVATE (one `account_id = auth.uid()` policy, no anon grant, no "read all" policy, no admin client in
  the actions); a company must never learn who watches it; `back` form fields must only redirect to own paths
  (`safeBackPath`); the 100-entry cap is a trigger; logs hold the actor only, never the company or the note.
- Proxy (`src/proxy.ts`): which paths are matched/excluded; is anything protected only by the proxy?
- SSRF: any server-side fetch whose URL/host/path is influenced by a user or by stored data
  (`image-url.ts`, `unsplash.ts`, tickers into `cnbc.ts` URLs, employer names into `fec.ts`, brand names into
  the RDAP address in `name-check.ts`), redirects followed.
- CSRF: Server Action origin checks (`next.config.ts` `serverActions.allowedOrigins`), any GET that
  changes state, cookie `SameSite`.
- Barter / Trade (migration 0051, `src/app/barter-actions.ts`): every `barter_*` / `*_my_barter*` function must check
  `auth.uid()`, a person account and (except the opt-in setter) `people.barter_opt_in` inside Postgres, never
  executable by anon; the four tables have RLS and no grants; `barter_opt_in` has no column grant; a swipe is never
  readable and a one-sided yes reveals nothing.
  `get_my_barter_center` returns only the caller's own rounded point. The map loads OpenStreetMap tiles by default (an outside
  host that sees the viewed area and the IP; "plain rings" opts out, no request), via a fixed URL built from three integers.
  Match chat (0052): `get_barter_chat` / `send_barter_message` must answer only the two people of a `barter_matches` row, both
  still opted in and enabled (refusals: null / 0 plus `access.denied`); `barter_messages` has RLS and no grants; the private
  Realtime topic is `barter-chat:<random chat_id>` (never an account id) and only `barter_may_listen` lets a member receive it;
  no browser can broadcast; rate limit 20/min, 300/hour; text goes through `screen_text`; the log never holds message text.
  Typing indicator (0053): the only browser-writable thing on that channel is PRESENCE (`extension = 'presence'`
  insert + select policies via `barter_may_listen`); broadcast must stay closed. The drawer reads presence only through
  `isOtherTyping` (`typing === true`), never prints anything from it, and uses a random per-visit presence key (no id).
- Collab projects (migration 0055, `src/app/collab-actions.ts`): every public `collab` function must check `auth.uid()` inside
  Postgres (people only via `collab_caller_ok`; members only for `collab_scout` / `send_collab_invite`; owner only for
  `update_collab`, `set_collab_status`, `remove_collab_member`; invitee only for `respond_collab_invite`), never executable by
  anon; the four tables have RLS and no grants; `collab_invites_off` has no column grant; scouting returns no account ids and
  skips opted-out, disabled and company accounts; an opted-out handle answers `unknown` like a missing one; title,
  description, invite note and new skill names go through `screen_text`; `collab.*` log rows carry no text.
  Calendar (0056): `get_collab_events` / `add_collab_event` for members only; update / delete / the edit read for the
  adder-while-member or the owner (one rule, three places); `collab_events` and `collab_reminder_sends` have RLS and no
  user grants; `collab_reminders_due` is service-role only; the daily cron route checks `CRON_SECRET`; the reminder run
  mails only the allowlist (`DIGEST_RECIPIENT_ALLOWLIST`), only opted-in people, once per event, with a signed unsubscribe.
- My board (`0059_workboard.sql`, `src/app/workboard-actions.ts`, `src/lib/workboard-data.ts`): the four tables are PRIVATE
  (owner-only select policies, a select grant and nothing else, `anon` nothing); every public `*_workboard*` function only
  passes `workboard_caller()` (`auth.uid()`, an existing, enabled account) to an internal `workboard_*_as(p_owner)`
  function that NO role may execute (a drift test checks every revoke); a row that isn't the caller's and a missing row
  answer the same false/null; caps (12/300/50) are counted under a per-account advisory lock; links are https-only with
  no user-info (a CHECK and `parseLink`); the actions use the user's session (no admin client), take a budget first and
  log the actor only. The board is drawn only on the owner's own profile and is never screened (`screen_text`) because
  no other member sees it; a future MCP token chunk must re-check both of those.
- My board automatic cards (`0060_workboard_auto_cards.sql`): AFTER triggers on the feeder tables (events, signups,
  closures, collab members/projects/meetings, watchlist, screening sessions, shortlist, same-day jobs and bids, Barter
  matches) add a card or note ONLY for the account that did the thing (plus both sides of a Barter match and every
  member for a collab meeting); copied text was already screened where it was written, the rest is fixed sentences;
  every trigger catches its own errors so the feeder action always succeeds; boards are locked in owner-id order (no
  deadlock); one card per owner/kind/source (unique index); `source_kind`/`source_id` have no write path for users;
  `get_my_workboard_links` answers for `auth.uid()`'s own cards and the page re-checks every path (`isSourcePath`).
- My board over MCP (`0061_workboard_mcp.sql`, `src/app/api/mcp/route.ts`, `src/lib/workboard-mcp.ts`): personal access
  tokens are made in Postgres from 32 random bytes and stored as sha256 only (`token_hash` has no select grant; owner-only
  RLS; no write grants; max 10 live; fixed lifetimes; revocable). `workboard_mcp` is granted to `service_role` alone and
  resolves the owner from the token (revoked, expired, disabled and unknown tokens all 42501 "invalid token"; read-only
  tokens may only run `check` and the two reads), then calls 0059's internal `workboard_*_as`; it can't set source
  columns. The route checks the header shape, answers 401 with `WWW-Authenticate`, budgets per account, never logs a token
  or board text, and lists only the tools a token may use. Tool arguments are re-parsed with the card editor's rules
  (unknown arguments refused); results wrap card text in DATA markers with `escapeData`, because 0060 copies other
  members' text onto cards. No `screen_text`: the board stays private to its owner. The proxy skips `api/mcp` exactly.
- My board live refresh (`0062_workboard_revision.sql`, `src/app/api/workboard/revision/route.ts`): `workboards.revision`
  is bumped by a security definer AFTER ROW trigger (revoked from every role) on the three board tables; the GET route
  reads it with the visitor's own session under the existing owner-only RLS (no admin client, `no-store`), so it tells
  only the owner that their board changed.
- My board OAuth (`0063_workboard_oauth.sql`, `src/lib/workboard-oauth.ts`, `src/app/api/oauth/*`, `src/app/.well-known/*`,
  `src/app/oauth/authorize`, `src/app/oauth-actions.ts`): our own OAuth 2.1 authorization server (not Supabase Auth's,
  whose tokens are whole-account sessions). DCR clients are public (no secrets), redirect URIs https or loopback only
  (checked in TS and SQL, loopback port-free matching), PKCE S256 required and verified in Postgres, codes one-time
  (10 min, replay revokes the grant), refresh tokens rotated on every use, all secrets random in Postgres and stored
  as sha256, one `invalid_grant` answer. Register/exchange/refresh are `service_role` only behind per-IP budgets;
  members only make codes for themselves (`workboard_caller()`), see their grants without hashes and revoke their own.
  The consent page never redirects before the client and redirect URI are confirmed; the post-sign-in return cookie
  only ever holds `/oauth/authorize?...`. Client names are screened (`screen_text`) and labelled unverified.
- Same-day jobs (migration 0058, `src/app/same-day-actions.ts`): every public `same_day` function checks `auth.uid()` and
  the EXACT account type inside Postgres (`same_day_caller`: companies post, close, scout, bid and withdraw; people set
  availability and answer); company reads and writes are scoped to `company_id = auth.uid()`; answers to the bid's
  worker only; never executable by anon; the four tables have RLS and no grants; the helpers are closed. The bid floor
  (max of job rate and worker minimum), raise-only, the slot count, expiry and overlapping shifts are enforced in
  `place_same_day_bid` / `respond_same_day_bid` under a job row lock. No function returns a company id to another
  company or a person id to anyone. Title, description and new skill names go through `screen_text`. On-site jobs:
  `same_day_reach` gates scouting and bidding by radius; worker and job points are rounded to the 0.05 degree grid in
  SQL; only distance bands and a `has_location` flag are ever returned, never a point, except
  `same_day_travel_points`, which returns the caller's OWN point for their own on-site bid while travel estimates are
  on (an opt-in, off by default), for one Mapbox Directions call. Mapbox results are shown once and never stored;
  the call takes a per-account and a whole-app budget first and fails closed without `MAPBOX_ACCESS_TOKEN`.

## A02: Security Misconfiguration

Official scope: insecure setup, default accounts/features left on, verbose errors, missing
hardening, insecure cookies/headers (CWE-16, 489, 614, 1004, 260, 611).

Check in this app:
- `next.config.ts`: security headers (CSP, HSTS, X-Frame-Options/frame-ancestors,
  X-Content-Type-Options, Referrer-Policy, Permissions-Policy), `images.remotePatterns`,
  `serverActions` options (body size cap, allowed origins), `productionBrowserSourceMaps`,
  `poweredByHeader`, experimental flags.
- Read-only response headers from the dev server if it's up (note dev-only artefacts separately).
- Supabase configuration visible in migrations/seed and via `get_advisors`/catalog queries:
  leftover `anon` grants, default privileges, exposed schemas, public Storage bucket listing, RLS
  disabled tables, overly permissive CORS, email-confirmation off, password policy, seed data or
  accounts present in production, debug objects.
- Env handling: `.env.local.example` vs real keys, any `NEXT_PUBLIC_*` that shouldn't be public,
  service-role key reachable from client code, `.gitignore` coverage of `.env*`, `*.csv`/`*.zip`, data dirs.
- Cookie options set in `src/lib/supabase/*` (HttpOnly/Secure/SameSite/lifetime).
- Verbose errors/stack traces reaching users, debug code, default pages, files in `public/` that shouldn't be there.
- `.claude/` hooks/settings and `scripts/` for unsafe defaults (they execute shell commands).

## A03: Software Supply Chain Failures

Official scope: compromised or vulnerable third-party components and weak build/distribution
pipelines: dependencies, update process, CI/CD, change control (CWE-1104, 1395, 1357, 447).

Check in this app:
- `package.json` + `package-lock.json`: `npm audit` (read-only), `npm outdated`, version ranges
  (`^`) vs pinned, packages that look unmaintained/typosquatted, lockfile integrity (`resolved`
  hosts, missing `integrity`), install/postinstall scripts, `overrides`.
- Duplicate/unneeded dependencies, dev dependencies that ship, `engines` constraints.
- Any CI/CD or build config in the repo (`.github/`, Vercel, Docker): secrets exposure, unpinned
  actions, who can change what, missing review/branch protection signals.
- Third-party code loaded at runtime: `<script>` tags, CDN assets without SRI, remote fonts/images
  (`next/font`, `next.config.ts` image hosts), npm packages executed by scripts via `npx`.
- Untrusted *data* sources treated as components: scraped CNBC pages, JobYap API, FEC/TRACER
  files: is there a fallback if they change or are compromised, and is their output validated before use?
- Repo hygiene that affects supply chain: committed archives/data (`*.zip`, `data/`), vendored
  code, git history of removed secrets, `.claude/hooks` and skills (they run commands).

## A04: Cryptographic Failures

Official scope: missing/weak crypto: data in transit/at rest, weak algorithms, bad key
management, weak randomness, password hashing (CWE-319, 327, 321, 329, 759, 916).

Check in this app:
- All outbound URLs use https (`cnbc.ts`, `fec.ts`, `jobyap.ts`, `sentiment.ts`, `unsplash.ts`,
  `tracer.ts`): any `http://`, disabled TLS verification (`NODE_TLS_REJECT_UNAUTHORIZED`,
  custom agents), HTTP-only redirects followed.
- Randomness for anything security-relevant (file names in Storage, tokens, ids): `Math.random`
  vs `crypto.randomUUID`/`getRandomValues`; predictable upload paths (`<user id>/<timestamp>.<ext>`).
- Hard-coded keys, tokens, salts or passwords anywhere in source, migrations, seed, scripts, docs
  and **git history**; secrets echoed in logs; secrets in URLs/query strings.
- Key management: where the service-role / Anthropic / FEC keys live, who can read them, whether
  the browser bundle could contain them (grep `.next/static` if it exists, without printing values).
- Passwords are delegated to Supabase Auth: confirm the app never handles/stores/logs/hashes
  passwords itself; check the `handle_new_user` trigger and `raw_user_meta_data` use.
- Sensitive data at rest/in transit: tokens in cookies, `localStorage`, URL params; cached
  personal data in cache tables; anything sensitive in cacheable responses (`Cache-Control`).
- Use of hashing/crypto in code (`crypto`, `createHash`, md5/sha1 for security purposes?), JWT handling.

## A05: Injection

Official scope: untrusted input interpreted as commands: SQL, OS command, XSS, LDAP, code
(CWE-89, 79, 78, 77, 94).

Check in this app:
- **PostgREST/SQL**: user input in `.or()`, `.ilike()`, `.filter()`, `.rpc()` args and template
  strings (e.g. `src/app/search/page.tsx`); wildcard/`LIKE` abuse (`%`, `_`); every `execute`/dynamic
  SQL, `format()`, string concatenation inside `plpgsql` functions in migrations; `security
  definer` + mutable `search_path` as an injection vector.
- **XSS**: every place user- or third-party-controlled text is rendered or placed into an
  attribute/URL: bio, headline, display name, skills, review text/comments, job descriptions,
  company website/links (`javascript:`/`data:` schemes; company social links are https-only and host-allowlisted by CHECKs, 0067), news headlines and links from CNBC,
  FEC/TRACER names, `dangerouslySetInnerHTML`, `innerHTML`, markdown rendering, SVG uploads,
  `target="_blank"` without `rel`, URLs built from stored data (`next/image` `src`, `href`).
- **Prompt injection** into the ad generator (`src/lib/ad-copy.ts`, `src/app/ad-actions.ts`): every brief field must
  be one cleaned line inside the DATA block (`escapeData`, never in the system prompt); the reply is validated
  strictly (exactly 3 variants, length limits, distinct headlines, extra fields ignored), then `screenAll`; the model
  never chooses a colour, font or layout, and its words only reach a canvas, never HTML.
- **Prompt injection** into the social media calendar (`src/lib/social-calendar.ts`, `src/app/social-calendar-actions.ts`): TWO untrusted
  inputs, the brief (one cleaned line per field) and the report's TEXT, extracted in the browser by pdf.js (`src/app/_components/pdf-text.ts`)
  and re-checked on the server (`checkReportText`: 200 to 150,000 characters, refused not cut). Both sit inside ONE DATA block with
  `escapeData`, never in the system prompt; `CALENDAR_DATA_RULE` names both as data. The reply is held to `parseCalendarReply` (counts, enums, the brief's platforms only,
  day numbers not dates, plan-shape checks; one bad value refuses the whole plan) and then `screenAll`; edits in the browser re-use
  `checkCalendarPost`. Output reaches React text and `inlineStr` cells in `src/lib/xlsx-writer.ts` (escaped XML, never a formula).
- **Prompt injection** into the pitch deck designer (`src/lib/pitch-copy.ts`, `src/app/pitch-actions.ts`): the same defences (one
  cleaned line per field inside the DATA block, never in the system prompt; strict reply: exactly 6 slides in our order with their ids,
  length and line-count limits per slide, extra fields ignored; then `screenAll`), plus the honesty rule that forbids invented numbers.
  The slide rewrite (`regeneratePitchSlide`) takes slide id, brief AND the current slide text from the browser: all re-validated
  (`parsePitchSlideRequest`, own-property reads only) and only ever placed inside the DATA block with `escapeData`.
  The "text on the photo" layout (`scrimAlpha` in `src/lib/pitch-layout.ts`) is an accessibility rule rather than an attack surface: confirm its
  tests still check every photo grey (0 to 255) for 4.5:1.
- **Figma import with a user-supplied token** (A10 SSRF / A02 / A09; `src/app/design-tools-actions.ts`, `src/lib/figma-import.ts`): the
  file key comes only from `parseFigmaFileUrl` (`[A-Za-z0-9]{10,64}`, so nothing can change the API path) and node ids only from
  `^\d+:\d+$`; the host is fixed (`https://api.figma.com`), `redirect: "error"` so the token header can't follow a redirect, a 10 s
  timeout and a 2 MB streamed response cap. The pasted token must never be stored, logged (`external.failed` subject `figma` keeps
  reason / status / seat / calls only) or returned. Figma's answer is untrusted: hand-written validators, names rebuilt in kebab-case,
  values rebuilt from numbers, then `parseTokenSet` on the server AND again in the browser (`FigmaImport.tsx`).
- **Pasted design tokens turned into CSS / JSON / PDF** (`/resources/design-tools`, `src/lib/design-tokens*.ts`, `pdf-doc.ts`,
  `design-tokens-report.ts`, `src/app/_components/Design*.tsx`): untrusted text from an import must never become executable or
  structural output. Check `parseTokenSet` is the only gate (character allow-lists per type, no `url(` / `var(` / `;` / braces,
  kebab-case names including mode names, size and count limits), that preview variables are set with `style.setProperty` (never a
  built stylesheet string), that every exporter re-validates and writes only the clean copy, and that PDF text goes through
  `encodeText` (brackets and backslashes escaped, Latin-1 only). The page has no server input and no storage.
- **Ad photos** (`src/app/ad-image-actions.ts`, `src/lib/ad-photo.ts`, `AdImagePicker.tsx`): the Unsplash key stays on the server;
  results from Unsplash are re-validated (`parseAdPhoto`: https on Unsplash hosts only, cleaned names); the download ping follows
  only an exact `https://api.unsplash.com/photos/<id>/download` link (`isDownloadLocation`), so it can't be aimed at another
  API path (SSRF-style); budgets are taken before each call; pictures from the computer are checked by their real bytes, size
  and header pixel size before decoding, never uploaded, SVG refused; credit text is drawn on a canvas, never as HTML.
- **Command/code injection**: `child_process`, `eval`, `new Function`, dynamic `import()` of user
  input, shell scripts in `scripts/`, `.claude/hooks/*.mjs` (they read tool input), CSV/file
  parsing in `tracer.ts` (CSV/formula injection if exported, path traversal in file arguments).
- **URL/header/path injection** in outbound requests: tickers into `cnbc.ts`, employer names and
  committee ids into `fec.ts` query strings/paths, JobYap ids, redirect/`Location` built from input, CRLF.
- **Prompt injection** into the Claude sentiment call (`src/lib/sentiment.ts`): headline text and
  company name are untrusted; check prompt construction, output validation and what a malicious
  headline could achieve.
- **Prompt injection** into the screening assistant (`src/lib/screening.ts`, `claude-chat.ts`,
  `screening-actions.ts`): candidate messages, the job description and profile headline are untrusted
  model input. Is untrusted text ever in the system prompt outside the DATA block? Is the assessment strictly
  validated (`parseAssessment`) and is the flag decided by code (`decideFlag`), never by the model alone?
  Can a candidate make the model reveal the prompt, skip protected-characteristic rules or force a flag?
- **Prompt injection** into the site chatbot (`src/lib/chatbot.ts`, `chat-tools.ts`, `chat-actions.ts`): job
  listings, company descriptions and skill names (written by other users) come back as tool results, and user
  messages are untrusted. Is untrusted text ever in the system prompt (it should not be: the only input is the
  account type)? Are tool results wrapped in the DATA markers with dashes escaped (`escapeData`)? Is every tool
  input strictly validated (`parseToolCall`) and the tool list a fixed allowlist with no generic query tool? Can
  injected text make the bot reveal other users' data it does not have, or call a tool with another user's id?
- **Regex injection / ReDoS** in `match.ts` (skill names put into regexes: escaped?), parsers.

## A06: Insecure Design

Official scope: missing or ineffective security controls at the design level, business-logic gaps,
missing threat modeling, no abuse-case limits (CWE-269, 434, 501, 522, 799, 256).

Check in this app (think like an attacker abusing *intended* features):
- Do the privacy promises hold **by design**, not just by one column grant? Especially review
  anonymity: can a reviewer be re-identified from the combination of what reviews, work experiences,
  accounts and people expose to every signed-in user (job title, current/former status, dates,
  company link, small review counts)? Can `is_job_seeking`/`open_to_matches` be inferred indirectly
  (candidate list membership, timing, errors)?
  Can the "New members" strip (0065) be used to date someone's sign-up (join date + profile jobs +
  a review dated to the month)? It must show only consenting people, to companies only, with no
  date or join-time order.
- Trust-model flaws: "has worked there" gating for reviews relies on self-reported
  `work_experiences`; can a user create an experience at any company they like and then review it?
  Can a person link `company_id` onto experiences? Account-type switching, handle squatting/impersonation.
- Missing rate/frequency limits (CWE-799) on sign-up, reviews, uploads, search, anything that
  triggers outbound calls or paid API usage (CNBC scrape claims, FEC fetches, Anthropic calls):
  cost amplification, resource exhaustion, enumeration of users/companies/candidates.
- Pitch deck designer: `perAccountBudget.pitchGenerate` and `SHARED_BUDGETS.pitchGenerateCalls` before the Claude call, after the
  person check, the key check and the brief check.
  The slide rewrite has its own pair (`pitchRegenerate`, `pitchRegenerateCalls`), taken in the same place.
- Figma import: `perAccountBudget.figmaImport` (20/hour) and `SHARED_BUDGETS.figmaImportCalls` (100/hour), after the company check and the
  link / token shape checks, before any call to Figma (which counts against the company's own Figma rate limit, not ours).
- Social media calendar: `perAccountBudget.socialCalendarGenerate` (5/hour) and `SHARED_BUDGETS.socialCalendarCalls` (40/hour) before the
  Claude call, after the company check, the brief check, the report-text check and the key check (each call carries up to 150,000
  characters of report text). Also A06: `pdfjs-dist` is pinned to an exact version and parses untrusted PDFs in a Web Worker.
- Social ad generator: `perAccountBudget.adGenerate` and `SHARED_BUDGETS.adGenerateCalls` before the Claude call
  (taken after the key check and the brief check, so a bad form costs nothing); saved kits: `brandKitWrite` per
  account on every save and delete.
- Site chatbot: `perAccountBudget.chat` once per message and `SHARED_BUDGETS.chatCalls` before EVERY Claude call
  (a message can make up to 5), tool rounds capped (`MAX_TOOL_ROUNDS`), tool results capped in size.
- Screening assistant: budgets taken BEFORE each Claude call (`perAccountBudget.screening`,
  `SHARED_BUDGETS.screeningCalls`), per-interview turn cap and message length cap, one interview per
  person per job. Privacy by design: which candidate data goes to Anthropic (public headline + skill names
  only), consent stored before any chat, withdrawal really deletes, fairness rules in the prompt (no protected
  characteristics), the assistant only recommends and never rejects, humans decide.
- File upload design (CWE-434): type/size/ownership rules, content served back with what
  content-type, where files live.
- Trust boundaries (CWE-501): data from scraped/third-party sources stored then shown as trusted;
  client-supplied values trusted by the server; cache tables shared across users.
- Barter / Trade inference: can repeated `barter_search` calls (different radii, skills, fake positions) narrow a
  person's location below the 0.05 degree grid and the distance band? Can the swipe answers or the match list reveal
  who is opted in, or who swiped on whom? Is the per-hour budget plus the 50-row cap enough against harvesting?
- Collab scouting by skill (0055): anyone with a skill can be found unless they turn invites off (the owner chose this
  default). Can a member harvest every person's skills by creating throwaway projects and scouting, past the 60/hour
  budget and 50-row cap? Can the `invited` flag, the members list and the project thread's anonymous replies be combined
  to point at one person?
- Same-day bids (0058) are OPEN by the owner's choice: a scouting company sees the top pending bid on a worker. Can a
  company work out WHICH rival bid (from timing, from posting a job with one skill only it shares, or from the top bid
  changing right after a rival's public job)? Can throwaway jobs plus scouting harvest who is available and their
  minimum rates past the 20-post / 120-scout hourly budgets and the 50-row cap? Do the `overlap` and `hired` bid answers
  reveal more about a worker's other bookings than the scout list already shows? Can a company triangulate a
  worker's home by posting on-site jobs at different ZIPs and radii and noting which can find them and in which band
  (the grid and bands limit this, as in Barter, but throwaway jobs cost only the 20-post hourly budget)?
- Missing security controls entirely: no CSRF/Origin story, no MFA/recovery design, no audit trail,
  no abuse reporting, no account deletion/data export path, no secure defaults for new tables.

## A07: Authentication Failures

Official scope: accepting an invalid or wrong identity: credential stuffing, weak passwords, no MFA,
session handling and logout flaws (CWE-287, 306, 307, 384, 613, 798).

Check in this app:
- Sign-up, login, logout and any reset/confirm flows in `src/app/actions.ts`, `login/`, `signup/`:
  error messages (user enumeration: `error.message` echoed into redirects?), generic vs specific
  responses, open redirects, handling of unconfirmed emails, `emailRedirectTo`.
- Password policy and brute-force protection (what the app can see/enforce; Supabase Auth config
  as visible in migrations/docs), MFA absence, session lifetime (refresh-token life), logout
  invalidating the session server-side (global vs local scope), session fixation.
- Every Server Action/page/route handler: is authentication verified with `supabase.auth.getUser()`
  (validates the JWT with Supabase) rather than `getSession()`/cookie contents alone (forgeable)?
  `requireUser()`-style helpers: do all mutating actions call them?
- `src/proxy.ts` / `src/lib/supabase/proxy.ts`: session refresh logic, public-path allow-list,
  matcher gaps, what happens when auth fails (fail closed?).
- Trust of `raw_user_meta_data` at sign-up (`handle_new_user`): what a client can choose
  (`account_type`, handle) and what that grants.
- Hard-coded or default credentials in seed/scripts/docs (CWE-798): the seed users have no passwords:
  confirm they can't be logged into (e.g. password reset or magic-link takeover of `5eed0000-…` accounts).
- Cookie attributes for session cookies.
- **Email one-time-code login** (`src/app/otp-actions.ts`, `src/lib/otp.ts`, `/login/verify`, `otp-send` /
  `otp-verify` budgets in `src/lib/login-limits.ts`, `src/lib/login-email.ts` (Resend), migrations 0018 and
  0019): the code is made with the admin `generateLink`, which CREATES an account for an unknown email, so the
  action must call `login_account_exists` first (executable only by the service role: check the grants) and
  never ask for a code otherwise; the code must never be stored, logged or put in a URL, and the Resend key
  must stay server-side (never `NEXT_PUBLIC_`, never logged);
  the next screen must be identical for registered and unregistered emails (enumeration); the email is
  carried in an httpOnly cookie scoped to `/login/verify`, never in the URL, and re-validated on read;
  code guessing is capped per email (10 per 15 min) and per IP; `otp_expiry` is 600 s in
  `supabase/config.jsonc` (default 1 h) and our email shows only the code (no link);
  logs contain only fingerprints. Known and accepted: the public Supabase Auth API can be called
  directly, bypassing our budgets (only Supabase's own limits apply there).
- **Job-match email cron routes** (`src/app/api/cron/job-match-digest/route.ts` and `.../job-match-digest-test/route.ts`,
  `src/lib/job-digest-request.ts`, `src/lib/job-digest.ts`, `src/lib/job-digest-run.ts`, `src/lib/job-digest-claim.ts`,
  `vercel.json`, migration 0030 `job_digest_sends`): two public POST endpoints skipped by the proxy
  (`api/cron/` in its matcher) and protected only by a bearer `CRON_SECRET` (constant-time compare, >= 16 characters).
  Check that nothing else is reachable without the secret, that the admin client is used only after the allowlist
  and `account_type` checks, that recipients are limited to `DIGEST_RECIPIENT_ALLOWLIST` (confirmed emails only),
  that sends fit `SHARED_BUDGETS.emailsSent`, that nothing logs addresses, job text or skills (`digest.sent` has
  a job count only), that the once-a-day claim table has no user grants and a failed claim sends nothing (fail
  closed), and that `vercel.json` has no `crons` key next to `schedules` (a route would run twice).

## A08: Software or Data Integrity Failures

Official scope: trusting code, updates or data without verifying integrity: unsigned updates,
untrusted plugins/CDNs, insecure deserialization (CWE-502, 494, 829, 830, 345, 506).

Check in this app:
- Deserialization/parsing of untrusted structured data: the JSON embedded in CNBC pages
  (`extractEmbeddedJson` in `cnbc.ts`, bare `undefined` rewrite), JobYap API responses, OpenFEC
  responses, Anthropic replies (`sentiment.ts` validation, `parseAssessment`/`parseChatReply` for the
  screening assistant), CSV from TRACER (`tracer.ts`), `JSON.parse`
  of anything user- or third-party-controlled, `eval`-like parsing, prototype pollution (`Object.assign`,
  spreads of parsed input, `__proto__`).
- Trust in cached data: rows in `job_postings`, `company_stock_snapshots`, `company_political_snapshots`,
  `state_giving_summaries`, `company_external_info` (Wikipedia, migration 0036; its stored link is re-checked on read by
  `readStoredWikipedia`) come from external sources and are later rendered/used for decisions
  (company score, matching): validated on read? Can one user influence what is cached for everyone?
- Client-supplied data trusted for integrity: hidden form fields, ids, ratings, prices-like values,
  `company_id` linking, `work_experience_id`; server-side revalidation of everything the DB constraints don't cover.
- Server Action integrity: encryption/signing of action ids, `allowedOrigins`, replay.
- Code/asset integrity: third-party scripts or styles without SRI, `.claude/hooks` and skills that
  execute code from the repo, `npx`/`node --experimental-strip-types` scripts fetching code,
  lockfile integrity hashes, CI/CD that builds without verification, dependency confusion.
- Uploaded files: content trusted by extension only? Re-encoding? Served from a different origin?
- Database integrity: constraints/triggers that should guarantee invariants (one review per
  person per company, rating ranges, immutable fields), `update` paths that bypass them, race conditions.

## A09: Security Logging & Alerting Failures

Official scope: security events not logged, logged poorly or with sensitive data, or not monitored
or alerted on (CWE-117, 532, 778, 223, 221).

Check in this app:
- What gets logged: grep for `console.*`, logger use, `catch` blocks that swallow errors silently
  across `src/` and `scripts/`. Are failed logins, authorization denials (RLS violations surfaced
  by Supabase errors), privilege-sensitive actions (service-role writes, avatar changes, review
  edits/deletes, account changes), scrape/ingest runs and errors recorded anywhere?
- Sensitive data in logs/errors: tokens, emails, JWTs, API keys, full request bodies, personal data
  (and especially anything that could de-anonymize a reviewer or reveal `is_job_seeking`) via
  `console.log`/`console.error` of whole objects or error responses.
- Log injection (CWE-117): user-controlled text written to logs unsanitized.
- Audit trail/monitoring design: any table or mechanism recording who did what; alerting on
  repeated failures; use of Supabase logs/advisors; anything that makes a breach detectable.
- Error pages/handlers (`error.tsx`, `global-error.tsx`, `not-found.tsx`): do failures leave a
  trace for operators while showing users nothing sensitive?
- Failed third-party calls recorded (stock/political snapshots store `error`): is it visible to
  the owner, and is a persistent failure (or abuse of `claim_*`) noticeable?
- The security log itself (migration 0015, `src/lib/security-log.ts`, `security-events.ts`,
  `src/instrumentation.ts`): are `security_events` / `security_alert_rules` / `security_alerts`
  really unreadable and unwritable for `anon`/`authenticated` (grants, RLS), and is
  `detect_security_alerts` service-role only? Does any event leak an email, IP, password, token,
  query string, `is_job_seeking`/`open_to_matches`, or link a person to the company they reviewed
  (`review.*` events must carry no company/subject)? Is any security-relevant action still
  unlogged, and do the alert rules' thresholds/groupings actually catch brute force, sign-up
  bursts, budget draining and candidate harvesting? Can the log be flooded cheaply? The `screening.*`
  and `shortlist.updated` events must carry ids and counts only, never chat text, ratings or skills. The same
  holds for `chat.message` / `chat.cleared` (round counts and tool names only, never messages or tool output).
  The `barter.*` events (written inside the database) carry the actor and at most a count, radius or yes/pass word,
  never a location, ZIP, skill name or target. The `same_day.*` events (also written inside the database) carry the
  actor and at most a count or true/false, never a title, rate, skill name or who was bid on. The travel-estimate
  events (`same_day.travel_estimated`, and `external.failed` with subject `mapbox`) carry the mode and a fixed reason word, never a point,
  ZIP, duration or job.

## A10: Mishandling of Exceptional Conditions

Official scope (new in 2025): errors and unusual states not prevented, detected or handled
properly, so the app fails open, leaks details or leaves work half-done (CWE-209, 234, 274, 476,
636, 755).

Check in this app:
- **Failing open** (CWE-636): `try/catch` or `if (error)` paths in security decisions that default
  to allow, empty catches, `?? true`, treating "couldn't check" as "ok", RPC/permission errors ignored,
  fallbacks that skip validation (e.g. no service key → scrape live; missing migration → feature
  works without its limit/guard: does that weaken a control?).
- **Information leakage in errors** (CWE-209): raw `error.message` from Supabase/Postgres/fetch
  echoed to users or into redirect URLs (`/signup?error=...`, `/login?error=...`; these now carry fixed codes
  from `src/lib/auth-messages.ts`, so check none went back to text), stack traces,
  SQL/constraint names, internal URLs, or messages that act as oracles (e.g. unique-constraint
  messages revealing that someone already reviewed/registered).
- **Non-atomic multi-step operations**: actions that do several writes (e.g. linking a work
  experience to a company then inserting a review; uploading a file then updating `avatar_url`;
  deleting old files) with no rollback if a later step fails; orphaned objects, inconsistent state,
  partial privacy changes. Race conditions/double submits (CWE-362-like) on unique rules and `claim_*`.
- Missing/unhandled inputs (CWE-234, 476): null/undefined/NaN/array-vs-string params in
  `searchParams`/`params` (now Promises in Next 16), missing form fields, `Number()` of garbage,
  invalid UUIDs causing 500s, `formData.get()` type assumptions, unhandled promise rejections.
- Screening assistant failure modes: no `ANTHROPIC_API_KEY`/service key shows a friendly "unavailable" (and
  spends no budget); a failed Claude call stores nothing so the candidate can resend; an unusable or
  malicious assessment never flags; the last allowed turn forces completion; racing requests can't
  double-complete or double-flag.
- Timeouts and resource limits on outbound `fetch` (no timeout = hung requests piling up), retry
  storms, unbounded response sizes or loops over third-party data, memory use on large CSV ingest,
  unbounded pagination/queries.
- Error boundaries and not-found handling: does every route have sane `error.tsx`/`not-found.tsx`;
  can an exception in one Suspense-streamed card (stock, score, politics) break the page or leak?
- Rate limiting / graceful degradation under abuse (the page recommends rate limiting as a control).
