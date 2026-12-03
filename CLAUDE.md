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
- Any future recruiter-facing exposure must be explicit and opt-in.

## Profile photos (Supabase Storage)
- People and companies both upload a photo via `uploadAvatar` / `removeAvatar` (`src/app/actions.ts`). Files go in the public `avatars` bucket as `<user id>/<timestamp>.<ext>` (migration `0004_avatars_storage.sql`); Storage RLS policies only let a user write inside their own folder.
- `accounts.avatar_url` is **server-written only**: users have no update privilege on it (same idea as the `bg_*` columns), so the action writes it with the admin client after a successful upload. Never re-grant it. In fact, migration 0004 limits users to updating only `accounts.display_name` (table-level UPDATE revoked), so `handle` and `account_type` are also not user-editable.
- Render with `src/app/_components/Avatar.tsx` (falls back to an initial). Limit is 2 MB of JPG/PNG/WebP (rules in `src/lib/avatar.ts`, shared by the server check and the `AvatarFileInput` client check); `next.config.ts` raises the Server Action body cap to 3 MB to allow it.

## Setup
1. Create a Supabase project (or `supabase start`), apply every file in `supabase/migrations/` in order (`0004_avatars_storage.sql` creates the `avatars` Storage bucket).
2. Copy `.env.local.example` to `.env.local` and fill in the URL + anon key. Profile photo uploads (and Unsplash photo saving) also need the server-only `SUPABASE_SERVICE_ROLE_KEY`; without it the upload action shows an error instead of saving.
3. `npm run dev`. For easy local testing, disable email confirmation in Supabase Auth settings.

## Core (current phase)
Sign up / log in (person or company), search companies and people, profiles (work experience, skills, bio, "looking for", work preferences likes/dislikes, private job-seeking toggle, profile photo upload for people and companies).

## Future features (do NOT start until core is complete)
1. **Match program** — match user skills to words in company job-posting descriptions.
2. **Pay** — average pay for employees at a company, and industry average for a position.
3. **Pros/cons** — Glassdoor-esque reasons to work at a company.
4. **PR status** — current news stories related to jobs at the company.
5. **Stability** — how long people stay (from `work_experiences` tenure) plus company finances.
6. **Reported skills** — skills required for a job as reported by people in that job.
7. **Social recommendations** — recommendations through social media channels.
8. **Work environment** — culture/environment info per company.
9. **Candidate shortlist** — companies shortlist people and view a one-page candidate summary.

Removed vs. LinkedIn: features that don't fit the vision are intentionally omitted (e.g. feed/posts) — ask before adding LinkedIn-style features.

## External APIs (planned; verify endpoints, auth and limits before use)
- JobYap — https://publicapis.dev/resource/jobyap/08outzjv (job postings; for matching)
- Salary Explorer — https://publicapis.dev/resource/salary-explorer/t3txbbbo (pay data)
- Akta Pro — https://publicapis.dev/resource/akta-pro/f79ymw13
Keep API keys server-side only; call from Server Actions/Route Handlers.
