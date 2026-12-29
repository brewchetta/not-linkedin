// How often our server is allowed to call paid or rate-limited outside services.
//
// WHY THIS EXISTS (security audit finding F6)
// Our caches stop us asking the SAME question twice (the same stock ticker twice in a
// day, the same industry photo twice). They do nothing about NEW questions:
// a company can keep changing its stock ticker or industry, and every new
// value costs a real request to CNBC, Unsplash or the (paid) Anthropic API. Free
// accounts are easy to create, so a few of them could use up a shared quota, get our
// server blocked, or run up a bill, and everybody else would lose those features.
//
// THE IDEA: a "budget" is a counter with a time window: "at most N uses per hour".
// Before an expensive call we ask for budget; if it is used up we skip the call and the
// page shows its normal "couldn't load, try later" state. There are two kinds:
//   - SHARED budgets: one counter for the whole app (protects a shared quota or bill).
//   - PER-ACCOUNT budgets: one counter per user/company (stops one account from using
//     up everything).
//
// This file is plain TypeScript with no framework imports (no `server-only`, no `@/`),
// like src/lib/cnbc.ts, so it can be unit-tested with `npm test`.
// The part that talks to the database is in src/lib/api-budget.ts.

// A budget: a name, how many uses are allowed, and how long the window is.
export type BudgetSpec = { key: string; limit: number; windowSeconds: number };

const HOUR = 3600;
const DAY = 86_400;

// ---------- Shared budgets (the whole app) ----------
// Every number is deliberately a bit BELOW the real limit of the service, to leave room
// for manual runs (e.g. `npm run scrape:cnbc`) and for the service counting differently.
// They are easy to change here; nothing in the database needs to change.
export const SHARED_BUDGETS = {
  // Live CNBC page downloads (~2 MB each). We only want to be a polite visitor.
  cnbcScrapes: { key: "cnbc-scrapes", limit: 60, windowSeconds: HOUR },
  // Claude calls that score headlines (these cost money).
  anthropicCalls: { key: "anthropic-calls", limit: 60, windowSeconds: HOUR },
  // Claude calls for the employer screening assistant (one per candidate message). A separate
  // counter from the headline one above on purpose: a busy interview day must not switch off
  // headline scoring, and the other way round. Each call costs real money.
  screeningCalls: { key: "screening-calls", limit: 300, windowSeconds: HOUR },
  // Claude calls for the site chatbot (the pirate in the chat bubble). One chat message can make
  // several calls (it asks for a look-up, then answers), so every CALL is counted, not every
  // message. Its own counter again, so chat traffic can't switch off screening or headline scoring.
  chatCalls: { key: "chat-calls", limit: 600, windowSeconds: HOUR },
  // Individual requests to the FEC. Its API key allows 1,000 per hour in total. (Only used by
  // the campaign-finance card on branch feature/company-political-giving; kept here so all
  // the numbers stay in one place.)
  fecRequests: { key: "fec-requests", limit: 800, windowSeconds: HOUR },
  // Individual requests to Unsplash. The free "demo" tier allows 50 per hour.
  unsplashRequests: { key: "unsplash-requests", limit: 40, windowSeconds: HOUR },
  // Individual requests to JobYap (a free API with no published limit; stay polite).
  jobyapRequests: { key: "jobyap-requests", limit: 600, windowSeconds: HOUR },
  // Sign-in code emails we send through Resend ("Email me a code"). Resend has a quota (the free
  // plan allows 100 emails a DAY, so lower this if you stay on it) and a sender reputation to
  // protect, so this caps that quota AND someone using us to flood inboxes. 100 an hour is
  // generous for real sign-ins; raise it when real traffic needs it.
  emailsSent: { key: "emails-sent", limit: 100, windowSeconds: HOUR },
  // Voyage AI embedding requests made while the app runs (one per chatbot knowledge search; each
  // embeds one short question). The one-off sync of the library is run by a person with
  // `npm run knowledge:sync` and does not use this budget. Voyage's free allowance is large, so this
  // mainly stops a runaway loop or abuse, not a bill: 300 an hour is far above real chat traffic.
  embeddingRequests: { key: "embedding-requests", limit: 300, windowSeconds: HOUR },
  // Claude calls made by "import details from my resume" (each sends one PDF of up to 5 MB to Anthropic, the
  // costliest call in the app). Its own counter, separate from chat and screening, so a burst of imports
  // can't use up their allowances. 60 an hour is far above real use (people import once or twice).
  resumeImportCalls: { key: "resume-import-calls", limit: 60, windowSeconds: HOUR },
  // Individual requests to Wikipedia and Wikidata (the "About" card). Wikimedia allows about 200 a
  // minute for a client with a descriptive User-Agent (12,000 an hour, a limit it says may change);
  // one company costs at most 7 (src/lib/wikipedia.ts, WIKI_MAX_REQUESTS), charged up front, so 700
  // is roughly 100 companies an hour: far above real use (each company is fetched once a day).
  wikipediaRequests: { key: "wikipedia-requests", limit: 700, windowSeconds: HOUR },
  // Requests to Stripe for the company signup fee (migration 0068): creating a Checkout Session and reading one
  // back. Only the SANDBOX (test mode) is used, so this caps abuse and runaway loops, not a bill. Stripe's own test
  // mode limit is about 25 requests a second; 300 an hour is far above real company sign-ups.
  stripeRequests: { key: "stripe-requests", limit: 300, windowSeconds: HOUR },
  // Claude (Haiku) calls that write the AI summary of a company's reviews (see "AI review summary" in
  // CLAUDE.md). One call reads up to 40 reviews (~14,000 input tokens), so it costs a few cents at most.
  // Each company is regenerated rarely (src/lib/review-synthesis.ts: on +5 / +25% reviews, at most every
  // 6 hours, and the database allows one attempt per company per 10 minutes), so 20 an hour is far above
  // real use and only stops a runaway loop or many companies being refreshed at once. Its own counter,
  // separate from headline scoring, chat and screening.
  reviewSynthesisCalls: { key: "review-synthesis-calls", limit: 20, windowSeconds: HOUR },
  // Claude calls that write a brand identity kit (Resources > Brand identity starter kit). One call per
  // button press: a short brief in, a small answer out, so it is cheap, but every call costs real money and
  // anyone signed in can press the button. Its own counter, separate from chat, screening and imports, so a
  // burst here can't switch those off. 60 an hour is far above real use (people try a few briefs).
  creativeCalls: { key: "creative-calls", limit: 60, windowSeconds: HOUR },
  // Claude calls that write social ad copy (Resources > Ad generator): one call per "Write my ads" press, a
  // short brief in and three short headlines out. Its own counter, separate from the brand kit's and from chat
  // and screening, so a burst here can't switch those off. 60 an hour is far above real use (people try a few
  // briefs), and the per-account limit below keeps one account from using up everyone's share.
  adGenerateCalls: { key: "ad-generate-calls", limit: 60, windowSeconds: HOUR },
  // Claude calls that write a pitch deck (/pitch-deck): one call per "Write my deck" press, a short brief in and six
  // slides of short text out. Its own counter, separate from the ad generator's, the brand kit's, chat and screening, so a burst
  // here can't switch those off. 60 an hour is far above real use, and the per-account limit below keeps one account from using
  // up everyone's share.
  pitchGenerateCalls: { key: "pitch-generate-calls", limit: 60, windowSeconds: HOUR },
  // Claude calls that write ONE pitch slide again ("regenerate"). A smaller call than a whole deck, but a person may press it for several
  // slides of a deck, so it has its own, larger counter (and cannot use up the deck counter above or the ad generator's).
  pitchRegenerateCalls: { key: "pitch-regenerate-calls", limit: 200, windowSeconds: HOUR },
  // Claude calls for "Check this name" (Resources > Brand kit): one call per button press, and each one may run up to
  // NAME_CHECK_MAX_SEARCHES paid web searches on top of the model's own cost, so this is the dearest button on the
  // site. Its own counter so a burst here can't switch off the other creative tools. 30 an hour is far above real use
  // (people check a handful of names); the per-account limit below keeps one account from using it all.
  nameCheckCalls: { key: "name-check-calls", limit: 30, windowSeconds: HOUR },
  // Claude calls that plan a 90-day social media calendar (Resources > Social media calendar): one call per "Plan my
  // calendar" press. Dearer than the other creative tools: the text of the company's trend report (up to 150,000
  // characters) goes in with every call and the answer is long (up to 67 posts). Its own counter so a burst here can't switch off the other tools; 40 an
  // hour is still far above real use (a company makes a plan, maybe tries again with another report).
  socialCalendarCalls: { key: "social-calendar-calls", limit: 40, windowSeconds: HOUR },
  // Figma imports in the design tools (Resources > Design tools, src/lib/figma-import.ts): each one makes 2 or 3 REST
  // calls with the COMPANY'S OWN token, so they count against that token's Figma rate limit, not ours. This counter is
  // only a courtesy cap on how hard the whole app leans on Figma (and a stop for a runaway loop); 100 imports an hour is
  // far above real use (a company imports its file a few times while setting up).
  figmaImportCalls: { key: "figma-import-calls", limit: 100, windowSeconds: HOUR },
  // Individual RDAP (domain registration) look-ups made by "Check this name": 2 per check (.com and .net). RDAP is a
  // free public service with no key; this is only a courtesy cap (and a stop for a runaway loop), set above what
  // `nameCheckCalls` alone can cause (30 checks x 2 = 60).
  rdapRequests: { key: "rdap-requests", limit: 120, windowSeconds: HOUR },
  // Messages from the "Contact us" form on the login page (migration 0046). The whole-app cap on top of the
  // per-IP and per-email limits in src/lib/login-limits.ts (contactBudgets): the visitor is signed OUT, so
  // those two can be dodged with many addresses, and this is what stops the admins' inbox being flooded.
  // 60 an hour is far above real use (a handful of messages a day); the trade-off is that a flood can use it
  // up and block real visitors for a while, which is why every refusal is logged (`contact.rate_limited`).
  contactMessages: { key: "contact-messages", limit: 60, windowSeconds: HOUR },
  // Requests to Mapbox's Directions API for same-day travel estimates (src/lib/travel-estimate.ts): one per
  // "Estimate travel time" press by an opted-in worker. Mapbox's free tier is 100,000 requests a MONTH (then
  // $2.00 per 1,000), so 120 an hour caps a 31-day month at about 89,000 even running flat out: we can never
  // leave the free tier by accident. Mapbox's own rate limit (300 a minute) is far above this.
  mapboxDirections: { key: "mapbox-directions", limit: 120, windowSeconds: HOUR },
} satisfies Record<string, BudgetSpec>;

// Wikimedia's limit is PER MINUTE and depends on how well we identify ourselves: with a
// descriptive User-Agent that includes a contact (env WIKIMEDIA_CONTACT) about 200 a minute, with
// none only 10 a minute (a live check, Dec 2026, got HTTP 429 on the 11th request). So the
// per-minute budget depends on whether a contact is set: one company costs up to 7 requests, so
// without a contact we allow exactly one company a minute (7 < 10), with a contact 140 (< 200).
export function wikipediaPerMinute(hasContact: boolean): BudgetSpec {
  return { key: "wikipedia-minute", limit: hasContact ? 140 : 7, windowSeconds: 60 };
}

// ---------- Per-account budgets ----------
// `id` is a user id we got from the signed-in session, never from a form.
// OAuth sign-in for the board's MCP server (migration 0063). Registration and the token endpoint are open to
// any app on the internet, so they are limited per IP (the key holds the IP, like the sign-in limits; the
// security log keeps only the family). Registration also has a whole-site limit, because each one adds a row:
// 200 an hour is far more than real AI apps need and stops a script from filling the table.
export function oauthRegisterBudgets(ip: string | null): BudgetSpec[] {
  const specs: BudgetSpec[] = [{ key: "oauth-register", limit: 200, windowSeconds: HOUR }];
  if (ip) specs.push({ key: `oauth-register:ip:${ip}`, limit: 20, windowSeconds: HOUR });
  return specs;
}
// The token endpoint: a code swap at connect time, then one refresh an hour per connected app. 300 an hour
// per IP leaves room for many apps behind one address and slows guessing (the secrets are 256-bit anyway).
export function oauthTokenBudgets(ip: string | null): BudgetSpec[] {
  return ip ? [{ key: `oauth-token:ip:${ip}`, limit: 300, windowSeconds: HOUR }] : [];
}

export const perAccountBudget = {
  // Unsplash searches / photo changes by one person (the shared budget above is only 40).
  unsplash: (id: string): BudgetSpec => ({ key: `unsplash:${id}`, limit: 20, windowSeconds: HOUR }),
  // Job searches on the Match page by one person (each can cause a dozen JobYap calls).
  jobSearch: (id: string): BudgetSpec => ({ key: `job-search:${id}`, limit: 30, windowSeconds: HOUR }),
  // Messages one person may send to the screening assistant per hour. A full interview is at
  // most MAX_USER_TURNS (12) messages, so this allows a few interviews but not endless chatting.
  screening: (id: string): BudgetSpec => ({ key: `screening:${id}`, limit: 40, windowSeconds: HOUR }),
  // Messages one signed-in user may send to the site chatbot per hour. At most MAX_TOOL_ROUNDS + 1
  // (5) Claude calls each, so one account can cause at most 150 calls an hour: a quarter of the
  // shared chat budget above.
  chat: (id: string): BudgetSpec => ({ key: `chat:${id}`, limit: 30, windowSeconds: HOUR }),
  // Comments on news stories (see "News comments" in CLAUDE.md). These cost no outside quota; the limits
  // exist to slow spam and "report everything" abuse by one account. A real person rarely posts
  // more than a few comments an hour, likes are cheap clicks, and reports should be rare.
  newsComment: (id: string): BudgetSpec => ({ key: `news-comment:${id}`, limit: 20, windowSeconds: HOUR }),
  newsCommentLike: (id: string): BudgetSpec => ({ key: `news-like:${id}`, limit: 120, windowSeconds: HOUR }),
  newsCommentReport: (id: string): BudgetSpec => ({ key: `news-report:${id}`, limit: 10, windowSeconds: HOUR }),
  // Resume uploads by one person (see "Resumes" in CLAUDE.md). No outside service is called, but
  // every upload writes a file to Storage and replaces the previous one, so this stops a script
  // from filling and churning the bucket. A real person uploads a handful of times at most.
  resumeUpload: (id: string): BudgetSpec => ({ key: `resume-upload:${id}`, limit: 10, windowSeconds: HOUR }),
  // Happy Hour board (see "Happy Hour board" in CLAUDE.md). Nothing outside is called, so these only
  // slow spam by one account: a person rarely starts more than a few threads in an hour, and a
  // lively conversation can still be 30 short replies.
  boardThread: (id: string): BudgetSpec => ({ key: `board-thread:${id}`, limit: 6, windowSeconds: HOUR }),
  boardPost: (id: string): BudgetSpec => ({ key: `board-post:${id}`, limit: 30, windowSeconds: HOUR }),
  // Reports on board posts (migration 0028): enough for real use, too few to flood the admins' queue.
  boardReport: (id: string): BudgetSpec => ({ key: `board-report:${id}`, limit: 10, windowSeconds: HOUR }),
  // Community calendar (migration 0032). Creating an event also makes a board thread, so the cap is
  // as tight as for threads. Reminder switches are cheap but must not be hammered.
  eventCreate: (id: string): BudgetSpec => ({ key: `event-create:${id}`, limit: 6, windowSeconds: HOUR }),
  eventReminder: (id: string): BudgetSpec => ({ key: `event-reminder:${id}`, limit: 60, windowSeconds: HOUR }),
  // Admin panel actions per admin (resolve, disable, enable). Generous: a busy moderation hour.
  adminAction: (id: string): BudgetSpec => ({ key: `admin-action:${id}`, limit: 120, windowSeconds: HOUR }),
  // Resume imports by one person (see "Resume import" in CLAUDE.md). Each one sends the PDF to Anthropic, so
  // keep it small: a person might retry a couple of times after unticking a category, not much more.
  resumeImport: (id: string): BudgetSpec => ({ key: `resume-import:${id}`, limit: 5, windowSeconds: HOUR }),
  // Brand kits generated by one person (a Claude call each). Trying a handful of briefs and regenerating a few
  // times is normal; 10 an hour is well under the shared 60 so one account can't use up everyone's share.
  creativeGenerate: (id: string): BudgetSpec => ({ key: `creative-generate:${id}`, limit: 10, windowSeconds: HOUR }),
  // Social ad copy written for one person (a Claude call each, see adGenerateCalls). Trying a few briefs and
  // rewriting a few times is normal; 10 an hour is well under the shared 60.
  adGenerate: (id: string): BudgetSpec => ({ key: `ad-generate:${id}`, limit: 10, windowSeconds: HOUR }),
  // Pitch decks written for one person (a Claude call each, see pitchGenerateCalls). Trying a few briefs and rewriting a few times
  // is normal; 10 an hour is well under the shared 60.
  pitchGenerate: (id: string): BudgetSpec => ({ key: `pitch-generate:${id}`, limit: 10, windowSeconds: HOUR }),
  // One slide written again (a Claude call each, see pitchRegenerateCalls). Six slides, a couple of tries each, is 12 or so: 30 an hour
  // leaves room, and is well under the shared 200.
  pitchRegenerate: (id: string): BudgetSpec => ({ key: `pitch-regenerate:${id}`, limit: 30, windowSeconds: HOUR }),
  // "Check this name" presses by one person (a Claude call with web search each, see nameCheckCalls). Trying a few
  // candidate names is normal; 5 an hour is well under the shared 30, so one account can't use up everyone's share.
  nameCheck: (id: string): BudgetSpec => ({ key: `name-check:${id}`, limit: 5, windowSeconds: HOUR }),
  // Social media calendars planned for one company (a Claude call with a whole report's text each, see socialCalendarCalls). A plan takes a
  // while to read and edit, so a company rarely makes more than one or two in an hour; 5 is well under the shared 40.
  socialCalendarGenerate: (id: string): BudgetSpec => ({ key: `social-calendar:${id}`, limit: 5, windowSeconds: HOUR }),
  // Figma imports by one company (see figmaImportCalls). Importing, fixing a style in Figma and importing again is
  // normal; 20 an hour leaves room for that and is well under the shared 100.
  figmaImport: (id: string): BudgetSpec => ({ key: `figma-import:${id}`, limit: 20, windowSeconds: HOUR }),
  // Saving and deleting saved brand kits (migration 0048). Nothing outside is called, and the database already
  // caps an account at 3 kits; this only slows a script that saves and deletes in a loop. A person saves a kit
  // now and then.
  brandKitWrite: (id: string): BudgetSpec => ({ key: `brand-kit-write:${id}`, limit: 30, windowSeconds: HOUR }),
  // Company watchlist (see "Company watchlist" in CLAUDE.md). Nothing outside is called; these only slow a
  // script that adds and removes companies or rewrites notes in a loop. A person rarely makes more than a
  // few changes an hour.
  watchChange: (id: string): BudgetSpec => ({ key: `watch-change:${id}`, limit: 60, windowSeconds: HOUR }),
  watchNote: (id: string): BudgetSpec => ({ key: `watch-note:${id}`, limit: 60, windowSeconds: HOUR }),
  // Event signups (migration 0033, see "Event signups" in CLAUDE.md). Nothing outside is called; these stop a
  // script from signing up and cancelling in a loop (grabbing and freeing seats). A real person rarely
  // touches more than a handful of events an hour. Organizer open/close switches get their own, lower limit.
  signupChange: (id: string): BudgetSpec => ({ key: `signup-change:${id}`, limit: 60, windowSeconds: HOUR }),
  signupOrganizer: (id: string): BudgetSpec => ({ key: `signup-organizer:${id}`, limit: 30, windowSeconds: HOUR }),
  // Company perks (see "Company perks" in CLAUDE.md). Nothing outside is called; this only slows a script that
  // adds and removes perks in a loop. A company sets up its list once and edits it now and then.
  perkChange: (id: string): BudgetSpec => ({ key: `perk-change:${id}`, limit: 30, windowSeconds: HOUR }),
  // Barter / Trade (migration 0051). Nothing outside is called; these slow a script that searches or swipes
  // in a loop to map who is opted in and where (a harvest). A real person searches a few times and swipes
  // through a couple of dozen cards in a sitting. Opt-in, location and wants changes share one small counter.
  barterSearch: (id: string): BudgetSpec => ({ key: `barter-search:${id}`, limit: 60, windowSeconds: HOUR }),
  barterSwipe: (id: string): BudgetSpec => ({ key: `barter-swipe:${id}`, limit: 200, windowSeconds: HOUR }),
  barterProfile: (id: string): BudgetSpec => ({ key: `barter-profile:${id}`, limit: 30, windowSeconds: HOUR }),
  barterMessage: (id: string): BudgetSpec => ({ key: `barter-message:${id}`, limit: 300, windowSeconds: HOUR }),
  // Collab projects (migration 0055). Nothing outside is called. `collabWrite` covers starting, editing,
  // closing, answering invites, leaving and the invite setting (starting one also makes a board thread, and
  // the board's own thread limit is 6 an hour, so a person can't flood Collabs either way). `collabScout`
  // slows a script that scouts in a loop to list everyone's skills; `collabInvite` slows invite spam (the
  // database also caps a project at 25 waiting invites).
  collabWrite: (id: string): BudgetSpec => ({ key: `collab-write:${id}`, limit: 20, windowSeconds: HOUR }),
  collabScout: (id: string): BudgetSpec => ({ key: `collab-scout:${id}`, limit: 60, windowSeconds: HOUR }),
  collabInvite: (id: string): BudgetSpec => ({ key: `collab-invite:${id}`, limit: 40, windowSeconds: HOUR }),
  // The collab calendar (migration 0056): adding, editing and deleting events and the reminder-email switch. A
  // team planning a month adds a dozen events in a sitting; 60 an hour leaves room and stops a script.
  collabEvent: (id: string): BudgetSpec => ({ key: `collab-event:${id}`, limit: 60, windowSeconds: HOUR }),
  // Same-day jobs (migration 0058). Nothing outside is called. `sameDayPost` covers posting and closing a job
  // (a company posts a handful a day). `sameDayScout` slows a script that scouts in a loop to list who is
  // available and their minimum rates; every bid comes back to the list, so it matches `sameDayBid`, which
  // covers bids, raises and withdrawals. `sameDayRespond` covers a worker's answers and settings.
  sameDayPost: (id: string): BudgetSpec => ({ key: `same-day-post:${id}`, limit: 20, windowSeconds: HOUR }),
  sameDayScout: (id: string): BudgetSpec => ({ key: `same-day-scout:${id}`, limit: 120, windowSeconds: HOUR }),
  sameDayBid: (id: string): BudgetSpec => ({ key: `same-day-bid:${id}`, limit: 120, windowSeconds: HOUR }),
  sameDayRespond: (id: string): BudgetSpec => ({ key: `same-day-respond:${id}`, limit: 60, windowSeconds: HOUR }),
  // "My board" (migration 0059): every add, edit, move and delete on your own private board. Nothing outside
  // is called and the database caps the board's size; this only slows a script that writes in a loop. It is
  // generous because dragging cards around is many small writes: a busy hour of planning is a few hundred.
  workboardWrite: (id: string): BudgetSpec => ({ key: `workboard-write:${id}`, limit: 600, windowSeconds: HOUR }),
  // "My board" from an AI assistant over MCP (migration 0061, /api/mcp): every request an AI client sends
  // with one of the account's tokens, reads included (a client sends a few per tool call: list, call...).
  // Nothing outside is called; this stops a client stuck in a loop. A long working session with an
  // assistant is a few hundred requests an hour.
  workboardMcp: (id: string): BudgetSpec => ({ key: `workboard-mcp:${id}`, limit: 900, windowSeconds: HOUR }),
  // Making and revoking MCP tokens on /workboard/connect. A person makes one or two; 20 an hour is plenty.
  workboardToken: (id: string): BudgetSpec => ({ key: `workboard-token:${id}`, limit: 20, windowSeconds: HOUR }),
  // Travel time estimates: each press is an outside call to Mapbox. A worker checks a few jobs a day; 20 an
  // hour stops one account from using up the whole-app Mapbox budget above.
  sameDayTravel: (id: string): BudgetSpec => ({ key: `same-day-travel:${id}`, limit: 20, windowSeconds: HOUR }),
  // Bug reports (migration 0045, see "Bug reports" in CLAUDE.md). Nothing outside is called. The database
  // enforces the same 5 an hour (and 15 a day) itself, because anyone with the API key can call it; this one
  // answers first so a script costs one cheap counter, not a database transaction. Staff updates use `adminAction`.
  bugReport: (id: string): BudgetSpec => ({ key: `bug-report:${id}`, limit: 5, windowSeconds: HOUR }),
  // How many times a COMPANY may change the settings that trigger outside requests (stock
  // ticker, industry) per day. Saving the profile WITHOUT changing them is free.
  companySettings: (id: string): BudgetSpec => ({ key: `company-settings:${id}`, limit: 5, windowSeconds: DAY }),
  // "Pay $5 with Stripe" presses by one unpaid company (migration 0068). Each press creates a new Stripe Checkout
  // Session. A real company needs one or two (a cancel, a declined card); 10 a day stops a script from filling our
  // Stripe sandbox with sessions.
  signupCheckout: (id: string): BudgetSpec => ({ key: `signup-checkout:${id}`, limit: 10, windowSeconds: DAY }),
};

// ---------- Taking several budgets for one action ----------
// Some actions must fit SEVERAL budgets at once (a sign-in attempt: per account, per IP...).
// This is the one loop that does it, shared by the real code (api-budget.ts passes the database
// `takeBudget`) and the tests (which pass the in-memory counter), so a test can never drift away
// from what the server does.
//
// The rules, which the tests pin down:
//   - the budgets are tried IN ORDER and the first refusal stops the loop, so later budgets
//     are not charged for an attempt that was refused;
//   - the budgets taken BEFORE the refusal stay charged (a refused attempt still counts against
//     them: that is what makes repeated refused guesses use up the allowance).
export async function takeAll(specs: BudgetSpec[], take: (spec: BudgetSpec) => Promise<boolean> | boolean): Promise<boolean> {
  for (const spec of specs) {
    if (!(await take(spec))) return false;
  }
  return true;
}

// ---------- Is a database error "that function doesn't exist"? ----------
// If a migration hasn't been applied yet, calling its function fails in a specific way.
// That is a normal situation on a fresh setup, so we handle it gracefully. EVERY OTHER
// error means something is really wrong, and then we must not wave the request through.
// PGRST202 = PostgREST can't find the function; 42883 = Postgres "undefined function".
export function isMissingFunctionError(error: { code?: string } | null | undefined): boolean {
  return error?.code === "PGRST202" || error?.code === "42883";
}

// ---------- In-memory fallback budget ----------
// Used when the database budget can't be used at all: no service-role key configured
// (a fresh local setup) or the migration that creates it isn't applied yet. It lives in
// the server process's memory, so it resets on restart and each server instance counts
// separately. That makes it weaker than the database version, but still a real cap.
export class MemoryBudget {
  private windows = new Map<string, { start: number; used: number }>();
  // Safety valve so the map can't grow forever (per-account keys add one entry each).
  // Public (read-only) so the tests can check the behaviour exactly at the cap.
  static readonly MAX_ENTRIES = 2000;

  // Tries to use `cost` units. true = allowed (and counted), false = over budget.
  // `now` is a parameter only so tests can control the clock.
  take(spec: BudgetSpec, cost = 1, now = Date.now()): boolean {
    // A request bigger than the whole budget can never succeed.
    if (cost <= 0 || cost > spec.limit) return false;
    const windowMs = spec.windowSeconds * 1000;
    const entry = this.windows.get(spec.key);
    if (!entry || now - entry.start >= windowMs) {
      // No counter yet, or its window is over: start a fresh window.
      this.windows.delete(spec.key); // re-insert so Map order stays oldest-first
      this.windows.set(spec.key, { start: now, used: cost });
      this.prune(now, windowMs);
      return true;
    }
    if (entry.used + cost > spec.limit) return false;
    entry.used += cost;
    return true;
  }

  private prune(now: number, windowMs: number) {
    if (this.windows.size <= MemoryBudget.MAX_ENTRIES) return;
    for (const [key, w] of this.windows) {
      if (now - w.start >= windowMs) this.windows.delete(key);
    }
    // Still too many (all recent)? Drop the oldest ones.
    for (const key of this.windows.keys()) {
      if (this.windows.size <= MemoryBudget.MAX_ENTRIES) break;
      this.windows.delete(key);
    }
  }
}

// ---------- A tiny cache that forgets after a while ----------
// For the "no database" scraping path (see stock-snapshot.ts): remember a result for a
// few minutes so a busy page doesn't re-download the same CNBC page on every view.
export class TtlCache<T> {
  private items = new Map<string, { value: T; expires: number }>();
  private ttlMs: number;
  private maxEntries: number;
  // (Fields assigned by hand, not the `constructor(private x)` shortcut: Node's built-in
  // TypeScript support, which runs our tests, only understands erasable syntax.)
  constructor(ttlMs: number, maxEntries: number) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
  }

  get(key: string, now = Date.now()): T | undefined {
    const item = this.items.get(key);
    if (!item) return undefined;
    if (now >= item.expires) {
      this.items.delete(key);
      return undefined;
    }
    return item.value;
  }

  set(key: string, value: T, now = Date.now()) {
    this.items.delete(key); // re-insert so Map order stays oldest-first
    this.items.set(key, { value, expires: now + this.ttlMs });
    // Never hold more than maxEntries: drop the oldest.
    for (const oldest of this.items.keys()) {
      if (this.items.size <= this.maxEntries) break;
      this.items.delete(oldest);
    }
  }
}
