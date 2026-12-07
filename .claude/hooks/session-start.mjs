#!/usr/bin/env node
// =============================================================================
// session-start.mjs — a Claude Code "SessionStart" hook
// =============================================================================
//
// WHAT THIS DOES
//   Every time a brand-new Claude Code session starts in this project, this
//   script does two things:
//     1. Brings the local `main` branch up to date with GitHub (git pull).
//     2. Tells Claude to ask you, before any work begins, whether the work
//        should happen on a NEW branch cut from `main` (the default answer).
//
// HOW THIS DIFFERS FROM claude-md-check.mjs (the commit hook)
//   - That one runs on "PreToolUse" and can block a tool call. This one runs on
//     "SessionStart", which fires once when a session begins. A SessionStart
//     hook CANNOT ask you a question itself (it is just a script with no
//     screen). What it CAN do is print "additionalContext": extra text that is
//     slipped into Claude's context at the start of the session. So the script
//     does the mechanical git work, then hands Claude instructions, and Claude
//     does the asking (with its AskUserQuestion tool) and the branch creation.
//   - The hook's own stdout is JSON in the shape Claude Code expects:
//       { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } }
//
// WHEN IT RUNS
//   `.claude/settings.json` registers it with matcher "startup", meaning only a
//   fresh session. It does NOT run when you resume an old session, run /clear
//   or when the conversation is compacted, so you aren't asked repeatedly.
//
// HOW `main` GETS UPDATED
//   - If you are ON main:       `git pull --ff-only` (fast-forward only: if
//                               local main somehow has its own commits, we stop
//                               rather than create a surprise merge commit).
//   - If you are on ANOTHER branch: `git fetch origin main:main`. This moves the
//                               local `main` pointer forward WITHOUT switching
//                               branches, so your current checkout and any
//                               uncommitted files are left alone. Git refuses
//                               it if it isn't a pure fast-forward, which is the
//                               safe behaviour we want.
//   Either way, a failure (offline, diverged main, ...) is reported to Claude
//   so it can tell you, but never blocks the session.
//
// SAFETY NET
//   If anything throws, we print nothing and exit 0 ("fail open"): a broken
//   startup helper must never stop you from using Claude.
// =============================================================================

import { execFileSync } from 'node:child_process';

// The branch new work should start from. Change this one line if the project's
// default branch is ever renamed.
const BASE_BRANCH = 'main';

// Network commands get this long (in ms) before we give up, so being offline
// can't freeze the start of a session.
const NETWORK_TIMEOUT_MS = 20_000;

// ---- Helpers ----------------------------------------------------------------

// Run a git command; return { ok, out } instead of throwing, so one failing
// step (e.g. no network) doesn't abort the rest of the script.
// execFileSync passes arguments straight to git with no shell in between, which
// avoids quoting problems and command injection.
function git(args, timeout = 10_000) {
  try {
    const out = execFileSync('git', args, {
      encoding: 'utf8',
      timeout,
      // stdin ignored, stdout captured, stderr captured too (so we can show
      // git's own error message when something fails).
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, out: out.trim() };
  } catch (err) {
    // err.stderr holds git's complaint; fall back to the generic message.
    const text = String(err.stderr || err.message || '').trim();
    return { ok: false, out: text.split('\n')[0] };
  }
}

// ---- Main -------------------------------------------------------------------

try {
  // Where are we right now? `--show-current` prints nothing on a detached HEAD.
  const current = git(['branch', '--show-current']).out || '(detached HEAD)';

  // Are there uncommitted changes to tracked files? (Untracked files such as the
  // big data downloads are ignored with -uno: they never block switching branch.)
  // This matters because we tell Claude to warn you about them.
  const dirty = git(['status', '--porcelain', '-uno']).out.length > 0;

  // 1) Update local main.
  let pullResult;
  if (current === BASE_BRANCH) {
    const r = git(['pull', '--ff-only'], NETWORK_TIMEOUT_MS);
    pullResult = r.ok
      ? `Pulled ${BASE_BRANCH} (you are on it): ${r.out.split('\n').pop()}`
      : `COULD NOT pull ${BASE_BRANCH}: ${r.out}`;
  } else {
    // "origin main:main" = "fetch origin's main and fast-forward my local main to it".
    const r = git(['fetch', 'origin', `${BASE_BRANCH}:${BASE_BRANCH}`], NETWORK_TIMEOUT_MS);
    pullResult = r.ok
      ? `Updated local ${BASE_BRANCH} from origin (without leaving ${current}).`
      : `COULD NOT update local ${BASE_BRANCH}: ${r.out}`;
  }

  // 2) Build the instructions that Claude will see at the very start of the session.
  const context = [
    'SESSION START (project hook .claude/hooks/session-start.mjs). Follow these steps before doing any other work:',
    '',
    `Git status found by the hook: current branch = ${current}; uncommitted changes to tracked files = ${dirty ? 'YES' : 'no'}.`,
    `Update of ${BASE_BRANCH}: ${pullResult}`,
    '',
    '1. Tell the user, in one short line, the result of the update above (and that it failed, if it did).',
    '2. Ask the user with the AskUserQuestion tool whether to start a NEW git branch for this session\'s work. Make the FIRST option "Yes, new branch off ' +
      `${BASE_BRANCH} (Recommended)" and the second "No, stay on ${current}". The default assumption is a new branch cut from ${BASE_BRANCH}, even if the current branch is something else.`,
    '   - If the user has not yet said what they want to work on, wait for their first message, then ask, so you can suggest a good branch name.',
    '   - If they said it already (or says it with the answer), propose a short kebab-case name with the right prefix: `feature/...`, `fix/...` or `chore/...`. Let them change it.',
    `3. If they choose a new branch: run \`git switch -c <name> ${BASE_BRANCH}\` (this always branches from ${BASE_BRANCH}, whatever is checked out now). ` +
      (dirty
        ? 'There ARE uncommitted tracked changes: tell the user they will come along to the new branch, and ask first if they would rather commit or stash them on the old branch.'
        : 'There are no uncommitted tracked changes, so the switch is clean.'),
    '4. If they decline, stay on the current branch and carry on. Never delete or reset any branch as part of this.',
    '5. Only after this is settled, continue with the user\'s request.',
  ].join('\n');

  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: context,
      },
    })
  );
  process.exit(0);
} catch {
  // Fail open: print nothing, exit successfully.
  process.exit(0);
}
