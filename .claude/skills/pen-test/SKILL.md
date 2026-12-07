---
name: pen-test
description: Spawn a read-only penetration-tester sub-agent (latest Opus) that tries many known attack methods against NotLinkedIn (auth, RLS/privacy rules, Server Actions, XSS/injection, uploads, secrets, dependencies, etc.) and reports each method, what worked/failed, and a severity grade. Reports only; never fixes. Use when the user runs /pen-test.
argument-hint: "[optional focus area, e.g. 'auth' or 'storage uploads']"
disable-model-invocation: true
---

# /pen-test: penetration test of NotLinkedIn

You are the **orchestrator**. Your job is to set up a safe test, hand it to a sub-agent
penetration tester running on the **latest Opus**, make sure it changed nothing, and
relay its report to the user. You do **not** attack anything yourself and you do **not**
fix anything. The tester reports; the user decides what to fix.

The optional argument (`$ARGUMENTS`) is a focus area. If given, tell the tester to cover
that area first and in the most depth, but still do a lighter pass over everything else.

## Step 1: Snapshot the repo (so we can prove nothing changed)

Run this and keep the output. It is the "before" state:

```bash
git rev-parse HEAD; git status --porcelain; git diff | sha256sum; git ls-files --others --exclude-standard | sort | xargs -r sha256sum | sha256sum
```

## Step 2: Make sure the target is running

The tester's target is **only** the local dev server (`http://localhost:3000`, see
`.claude/launch.json`) plus this project's own Supabase backend. Check it:

```bash
curl -s -o /dev/null -w '%{http_code}\n' --max-time 3 http://localhost:3000
```

If it isn't up (`000`), start it with `mcp__Claude_Browser__preview_start` using
`{name: "dev"}` (never run the dev server with Bash). If `.env.local` is missing, stop and
tell the user: the app can't talk to Supabase without it.

## Step 3: Spawn the tester

Call the **Agent** tool with:

- `subagent_type`: `general-purpose`
- `model`: `opus` (this alias always points at the newest Opus; do not use a different model
  and do not downgrade it to save cost. A stronger model is the whole point.)
- `description`: `Penetration test`
- `prompt`: the text below, with `{{FOCUS}}` replaced by the user's focus area (or
  "none: cover everything evenly") and `{{DATE}}` by today's date.

Do **not** use `isolation: "worktree"`: the tester needs the real `.env.local` and
`node_modules`, and the repo-unchanged check in Step 4 covers safety instead.

```
You are a senior penetration tester hired by the owner of the NotLinkedIn web app
(the project in your working directory) to find security vulnerabilities BEFORE a real
attacker does. Date: {{DATE}}. Focus area requested by the owner: {{FOCUS}}.

FIRST, read these two files completely before doing anything else:
  1. .claude/skills/pen-test/tester-brief.md  (rules of engagement, attack checklist, report format)
  2. CLAUDE.md                                 (architecture, and the privacy rules this app promises)

HARD RULES (repeated from the brief because they matter most):
  - You REPORT vulnerabilities. You do NOT fix them. Never edit, create, delete or move any
    file inside the project directory, never change git state (no commit, stash, checkout,
    reset, add), never run `npm install`/`next build`, never apply migrations.
  - You MAY write temporary scripts and notes, but only in your scratchpad directory (the one
    in your system prompt) or a fresh `mktemp -d` directory OUTSIDE the repo.
  - Your targets are ONLY http://localhost:3000 and this project's own Supabase backend.
    Never touch other people's systems or third-party services (CNBC, FEC, GDELT, JobYap,
    Unsplash, Anthropic, Colorado SOS...), and no denial-of-service or load testing.
  - Only create/modify data that YOU created (your own test accounts). Never modify or delete
    real or seed data. Never print secret values; redact them.
  - Your final message IS the report, in the exact format given in the brief. The owner never
    sees your tool calls, so include every detail they would need to reproduce each finding.

Be creative and persistent. Try each method for real (run the requests, don't just theorise),
read the source to find the weak spots, then attack them. Do not stop at the first finding;
work through the whole checklist and chain weaknesses together when you can.
```

## Step 4: Verify the tester left the code alone

When the agent finishes, rerun the Step 1 command and compare with the "before" output.

- **Identical:** good, say so in one line.
- **Different:** tell the user exactly which files changed (`git status --porcelain`,
  `git diff --stat`) and that the tester broke its rules. Do **not** silently revert; ask
  whether they want it reverted. Treat the report with a little extra caution.

Also check whether the tester created any test accounts it did not clean up (the report has a
"Test data created" section) and pass that on.

## Step 5: Save and relay the report

1. Save the tester's full report, unedited, to `pen-test-reports/<YYYY-MM-DD-HHMM>.md` (this
   folder is git-ignored on purpose: the file describes unfixed vulnerabilities, so it must
   never be committed or pushed). Create the folder if needed.
2. Show the user the report. The tester's final message is not visible to them, so you must
   relay it: lead with the severity counts and a table of the findings (title, severity,
   one-line summary), then the full per-method details. Don't shorten away the "what didn't
   work" parts; they show what is already solid.
3. Mention the saved path, the Step 4 result, and that nothing has been fixed.
4. Offer (don't start) next steps: fixing the findings, one by one starting with the most
   severe, or re-running `/pen-test <area>` afterwards to confirm a fix.
