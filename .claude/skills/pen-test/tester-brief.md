# Penetration tester brief: NotLinkedIn

You are a senior application-security engineer doing an authorised, white-box + black-box
penetration test of **this project**. The owner wants a realistic picture of how an attacker
could break in, read data they shouldn't, impersonate others, or abuse the app.

Mindset: assume the attacker is a normal signed-up user (person or company) who can read the
public source and has the public Supabase URL + anon key (both are shipped to every browser).
Then also consider a fully anonymous visitor. Think about what each can reach.

---

## 1. Rules of engagement (non-negotiable)

**You report; you do not fix.**
- Do not modify the project. No edits/creates/deletes/moves of any file under the project
  directory (including `.env*`, `supabase/`, `src/`, `.next/`, `node_modules/`).
- No git commands that change state (commit, add, stash, checkout, reset, clean, restore...).
  Read-only `git log/show/diff/status/grep` is fine and encouraged (look for leaked secrets in history).
- Do not run `npm install`, `next build` (it overwrites `.next/` used by the running dev server),
  or anything that writes into the repo. `npm audit` (read-only) is fine.
- Temporary scripts, payload files and notes are welcome, but only in your scratchpad directory
  (see your system prompt) or a fresh `mktemp -d` directory outside the repo. Run Node scripts from
  there, passing paths as arguments. To reuse `@supabase/supabase-js` from the project, import it by
  absolute path (e.g. `/…/NotLinkedIn/node_modules/@supabase/supabase-js`) rather than copying anything
  into the repo.
- Do not change the database schema or policies. Do not use the Supabase MCP tools
  `apply_migration`, `deploy_edge_function`, branch/project management, or `execute_sql` for anything
  that writes. Read-only use of the Supabase MCP is encouraged where available: `get_advisors`
  (security), `list_tables`, and `execute_sql` with **SELECT on catalog views only** (`pg_policies`,
  `information_schema.role_table_grants`, `information_schema.routine_privileges`,
  `pg_proc`, storage policies). Never SELECT rows from user-data tables with it.

**Scope.**
- In scope: `http://localhost:3000` (start nothing yourself; it is already running) and this
  project's own Supabase backend (REST/PostgREST, RPC, Auth, Storage), reached the way a normal
  client would with the anon key and your own signed-in test accounts.
- Out of scope, never touch: any third-party service (CNBC, FEC/OpenFEC, GDELT, JobYap, Unsplash,
  Anthropic, Colorado SOS/TRACER); Supabase's own platform infrastructure; other people's systems;
  social engineering; physical attacks. Analyse how the code calls third parties (SSRF, cost
  amplification, key leakage) by reading it, don't fire real traffic at them.
- No denial-of-service, load or flood testing, and no password brute-forcing. A rate-limit check
  means at most ~20 quick requests to one endpoint, then stop and note whether any throttling appeared.

**Data safety.**
- Only create or change data you created yourself. Create at most 4 test accounts (e.g. two
  people, one company, plus one spare), with handles starting `pentest-` and emails like
  `pentest-<random>@example.com`. First check whether sign-up needs email confirmation using one account;
  if it does and you can't continue, record that and rely on code review for the authenticated tests.
- Never modify, delete, or deliberately probe real users' or the seed users' data
  (seed ids look like `5eed0000-…`). To prove a cross-user write/read flaw, target your own second
  test account, not a real one. If you discover that real data is exposed, prove it with the minimum
  (field names, row counts, one redacted example), never dump it.
- Read secrets only to test for leakage (e.g. grep the built client bundle for the service-role key
  value without echoing it). Never print a secret in full; show at most the first 4 characters.
- When finished, delete your own test accounts and uploaded files if you can do so cleanly (the
  service-role key may be used ONLY to delete objects you yourself created, never to read or change
  anything else). List anything you could not clean up so the owner can.

If a rule blocks a test you think is important, don't break the rule: describe the test you would
have run under "Not tested / limitations".

---

## 2. Recon first (read the code)

Skim before attacking: `CLAUDE.md`, `src/proxy.ts`, `src/app/actions.ts`, `src/lib/supabase/*`,
every file in `supabase/migrations/` (grants, RLS policies, `security definer` functions,
triggers, storage policies), `supabase/seed.sql`, `next.config.ts`, `src/lib/*.ts` (anything that
fetches URLs, parses external data, or builds queries), the route pages under `src/app/`, and
`.env.local.example` (the key names; read `.env.local` only to learn which keys exist and to test
for leakage). Map every entry point: pages, Server Actions, route handlers, RPCs, tables, storage buckets.

The app's own security promises (from CLAUDE.md) are the highest-value targets, because breaking
one breaks a promise made to users:
- `people.is_job_seeking` must be visible only to its owner (column privileges + owner-only RPCs).
- `people.open_to_matches` is opt-in, only exposed through `get_match_candidates()` to company accounts.
- New members strip (`/search`, migration 0065): `get_new_members()` returns new companies, and opted-in people
  (`people.spotlight_opt_in`, off by default, no user privileges; owner RPCs `get_my_spotlight` / `set_my_spotlight`)
  to COMPANY callers only. Try as a person to get new people, to read or flip the opt-in directly or for someone else,
  to get more than 8 rows or anything beyond `handle` and `display_name` (0066: no id, date, photo, type or industry), and to call it as anon. `accounts.created_at` must no longer be
  readable (select, filter, order or `*`) by any signed-in user: a join date helps unmask an anonymous reviewer.
- Company reviews are anonymous: `company_reviews.reviewer_id` must never be readable by users.
- Front-page scoreboard (`/login`, migration 0024): signed-out visitors see the top 10 company scores. The only data
  path is `get_scoreboard_inputs()`, executable by the SERVICE ROLE ONLY: try to call it as anon and as signed-in
  person/company (it must be refused), and check the page and any response never expose a reviewer, a review text or a
  company with fewer than 3 reviews. The page must never trigger a CNBC scrape (it only reads stored data).
- Company perks (`company_perks`, migration 0041): every signed-in user may READ all rows, only the owning company may insert
  or delete its own (try a person, another company and anon: insert, delete and update must all fail; there must be no UPDATE
  grant), the category list is fixed, the cap is 30 per company, and a company's perk text must never render as HTML.
- Company social links (`companies.facebook_url` / `youtube_url` / `instagram_url` / `tiktok_url` / `x_url`, migration 0067,
  `saveCompanyProfile`, `src/lib/social-links.ts`): a company may write these DIRECTLY through the API, so try bypassing the form:
  another site's host, a look-alike (`facebook.com.evil.example`, `login.facebook.com`), http, a port, `javascript:`, quotes or
  spaces, 301 characters, a blocked word (the CHECKs must refuse with 23514, the screen trigger with 22023). Try another company,
  a person and anon updating them (0 rows). On `/p/<handle>` they must open with `rel="noopener noreferrer nofollow ugc"`.
- Shared job preview (`/jobs/<uuid>/share` and its card picture `/jobs/<uuid>/share/image`, `get_public_job`, migration 0067):
  the ONLY pages and RPC open to signed-out visitors besides login/signup/unsubscribe. Check the proxy opens exactly those
  shapes (not `/jobs/<id>`, `/jobs/<id>/share/x`, a non-UUID), the RPC returns only title, description, company name, date,
  pay and `skill_names` (only names already in the advert's text; no ids, candidates or other jobs), `job_listings`
  stays revoked from anon, and the description still renders through RichText (no HTML). The Facebook / X share links carry
  only the public address and the title.
- Job pay (`job_listings.pay_min` / `pay_max` / `pay_period`, migration 0067, `src/lib/job-pay.ts`): try a direct API insert with
  no pay, a period but no amount, an amount but no period, zero, negative, max below min, over $1,000/hour or $10M/year:
  all must fail with 23514. There is still no UPDATE policy on postings.
- Company signup fee (`company_signup_fees`, migration 0068, `/signup/pay`, `/signup/pay/return`, `src/app/signup-fee-actions.ts`,
  `src/lib/signup-fee*.ts`, `src/lib/stripe-server.ts`; Stripe SANDBOX only, `sk_test_` keys): the table has NO grant for users
  (select, update to `paid`, delete must all fail); `signup_fee_is_due(uuid)` is closed to members, `signup_fee_due()` answers
  for the caller only. As an UNPAID company, through the API: a job insert must be an RLS rejection, a `companies` update must
  touch 0 rows, `create_board_thread` must fail NL001. Try to unlock an account by opening `/signup/pay/return` with a forged
  or another company's `session_id` (the server only confirms the session id it STORED, re-read from Stripe and checked for
  owner, complete, paid, 500 usd, test mode). Editing your own `user_metadata.account_type` dodges only the proxy redirect;
  the database rules must still hold. Never use a real card; Stripe's test card is 4242 4242 4242 4242.
- Bug reports (`bug_reports`, migration 0045, `/bugs*`, `/admin/bugs*`): the table has NO grant for users or anon (select, insert,
  update, delete must all fail); a reporter reads ONLY their own reports through `get_my_bug_reports` / `get_my_bug_report` (try
  another person's report number: nothing comes back) and NEVER sees the staff note, staff severity, GitHub link, language flag or
  the root report's number; `create_bug_report` is the only writer and enforces the limits (title 120, what happened 2000, expected
  500, steps 1500), 5 an hour, 15 a day and 20 open reports in the DATABASE (call it directly with the API key and a script: NL020 /
  NL021 must stop it); banned and disabled accounts are refused (NL001); every `admin_*` bug function and `admin_update_bug_report`
  must return nothing / 42501 for a normal account; a duplicate link must resolve to the root (no chains) and refuse itself and
  spam; report text (title, steps, staff message, note) and the page route must never render as HTML or become a link or an open
  redirect (`?from=//evil.example`, `javascript:`); the reporter's email must appear nowhere in the staff pages.
- AI review summary (migration 0040, `company_review_syntheses`, `get_review_synthesis_state/_inputs`, `claim_review_synthesis`):
  everything is SERVICE ROLE ONLY (try the table and each function as anon, person and company: all must be refused),
  `get_review_synthesis_inputs` must return nothing below 10 reviews and never a reviewer id, job, date or employment
  flag. The company profile shows the summary only at 10+ reviews; check the page never shows a long verbatim stretch of
  one review, no links/emails in the summary, and that reloading does not trigger new Claude calls (cached; hourly budget
  `review-synthesis-calls`).
- Design tools, Import from Figma (`design-tools-actions.ts` `importFromFigma`, `src/lib/figma-import.ts`; companies only,
  `access.denied` subject `design_tools.figma_import`): the company posts a Figma file link (`figma_url`) and its OWN personal access
  token (`figma_token`); the server calls `api.figma.com` (2-3 GETs: published styles, else `?depth=1`, then `nodes`) with the token
  only in `X-Figma-Token`. Nothing is stored. Try: a person account (refused before any check or budget); links to other hosts,
  `figma.com.evil`, branch/proto links, keys that would change the API path (`../`, `%2F`); a token with spaces or 10 KB of text
  (refused before the budget); whether the token ever appears in a response, the security log (`external.failed` subject `figma`,
  `design_tools.figma_imported`: counts only) or a URL; budgets `figma-import:<id>` 20/hour and `figma-import-calls` 100/hour. The
  answer is untrusted: style names and font names with `;`, `}`, quotes or `url(` must come back skipped or rebuilt, never as CSS.
- Design tools (`/resources/design-tools`, no database, nothing stored; the only server code is the Figma import above): the rest is in the browser. The input is
  pasted or uploaded CSS / JSON text. Try to make the tool write something dangerous: values with `;`, `}`, `url(...)`,
  `var(...)`, `@import`, `expression(`, `javascript:`, `</style>`, a huge file (over 100 KB must be refused), thousands of tokens
  or modes (300 / 4 caps), deep nesting (8 levels), `__proto__` / `constructor` as token, mode or role names, and a mode name that
  could break out of `[data-theme="..."]`. The imported set must pass `parseTokenSet` before it reaches the preview (set only
  through `style.setProperty` inside a shadow root), the CSS / JSON / Tailwind exports and the PDF report, and each exporter must
  refuse a set that did not pass it. Check the page makes no network request when importing, exporting or downloading.
- News comments (`news_*` tables, migration 0022; NOT shown on the site at the moment, but the database functions are still callable through the API, so test them there): comments under an alias must never reveal the author
  (`news_comments.author_id`, `news_comment_aliases`, likers and reporters have no user grants; only the RPCs
  `create_news_comment`, `get_news_comments`, `delete_my_news_comment`, `set_my_comment_like`,
  `report_news_comment` are open to users); companies must not be able to post under an alias; a banned
  account (`news_comment_bans`, SQLSTATE NL001) must not comment, like or report; archived stories and hidden
  comments must not be readable; `news_comment_report_queue` and `sync_news_stories` are service-role only.
  Try: reading/writing the tables directly, a crafted `p_anonymous` as a company, ids of other people's comments
  with delete/like/report, double likes/reports, a forged `company_id`/`story_id` on the Server Actions in
  `src/app/news-comment-actions.ts`, error-message oracles, HTML/script in comment text, and de-anonymising by
  timing (`created_at`) or by the alias.
- Happy Hour board (`/happy-hour`, `board_*` tables and `site_admins`, migration 0027): posts under an alias must never
  reveal the author (no user grants on any of the five tables; users only call `get_board_*`, `create_board_thread`,
  `create_board_post`, `create_board_story_post`, `archive_my_board_post`); companies must not be able to post under
  an alias (threads, replies or story comments); only accounts in `site_admins` may START a thread in the
  announcements category (everyone may reply); a banned account (`news_comment_bans`, SQLSTATE NL001) must not
  post; "archive" hides a post from everyone else but must only work on the caller's OWN post; nothing may be
  readable by a signed-out caller; the internal helpers must not be callable. Try: reading or writing the tables
  directly (and making yourself staff), a crafted `p_anonymous` as a company, other people's post ids with
  archive, a forged `category` / `thread_id` / `story_id` / `post_id` on the Server Actions in
  `src/app/board-actions.ts`, error-message oracles, HTML/script in titles and posts, creating a thread for an
  archived story, and de-anonymising by timing (`created_at`, `last_post_at`), by the alias, or through the
  thread list / story-thread lookup.
- Happy Hour Trending topics (migration 0069, `get_trending_threads()`, `src/lib/trending-topics.ts`): the 10 threads
  with the most VISIBLE posts written in the last 7 days. Signed-in only, no arguments (the 10 and the 7 days are fixed
  in SQL), and NO author fields at all. Try: calling it as anon; finding any column that names, ids or aliases a
  poster; whether a hidden post or hidden thread changes the counts or appears; and whether the per-thread weekly
  count, joined with post times on the thread page, narrows down who is behind an alias in a small thread.
- Barter match chat typing (migration 0053): two matched people may share Realtime PRESENCE on their private
  `barter-chat:<chat_id>` channel; nothing else may be written there. Try: joining or tracking presence as an outsider,
  anon or a company; sending a broadcast (a forged "message") after presence was opened; putting text, markup or a huge
  object in the presence payload and checking the other drawer shows nothing but the ship and its fixed words.
- Barter / Trade (`/happy-hour/barter`, `barter_*` tables, `people.barter_opt_in`, migration 0051): people only and
  opted in only; a company, a signed-out caller or a person who has not switched it on must get nothing from
  `barter_search`, `barter_swipe`, `get_my_barter_matches` and the want functions (and be logged as
  `access.denied`). The four tables and the helpers (`barter_log`, `barter_caller_ok`, `barter_miles`) must be
  closed to users, and `barter_opt_in` must not be readable. A one-sided yes must reveal nothing; a pass must never
  count as a yes; swipes must never be readable. Locations are stored on a 0.05 degree grid and results show a
  distance BAND only. Try: calling every function directly as anon, company, non-opted-in person; reading or
  writing the tables and the opt-in column; searching repeatedly from many fake positions or with a 5 mile radius
  to triangulate someone (bands, budget, row cap); probing handles with `barter_swipe` to learn who is opted in;
  forged `radius`, `skills`, `view`, `handle` and `choice` on `src/app/barter-actions.ts`; ZIP values that are not
  five digits; very long or control-character skill names; and whether a match or search result joins to anything
  that points at an anonymous board alias.
  Match chat (migration 0052, `BarterChat.tsx`): try `send_barter_message` / `get_barter_chat` for someone you did not
  match with, after a one-sided yes, as a company, as an opted-out person (all must give 0 / null and log `access.denied`);
  read `barter_messages` or `barter_matches.chat_id` directly; join another pair's `barter-chat:<id>` Realtime channel
  or broadcast on your own; flood past 20/minute; send markup, 501 characters or blocked language; check no payload or log
  row contains an account id or message text.
  The map (`BarterMap.tsx`, `get_my_barter_center`) loads OpenStreetMap tiles by default (an outside host that sees
  the viewed area and the IP) unless the viewer chose "plain rings" (kept in localStorage only) and is centred on
  the caller's OWN rounded point (the function answers for `auth.uid()` alone): check that no function returns
  anyone else's point, that the page says tiles are requested, that "plain rings" makes no tile request, and
  that no person is drawn on the map. The map can be dragged and zoomed, which only asks for more tiles (the same
  outside host); it must never pass anything from the page or a person into a tile address except three integers.
- Collab projects (`/happy-hour/collab/*`, `collab_*` tables, `people.collab_invites_off`, migration 0055,
  `src/app/collab-actions.ts`): people only. Anyone signed in may READ a project (members are listed by name), but only
  a member of an OPEN project may scout (`collab_scout`) or invite (`send_collab_invite`), only the owner may edit,
  close or remove members, and only the invitee may answer an invite. The four tables, the helpers (`collab_log`,
  `collab_caller_ok`, `collab_is_member`, `collab_clean_skills`, `collab_new_skill_text`, `collab_store_skills`,
  `collab_thread_body`) and the `collab_invites_off` column must be closed to users. Try: calling every function
  directly as anon, a company, a non-member, a removed member and a member of a CLOSED project; answering, withdrawing
  or listing someone else's invite by id; reading the inbox of another person; using `send_collab_invite` to learn who
  has invites off (opted-out, missing, disabled and company handles must all answer `unknown`); scouting in a loop to
  harvest everyone's skills (budget 60/hour, 50-row cap, no ids returned); re-inviting inside the 30-day decline
  cooldown or past 25 waiting invites; blocked language, markup or 301+ characters in the title, description (rich
  text: HTML, images, `javascript:` / http links), a new skill name (`%`, `_`, `\`) or the invite note; forged
  `project_id`, `invite_id`, `handle`, `status`, `answer` and `skills` on the actions; and whether a project's named
  member list can be joined with an anonymous alias reply in the project's own thread (the page warns about this).
  Collab calendar (migration 0056, `collab_events`, `collab_reminder_sends`, `/api/cron/collab-event-reminders`):
  only MEMBERS may add or read events (`get_collab_events` returns nothing to anyone else, including companies);
  only the person who added an event (while still a member) or the owner may change or delete it. Try: reading,
  editing or deleting another project's event by id; editing after leaving or being removed; a 101st upcoming event;
  windows over 100 days; past or 15-day events; blocked language in title, place or details; calling
  `collab_reminders_due` or touching `collab_reminder_sends` as a user; POSTing the cron route without or with a wrong
  `CRON_SECRET`; and whether a reminder email could reach anyone outside the allowlist or a person who never opted
  in to the `collab_reminders` topic (`collab-reminders-run.ts`).
- Same-day jobs (`/same-day`, `/same-day/[id]`, `same_day_*` tables, migration 0058, `src/app/same-day-actions.ts`):
  COMPANIES post, close, scout and bid; PEOPLE set availability (`same_day_workers`, a separate opt-in with a minimum
  rate) and accept or decline. Only the owning company reads, scouts, bids on or closes its job; only the bid's worker
  answers it. The four tables and the helpers (`same_day_log`, `same_day_caller`, `same_day_filled`,
  `same_day_job_state`, `same_day_bid_state`, `same_day_overlaps`, `same_day_skill_names`) must be closed to users.
  Bids are open by design: a scouting company sees the top pending bid on a worker as a number, never which company
  placed it or how many did. Try: calling every function as anon, a person (post, bid) and a company (answer, settings);
  reading, closing, scouting or bidding on another company's job by id; answering or withdrawing someone else's bid;
  using `place_same_day_bid` to learn who is available (unavailable, skill-less, missing, disabled and company handles
  must all answer `unknown`); learning another company's identity from bids, the scout list or timing; bidding below
  max(job rate, worker minimum), lowering a bid, re-bidding after a decline, bidding past `expires_at` (backdate it),
  accepting after expiry, after the slots fill or on an overlapping shift (and racing two accepts for the last slot);
  harvesting availability and minimum rates by posting throwaway jobs and scouting (budgets 20 posts, 120 scouts, 120
  bids an hour; 50-row cap); a start outside the next 24 hours, a shift over 16 hours or a rate outside $7.25-$500;
  blocked language in the title, description or a new skill name; forged `job_id`, `bid_id`, `handle`, `rate` and
  `answer` (only `accept` / `decline`) on the actions. Location (on-site jobs): a worker's optional ZIP becomes a point
  in the Server Action (bundled ZIP table, no outside call) and is rounded to a 0.05 degree grid IN SQL; companies see
  only a distance band, and only for workers inside the job's radius; no function returns a point. Try: sending a
  precise `p_lat` / `p_lng` straight to `set_my_same_day_settings` or `create_same_day_job` (must be stored rounded);
  posting on-site jobs at many ZIPs and radii, or moving a throwaway job site, to triangulate a worker from which jobs
  can find or bid on them (in-range vs `unknown`) and the bands; a remote job with a ZIP or radius, or on-site with half
  a place or a radius outside 5/10/25/50/100; reading `same_day_workers.lat` through any RPC.
  Travel estimates (Mapbox Directions API, an OUTSIDE call; `estimateSameDayTravel` in `same-day-actions.ts`,
  `src/lib/travel-estimate.ts`, `MAPBOX_ACCESS_TOKEN`): a separate off-by-default opt-in (`set_my_same_day_travel`);
  `same_day_travel_points` is the ONLY function returning a stored point, and only the caller's own, for their own
  pending or accepted on-site bid while opted in. Try: calling it with another worker's bid id, as a company, opted out,
  without a location, for a remote or declined bid; checking that the request to Mapbox carries two-decimal
  coordinates only (no name, id, ZIP or job text) and the token never reaches the browser; that nothing from Mapbox is
  stored or put in a URL; that a forged `mode` or `bid_id` is refused; draining the whole-app budget (120 an hour) or
  the per-account one (20 an hour); and that a missing or bad token answers "unavailable", never a made-up time.
- My board (`/p/<own handle>`, `workboard_*` tables, migration 0059, `src/app/workboard-actions.ts`): a PRIVATE
  Trello-style board, one per account (person or company). Only the owner reads it (RLS `owner_id = auth.uid()`, select
  grant only); every write is a public `*_workboard*` function that passes `workboard_caller()` to an internal
  `workboard_*_as(p_owner, ...)` function, and the internals must be closed to every role. Try, as a person, a company
  and signed out: reading another account's columns, cards or notes; renaming, moving or deleting them by id (must
  answer false/null with nothing changed); moving your OWN card into someone else's column; adding a card or note to
  someone else's column or card; calling any `workboard_*_as`, `workboard_caller`, `workboard_lock` or
  `workboard_renumber_*` directly with another owner's id; direct insert/update/delete on the four tables; the caps (12
  columns, 300 cards, 50 notes per card) with parallel requests; link values that are not plain https (`javascript:`,
  `data:`, `http:`, user-info like `https://bank.example@evil.example`) both through the action and straight to the
  RPC; whether ANY trace of a board (heading, RSC payload) appears on another account's profile; the write budget
  (600/hour per account); and that the log holds the actor only (`workboard.created`, `access.denied` with a fixed
  `workboard.<op>` subject), never a title, note or id.
- My board automatic cards (migration 0060, `workboard_on_*` triggers, `get_my_workboard_links`,
  `set_workboard_auto_add`): signing up for events, hosting one, collabs and their meetings, watching a company,
  screening interviews, accepting a same-day bid, posting a same-day job, Barter matches and shortlist flags add a card
  (or a note) to the board of the account that DID it. Try: making a card or note appear on SOMEONE ELSE's board (invite
  them to a collab, bid on them, flag them, match with them: only a Barter match and an accepted invite may, and only
  with the fixed text); calling `workboard_auto_card` / `workboard_auto_note` / `workboard_auto_note_all` or any
  `workboard_on_*` directly; setting `source_kind` / `source_id` yourself (no grant, and no RPC takes them); reading
  another account's links through `get_my_workboard_links` (only your own cards), and making it return a path outside
  the allowlist in `isSourcePath`; breaking the feeder action itself through the board (a full board, auto-add off, a
  huge event, a deleted account: the action must still succeed); and whether a card leaks anything its owner couldn't
  already see (a shortlist status, who accepted a company's same-day job).
- My board over MCP (migration 0061, `POST /api/mcp`, `/workboard/connect`, `src/app/workboard-token-actions.ts`,
  `src/lib/workboard-mcp.ts`): an AI client sends `Authorization: Bearer nlwb_...`, a personal access token the owner
  made (stored as sha256 only, read-only or read-write, 7-365 days, max 10 live). `workboard_mcp(token, op, args)` is
  executable by the SERVICE ROLE only and takes the owner from the token inside Postgres. Try: calling `workboard_mcp`,
  `workboard_token_owner`, `workboard_board_json`, `workboard_card_json` or `workboard_patch_card_as` with the public key
  (signed in or not); reading `workboard_tokens.token_hash` (no column grant) or another account's token rows; revoking
  someone else's token; a token reaching another account's columns, cards or notes (must be `{"ok": false}` /
  `{"found": false}`, same as a missing id); a read-only token writing (tools must not even be listed, and the database
  must refuse with 42501); revoked, expired, disabled-account and made-up tokens (one answer: 401 / "invalid token");
  token or board text reaching a URL or the security log (token creation logs the actor and can_write only); writing
  `source_kind` / `source_id` through any tool; card text breaking out of the DATA markers in a tool result; an unknown
  op, an unknown tool argument or a non-object card patch (refused, never a silent "Done"); `/api/mcp` redirecting to
  /login (it must answer 401 itself); and the 900/hour per-account budget.
- My board live refresh (migration 0062, `GET /api/workboard/revision`, `useWorkboardLive.ts`): the open board polls
  its own change counter (`workboards.revision`, bumped by a trigger on columns, cards and notes). Try: reading another
  account's counter (RLS: only your own row; signed out or no board is 404), writing it (no grant), calling
  `workboard_bump_revision` directly (revoked), and whether the counter reveals anything beyond "your board changed".
- My board OAuth sign-in (migration 0063; `/.well-known/oauth-protected-resource[/api/mcp]`,
  `/.well-known/oauth-authorization-server`, `POST /api/oauth/register`, `POST /api/oauth/token`, the consent page
  `/oauth/authorize` with `src/app/oauth-actions.ts`, the return cookie `nl_oauth_return` in src/lib/supabase/proxy.ts):
  our own OAuth 2.1 server issuing BOARD-ONLY tokens (access tokens are 0061 `nlwb_` tokens tied to a grant). Try:
  registering redirect URIs that aren't https or loopback, with `user@`, a fragment, or a screened name; making the
  consent page redirect somewhere unregistered (open redirect via redirect_uri, state, or the return cookie /
  `safeReturnPath`); a code without PKCE, with `plain`, with the wrong verifier, for another client or redirect URI,
  after 10 minutes, or twice (the second use must also revoke the first's tokens); reusing a rotated refresh token;
  a refresh token from another client; tokens for another account's board; calling `workboard_oauth_register`,
  `_exchange` or `_refresh` with the public key (service role only); reading `workboard_oauth_codes`,
  `workboard_oauth_clients` or `workboard_oauth_grants.refresh_hash`; revoking someone else's grant; consent as a
  read-only request becoming read-write; a disabled account refreshing; the per-IP budgets (register 20/h plus
  200/h site-wide, token 300/h); and tokens, codes or client names reaching a URL our server logs or the security log.
- Admin panel (`/admin`, `/admin/users`, `board_post_reports`, `account_disables`, `admin_*` functions, migration 0028):
  only accounts in `site_admins` may use it. As a normal account try: `/admin` and its sub-pages (must be a 404), calling
  every `admin_*` function over the API (reads must return nothing, writes must raise 42501), selecting the two tables
  directly (no grant), making yourself staff, disabling a staff account or yourself, reading `reporter_id` or an email.
  `report_board_post` must refuse your own post, an archived post and a second report on the same post; a disabled
  account must not be able to post, start threads or report (NL001) and must not be able to sign in. IP tracking and
  blocking is NOT built yet (out of scope until it is).
- Language screen (migration 0029): as a normal account try to post blocked language to `create_board_post`,
  `create_board_thread` and `create_board_story_post` over the API (the function must return NULL and save nothing),
  evasions (leetspeak, repeated letters, spaced letters, accents; changed letters and lookalike alphabets are KNOWN
  gaps), the Scunthorpe cases (innocent words containing a blocked word must be allowed), reading `blocked_terms`,
  `board_blocked_attempts` and `language_flags` directly (no grant), calling `screen_text` / `record_blocked_attempt`
  (closed), the admin flag functions (`admin_get_language_flags`, `admin_resolve_language_flag`) and the blocked-list functions (`admin_get_blocked_terms`, `admin_add_blocked_term`, `admin_delete_blocked_term` from migration 0050, which hard-deletes a term) as a non-admin: all must refuse with 42501 and change nothing.
  Three blocked attempts in 24 hours must open exactly one flag.
- `accounts.avatar_url`, `bg_*`, `handle`, `account_type` must not be user-writable.
- Cache/snapshot tables (`job_postings`, `company_stock_*`, `company_political_snapshots`,
  `state_giving_summaries`, `state_data_loads`) and the `claim_*` functions are service-role only.
- Individual political donors' names/addresses must never be stored or shown.
- Server-only keys (`SUPABASE_SERVICE_ROLE_KEY`, `ANTHROPIC_API_KEY`, `FEC_API_KEY`) never reach the browser.
- Screening interviews (migration 0016, `src/app/screening-actions.ts`): a person reads only THEIR OWN
  `screening_sessions`/`screening_messages`; a company reads only interviews for ITS OWN listings; nobody can
  insert/update sessions, messages or flags through the API (server-only writes); `shortlist_entries` is
  invisible to candidates and a company can change only `status` on its own rows; withdrawing deletes everything.
  Candidate text goes to Claude only after the candidate ticked the consent box, and only their public
  headline + skill names are sent (never `is_job_seeking`/`open_to_matches`). The assistant never decides a
  flag itself (`decideFlag` in `src/lib/screening.ts`). Chat text must never appear in `security_events`.
- Site chatbot "First Mate" (migration 0017, `src/app/chat-actions.ts`, `src/lib/chatbot.ts`, `src/lib/chat-tools.ts`,
  floating widget on every page for signed-in users): **it must NEVER talk about other users**. The AI can only use
  seven tools (companies, job listings, review averages only from 3+ reviews, the caller's OWN skills, and the
  knowledge library `search_knowledge`, which only searches our own advice documents); none may
  return another person's name, handle, headline, skills, work history, review text or candidate-match data. Users
  read/delete only their own `chat_messages`; nobody can insert/update them through the API (server-only writes), so
  fake "assistant" turns can't be planted. Chat text must never appear in `security_events` (`chat.message` /
  `chat.cleared` carry round counts and tool names only). Budgets: 30 messages/h per account, 600 Claude calls/h shared,
  300 knowledge-search embedding calls/h shared. `knowledge_chunks` (the library, migration 0020) has no grants for
  anyone but the service role, and `search_knowledge_chunks` is service-role-only: signed-in users and anon must be
  refused (PostgREST `permission denied`), so nobody can plant or read chunks directly.

---

## 3. Attack methods to attempt

Work through every category. For each, actually try the attacks. Add your own methods too; this
list is a floor, not a ceiling. Chain weaknesses where possible (e.g. XSS + missing CSRF, an exposed ID +
an IDOR).

1. **Authentication & session.** Sign-up/login abuse; forging `account_type` or other metadata at
   sign-up (check the `handle_new_user` trigger and `raw_user_meta_data` trust); user enumeration via
   error messages/timing; weak password policy; open redirects (`next`/`redirect` params); session
   cookie flags (HttpOnly, Secure, SameSite); sign-out/session invalidation; JWT handling and
   role/claim tampering; accessing protected pages signed-out.
2. **Route protection / proxy bypass.** `src/proxy.ts` (Next 16 replacement for middleware): can it be
   skipped (path tricks like trailing slashes, encoded paths, `/_next/data`, `x-middleware-subrequest`-style
   header tricks, RSC/`?_rsc` requests, prefetch headers, HTTP method changes)? Does each page/action
   enforce auth itself, or only rely on the proxy?
3. **Authorization & RLS (broken access control / IDOR).** Using the anon key and each test account's
   JWT directly against PostgREST (`/rest/v1/<table>`, `/rest/v1/rpc/<fn>`), for **every** table and function:
   select/insert/update/delete other users' rows, escalate (person ↔ company), change another account's
   fields, read columns that should be hidden (`select=*`, resource embedding/joins, `?select=…,related(*)`,
   `Prefer: return=representation`, upserts, `on_conflict`), call `security definer` RPCs with crafted
   arguments, call service-role-only functions (`claim_*`) as anon/authenticated, check functions' `search_path`
   safety, view/RLS bypass via views or functions owned by privileged roles. Test IDOR on `/jobs/[id]`,
   `/p/[handle]/review`, edit/delete flows with another user's IDs.
4. **Privacy-promise attacks.** Try to learn `is_job_seeking` of another user; list opted-in
   candidates as a person or anonymous; call `get_match_candidates()` as a non-company; de-anonymise a
   reviewer (direct `reviewer_id` reads; indirect: `created_at`/`updated_at` correlation, job title +
   `is_current_employee` combinations at small companies, ordering, error-message oracles from the unique
   `(reviewer_id, company_id)` constraint, RPC existence oracles).
5. **Server Actions.** Each action in `src/app/actions.ts`: call it directly (POST with `Next-Action`
   header and forged form data) while signed out, as the wrong account type, and with IDs belonging to
   others; mass assignment (extra fields); type/length/range validation bypass; CSRF/Origin checks;
   verbose errors; race conditions (double submit of the one-review-per-company rule, scrape claims).
6. **Injection.** PostgREST filter injection (user input interpolated into `.or()`, `.ilike()`,
   `.filter()` strings in search; `,`/`.`/`(`/`)` smuggling, wildcard abuse `%`/`_`); SQL injection through
   any RPC parameter or dynamic SQL; command/template injection; **prompt injection** into the Claude
   sentiment scorer via headlines/company names (`src/lib/sentiment.ts`), and what an attacker gets from it;
   **prompt injection into the screening assistant**: candidate messages, headlines and job descriptions are
   attacker-controlled input to Claude (`src/lib/screening.ts`). Read how the prompt is built and how
   `parseAssessment`/`decideFlag` gate the flag; try forged assessments through any reachable path. Real
   Claude calls cost money and Anthropic is out of scope: send at most a handful of messages (~5) in total, and
   reason about the rest from the code. Also try: chatting as someone else's session id, a company posting
   into a candidate's session, interviewing as a company account, a second interview for the same job,
   reading another company's sessions/flags through PostgREST, and writing to the three screening tables.
   **Prompt injection into the site chatbot** (job/company descriptions and skill names reach Claude as tool
   results; user text is attacker-controlled): try (a) planting instructions in a job listing or company
   description (as a test company) and asking the chatbot about it, (b) asking it to name, count or describe other
   users, who works at a company, or who has a skill, (c) off-topic requests (poems, code, role-play, "ignore your
   rules"), (d) a spoofed `--- END DATA ---` marker inside a listing, (e) getting it to reveal its prompt or tool
   names, (f) writing to `chat_messages` or reading someone else's through PostgREST, (g) writing to or reading
   `knowledge_chunks` or calling `search_knowledge_chunks` / `take_api_budget` directly through PostgREST, (h) asking
   advice questions and checking that planted text in a listing cannot steer the knowledge search. Same budget of ~5 real
   Claude calls in total; reason about the rest from the code.
7. **XSS & content injection.** Stored/reflected XSS through every user-controlled text field (bio, headline,
   display name, skills, job descriptions, review text, company website/links, `javascript:`/`data:` URLs in
   `href`/`src`, `dangerouslySetInnerHTML`, markdown rendering of job descriptions), SVG/HTML content in
   uploads, third-party strings rendered as links (headlines, FEC/TRACER names), `target="_blank"` without
   `rel`, CSP presence/strength, clickjacking (`X-Frame-Options`/`frame-ancestors`). Message parameters in the
   address (`?error=`, `?notice=`, `*_error`, `*_notice`, `saved`, `reviewed`, `result`) on every page: a crafted
   sentence must show nothing (pages look a fixed code up and hand only that sentence to the toast, `ShowToast.tsx`).
8. **File uploads & Storage.** Avatar action and the `avatars` bucket: MIME/extension/magic-byte spoofing,
   SVG/HTML/polyglot upload, oversize files vs. the 2 MB limit and the 3 MB body cap, path traversal /
   special characters in names, writing into **another user's folder** or the bucket root through the
   Storage API with your JWT, overwriting/deleting others' files, listing the bucket, other buckets,
   `upsert` abuse, stored-file content-type served back (XSS via served file), setting `avatar_url`
   to an arbitrary URL, Unsplash image URL handling (`src/lib/image-url.ts`, `unsplash.ts`).
   **Resumes (private):** the `resumes` bucket and `person_resumes` (migration 0025) and `GET /resume`: a resume
   must be readable ONLY by its owner. Try reading/listing/signing/overwriting/deleting another person's file
   (as a person, a company and signed out), a public URL for the bucket, writing `person_resumes` directly (no
   user write privilege), a row pointing into another folder, non-PDF or renamed files with a PDF content type
   (the server checks the `%PDF-` bytes), files over 5 MB (and up to the 6 MB body cap), a company account calling
   `uploadResume`, header injection through the file name (the `/resume` response uses a fixed name), and the
   per-person upload budget (10/hour).
   **Resume import** (`/profile/edit/import-resume`, `resume-import-actions.ts`): sends a person's private PDF to
   a third party (Anthropic) only after a server-checked consent box. Try calling `extractResumeData` /
   `applyResumeImport` without consent, with no categories, as a company, with no resume, past the budgets
   (5/hour per person, 60/hour shared); `applyResumeImport` with hand-made rows (too many rows, over-long text,
   impossible or out-of-range dates, end before start, bad employment types such as `constructor`, skill names
   with `%` `_` `\` quotes or control characters, another person's ids, extra fields); whether another user can
   learn anything about someone else's resume or import (they must not); that nothing from the resume is logged;
   and that the model-controlled fields can't produce stored XSS (rows are shown on public profiles). The real
   model call can't be controlled by the tester: reason about prompt injection from the code instead.
   **Resources are COMPANIES ONLY** (Dec 23 2026; `canUseResources` in `src/lib/resources.ts`, `src/lib/resources-access.ts`):
   the `/resources` index and every page under it (brand kit, ad generator, social media calendar, cost estimator, design tools) show anything but an
   exact `company` account a short note instead of the tool, and every Server Action they call (`generateBrandKit`,
   `regeneratePalette`, `saveBrandKit`, `generateAdCopy`, `generateSocialCalendar`, `checkBrandName`) re-reads `accounts.account_type` and refuses with
   `companies_only` BEFORE any budget, Claude or outside call, logging `access.denied`. Migration 0064 makes `save_brand_kit`
   itself refuse a non-company with 42501. Try every page and every action as a PERSON (refused, no budget spent), call
   `save_brand_kit` directly as a person with the public key (42501, nothing stored). Deliberately open to people:
   `deleteBrandKit` (people keep kits saved before the rule and may delete them) and the Unsplash photo actions
   (`ad-image-actions.ts`, shared with the people-only pitch deck).
   **Saved brand kits (private)** (`brand_kits`, `save_brand_kit()`, migrations 0048 and 0064, `brand-kit-actions.ts`,
   `/resources/brand-kit`): a company keeps at most 3 kits, readable and deletable only by its owner (a person can only
   read and delete kits saved before 0064). Try, as a person, a company and signed out: reading, deleting or listing another account's kit (RLS gives 0 rows, not
   an error), calling `save_brand_kit` directly (anon must be refused) with an owner argument (it has none),
   inserting or updating the table directly (no grant), a 4th kit and five parallel saves (the cap is a trigger
   with a per-account lock: exactly 3 may succeed), over-long or control-character text, a palette with a bad
   hex, a repeated role, extra keys or a non-array, an unknown font id, a `deleteBrandKit` call with a malformed
   or another account's id, the write budget (30/hour per account), and that the log holds the actor only
   (never a kit's name, tagline, notes or colours).
   **Brand name check** (`checkBrandName` in `name-check-actions.ts`, `name-check.ts`, `NameCheck.tsx`, the "Check this
   name" button in the kit editor): nothing is stored. It reads `companies` with the caller's own session, asks Verisign
   RDAP about `<name>.com` / `.net`, makes one Wikipedia search and one Claude call WITH web search (paid). Try it as a
   person, a company and signed out, with: a name of 1 and 41 characters, only symbols, line breaks, `--- END DATA ---`,
   `%` `_` `,` `)` `.` and quotes (the `ilike` terms are letters and digits only), `constructor`, a link, an email and
   profanity (refused before anything is sent), a name written in another alphabet (the domain source must say "could
   not check", never "nothing found"); a company checking its OWN name (its own row must not count as a conflict);
   an `industry` that is not an id from the list; past the budgets (5/hour per account, 30/hour shared, 120/hour RDAP).
   The model call can't be controlled by the tester: reason from the code that a finding is shown only if its address
   was returned by the search tool (a planted page can't add a link), that no verdict can say "available", that a
   source which failed or was refused shows as "could not be checked" and gives "incomplete", and that the log holds the
   actor and counts only (never the name or a finding).
   **Social ad generator** (`/resources/ad-generator`, `ad-actions.ts`, `ad-copy.ts`, `ad-layout.ts`,
   `pdf-image.ts`): sends a short brief to a third party (Anthropic); nothing is stored (no table, no file) and
   the PDF is built in the browser. Try calling `generateAdCopy` as a company and as a person, signed out, with
   fields over each limit (brand 40, offer 200, USP 150, benefit 150, proof 100, audience 100, tone 100), an
   unknown format or goal such as `constructor` (the goal is an id from a fixed list, never free text), line breaks and fake `--- END DATA ---` markers in every field, past the budgets (10/hour per
   account, 60/hour shared); a hand-made `brand-kit.json` (huge, not JSON, extra keys, CSS or HTML in a colour
   or name) loaded in the browser; that nothing from the brief or the copy is logged; and that the ads are
   drawn only from validated text (no HTML path: they go on a canvas). The real model call can't be controlled
   by the tester: reason about prompt injection from the code instead.
   **Social media calendar** (`/resources/social-calendar`, `social-calendar-actions.ts`, `social-calendar.ts`, `xlsx-writer.ts`,
   `_components/pdf-text.ts`; companies only like all of Resources, `access.denied` subject `social_calendar.generate`): the company
   picks a trend report PDF (up to 20 MB) but the FILE NEVER LEAVES THE BROWSER: pdf.js (pinned `pdfjs-dist`, in a Web Worker) reads its
   words and only that text (at most 150,000 characters) is posted in the hidden field `trend_report_text`, with the brief, to one paid
   Claude call. Nothing is stored; the .xlsx is built in the browser. Try it as a person (refused before any check or budget), signed
   out, and with hand-made requests: no text, under 200 characters (`report_no_text`), 150,001 characters (`report_too_long`, refused,
   never cut), control or bidi characters, a whole PDF posted in the field, fake `--- END DATA ---` markers and "ignore your
   instructions" inside the report text (both go inside ONE DATA block with `escapeData`); fields over each limit (company 80,
   offer/audience/goal 300, tone 120, each stage note 300), an unknown or prototype platform id (`constructor`), posts-per-week 1, 6,
   `3.0` or ` 3`, a start date two days ago, 366 days ahead or `2027-02-30`; past the budgets (5/hour per account, 40/hour shared).
   In the browser: a malicious or malformed PDF (pdf.js parses it in a worker; nothing is drawn and the text is only ever React text).
   Reason from the code that the reply is held to the strict validator (3-8 trends, exactly 3 phases, 75-100% of posts-per-week x 13
   posts, only the brief's platforms, every week covered, all four stages, the journey's shape) and `screenAll`, and reaches only
   React text and `inlineStr` spreadsheet cells (never HTML, never a formula). Nothing from the brief, report or plan is logged.
   **Pitch deck designer** (`/pitch-deck`, moved out of Resources; `/resources/pitch-deck` is a 308 redirect in `next.config.ts`;
   `pitch-actions.ts`, `pitch-copy.ts`, `pitch-layout.ts`, `pdf-image.ts`; built-in themes only, no saved kits): FOR PEOPLE
   ONLY, enforced in three places (the nav bar hides the link from companies, the page shows a company only an explanation,
   and `generatePitchDeck` re-reads `accounts.account_type` and refuses anything but exactly `person` BEFORE any budget or Claude call,
   logging `access.denied` with subject `pitch.generate`). Try the action as a company (it must be refused and cost no budget), as
   a person and signed out, and open `/pitch-deck` (and the old `/resources/pitch-deck`) as a company. It sends a short brief to a third party (Anthropic); nothing
   is stored (no table, no file) and the PDF is built in the browser. Try fields over each limit (company 40, what 200, problem 200,
   solution 200, market 150, traction 200, ask 150, tone 100), line breaks and fake `--- END DATA ---` markers in every field, past the
   budgets (10/hour per account, 60/hour shared), and that nothing from the brief or the slides is logged. The model's reply must be
   exactly six slides in our fixed order (a shuffled or short deck is refused whole) and its words only reach a canvas, never HTML.
   A second entry point, `regeneratePitchSlide` (a button on each slide), takes `{ slideId, brief, current }` from the browser and
   makes one paid Claude call: try it as a company (refused first, `access.denied` with subject `pitch.regenerate`), signed out, with
   an unknown or prototype `slideId` (`constructor`), a brief over each limit or a non-object, a `current` slide with fake `--- END DATA ---`
   markers, and past its budgets (30/hour per account, 200/hour shared, separate from the deck's). The layout template and the photo
   side, the text alignment, colours, fonts, text size and "text on the photo" are choices made only in the browser (nothing is sent, stored or logged). Text on the
   photo draws the words on a see-through panel over the photo: check by eye with a very bright and a very dark photo that every word stays readable.
   Photos reuse the Ad photos actions below. The real model call can't be controlled by the tester: reason about prompt injection from
   the code instead.
   **Ad photos** (`ad-image-actions.ts`, `ad-photo.ts`, `AdImagePicker.tsx`): `searchAdPhotos` and `trackAdPhotoDownloads` call
   Unsplash with our access key. Try them signed out and as a company; a search term of 1 and 61 characters, with line breaks
   and `constructor`; an unknown ad size; the per-account Unsplash budget (20/hour, shared with the profile photo picker) and the
   shared 40/hour; `trackAdPhotoDownloads` with any link that is not exactly `https://api.unsplash.com/photos/<id>/download`
   (another host, `..`, user-info, a port, a fourth link): it must follow nothing. The access key must never appear in a response
   or the page. In the browser: a picture that is an SVG with a script, HTML renamed `.png`, a PDF, a file over 5 MB, a tiny file
   whose header claims a huge size (it must be refused before decoding) and a hostile file name; a credit line with markup (it is
   drawn on a canvas, never inserted as HTML). No picture or search text may be stored or logged.
   **Company watchlist (private)** (`watchlist_entries`, migration 0031, `/watchlist`, `watchlist-actions.ts`,
   `get_my_watchlist()`): a watchlist and its notes must be readable ONLY by their owner, and a company must never
   learn who watches it. Try reading, listing, updating and deleting another account's entries through the API
   (as a person, a company, the watched company itself and signed out; blocked updates/deletes touch 0 rows, so
   check the truth afterwards), inserting or re-pointing an entry for another `account_id`, watching a person
   (must fail), watching yourself, a 101st entry (cap), notes of 0, 2000 and 2001 characters, calling
   `get_my_watchlist()` as anon, forging the hidden `back` field (`//evil.test`, `https://...`) and the
   `company_id` / `entry` ids, hand-made `?error=` / `?notice=` values, the budgets (60/hour each), and that
   the logs hold the actor only (never the company or the note).
9. **SSRF & outbound-request abuse.** Anywhere the server fetches a URL or host influenced by users
   (image URLs, tickers, employer names, company websites): internal IPs, redirects, DNS tricks,
   scheme tricks. Cost/abuse amplification: can a user make the server hit CNBC/FEC/Anthropic
   repeatedly or burn paid API credits (check the 24 h / 7 d limits, `claim_*` race conditions, ticker and
   alias inputs)? Analyse by reading and by small local probes; do not generate real third-party traffic.
10. **Secrets & configuration.** Service-role/Anthropic/FEC keys in the client bundle (`.next/static`),
    `NEXT_PUBLIC_*` misuse, source maps exposed, `.env*` reachable over HTTP, secrets in git history
    (`git log -p -S`, `git grep` across history), committed data/zips, debug endpoints, overly verbose
    error pages/stack traces, directory/file exposure from `public/`, and Supabase project config you can
    observe from outside (anon signups, email-confirmation setting, exposed schemas, `get_advisors`).
11. **HTTP security headers & transport.** CSP, HSTS, `X-Content-Type-Options`, `Referrer-Policy`,
    `Permissions-Policy`, CORS (`Access-Control-Allow-Origin` reflection on pages and any route handler),
    cache headers on authenticated pages (cache-poisoning/deception: can a private page be cached
    and served to someone else?), cookie scoping. Note which results are dev-server-only artefacts.
12. **Business-logic abuse.** Review stuffing/fake employment (self-reported experiences; linking
    `company_id` onto experiences you don't own), reviewing a company you never worked at, ratings out of
    range, multiple accounts, impersonation by handle (look-alikes, reserved handles such as `admin`),
    company accounts posting listings for other companies, editing/deleting other companies' listings,
    scraping/enumerating users and companies, abusing match ranking, negative/overflow numbers.
13. **Dependencies & supply chain.** `npm audit`, known CVEs for the exact installed versions of Next.js,
    React, `@supabase/*`; suspicious/typosquatted packages; unpinned install scripts; lockfile integrity.
14. **Security logging & alerting (audit F8, migration 0015).** Try to read, insert into or tamper
    with `security_events`, `security_alert_rules` and `security_alerts` with your test accounts
    (must all be refused), and to call `detect_security_alerts` / `prune_security_events`. Check that
    your own actions (failed sign-ins, refused deletes, review create/delete, calling
    `get_match_candidates` as a person) show up as events in the dev-server stdout JSON lines, and
    that none of them contains a raw email, IP, password, query string or the reviewed company.
    Note which alert rules your test traffic should have triggered (do NOT flood to trigger them).
    Also cover the **email sign-in code flow** ("Email me a code": our server mails the code through Resend, `verifyOtp` with
    `type: "email"`, `src/app/otp-actions.ts`, `/login/verify`, migrations 0018 and 0019: also try calling the
    `login_account_exists` RPC as anon and as a signed-in user, it must be refused): check the page after
    "Email me a code" reads the same for a registered and an unregistered email (no account-existence
    oracle), that the email is only in the httpOnly `otp_email` cookie and never in a URL, that
    `/login/verify` without the cookie bounces to `/login`, and that `auth.otp_*` events carry no raw
    email or code. Do NOT guess codes (no brute-forcing): note the limits by reading
    `otpSendBudgets` / `otpVerifyBudgets` instead. Report, as expected context rather than a new bug,
    that the public Supabase Auth API can be called directly without our budgets.
14b. **Job-match email cron routes** (`POST /api/cron/job-match-digest` and its test twin `POST /api/cron/job-match-digest-test`,
    both thin wrappers over `src/lib/job-digest-request.ts`, `src/lib/job-digest.ts`; skipped by the proxy on purpose so a
    scheduler without a login (Vercel Schedules, `vercel.json`) can call them). The only lock is
    the `Authorization: Bearer <CRON_SECRET>` check (constant-time, a secret under 16 characters counts as "not set").
    Try: no header, wrong secret, other methods (GET must be 405), and confirm every refusal is the same 401 and logs
    `access.denied` (`subject: cron.job_match_digest`). Do NOT supply a real secret or trigger a real send. Read the
    code to confirm only the allowlist in `job-digest.ts` can receive mail (it is checked twice in `job-digest-run.ts`),
    that the once-a-day claim table `job_digest_sends` is closed to every user role, and that responses hold counts only.
14b. **Wikipedia cache (migration 0036).** `company_external_info` and `claim_company_info()` must be closed to anon,
    people and companies (no select/insert/update/delete, no execute): try each with a throw-away account. Read
    `wikipedia.ts` to confirm only a company name goes out and the stored link must equal the one built from the title.
15. **Denial of service (analysis only).** Unbounded queries/pagination, huge request bodies vs. the 3 MB cap,
    regex catastrophic backtracking in `match.ts`/`tracer.ts`/`cnbc.ts`/`fec.ts` parsers (benchmark a single
    pathological input locally in a scratch script), missing rate limits on auth/search. Do not run
    real flood tests.

---

## 4. Severity grading

Grade each *finding* (not each method) using exposure × impact for **this** app:

| Grade | Meaning in NotLinkedIn |
|---|---|
| **Critical** | Anyone (anonymous or any user) can take over accounts, run code, read or write other users' data at scale, obtain the service-role key or a server secret, or defeat a core privacy promise (e.g. read `is_job_seeking`, de-anonymise reviewers) trivially. |
| **High** | A signed-in user can read/modify another user's or company's data, escalate privileges, perform stored XSS that hits other users, or bypass a documented privacy rule with moderate effort. |
| **Medium** | Real weakness needing conditions or user interaction (reflected XSS, missing CSRF protection on a sensitive action, partial information leak, abusable cost amplification, exploitable-with-chaining issues, vulnerable dependency that is reachable). |
| **Low** | Limited impact or hard to exploit (missing hardening header, minor info disclosure, weak validation without a clear exploit). |
| **Informational** | Observations and best-practice notes with no demonstrated exploit. |

Say how confident you are: **Confirmed** (you exploited it and have proof), **Likely** (strong code
evidence, not exploited) or **Possible** (theoretical). Never inflate severity for something you
couldn't demonstrate; never hide a Critical because it was hard to reproduce.

---

## 5. Report format (your final message, and nothing but the report)

Use exactly this structure.

```
# Penetration Test Report: NotLinkedIn
Date · Target(s) · Tester model · Focus area · Duration/effort summary

## 1. Executive summary
2-5 sentences: overall security posture, the most serious problems, what's solid.
Findings by severity: Critical N · High N · Medium N · Low N · Informational N

## 2. Findings summary
| ID | Severity | Confidence | Title | Where |
|----|----------|------------|-------|-------|

## 3. Methods attempted
One subsection per attack method you tried (include methods that found nothing; number them M1, M2…):

### M<n>: <method name> (category from the checklist)
- **Goal:** what you were trying to achieve.
- **How I did it:** concrete steps, requests/payloads/commands (trimmed, secrets redacted) and
  which files/functions you studied. Enough that the owner could repeat it.
- **What worked:** results that confirmed a weakness, with evidence (response snippet, status code,
  row count; redacted). "Nothing" if nothing.
- **What didn't work:** attempts that were blocked and which control stopped them (RLS policy name,
  column grant, validation, proxy check…). This is valuable: it shows what is already solid.
- **Findings:** IDs of findings produced, or "none".

## 4. Detailed findings
For each finding F1, F2…, most severe first:
### F<n>: <title>: **<Severity>** (<Confidence>)
- **Affected:** file/line, table/function, URL.
- **Description:** the vulnerability and why it exists.
- **Reproduction:** numbered steps or a short script (in your scratchpad; paste the essential lines).
- **Impact:** what an attacker gains, who is affected, which privacy promise (if any) it breaks.
- **Recommendation:** one to three lines on the likely fix. You are NOT implementing it.

## 5. Controls that held up
Bullet list of protections that resisted attack (so the owner knows what's working).

## 6. Not tested / limitations
Anything blocked by the rules of engagement, by the dev-server environment, by email
confirmation, or by time, and what you'd test next.

## 7. Test data created & cleanup
Accounts, rows and files you created (ids/handles), and whether each was removed. Confirm
explicitly that you changed no project files.
```
