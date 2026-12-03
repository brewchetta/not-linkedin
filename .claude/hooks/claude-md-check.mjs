#!/usr/bin/env node
// =============================================================================
// claude-md-check.mjs — a Claude Code "PreToolUse" hook
// =============================================================================
//
// WHAT THIS DOES
//   Before Claude runs `git commit`, this script makes sure Claude has looked
//   at CLAUDE.md and updated it to match the features that were just built.
//
// HOW CLAUDE CODE HOOKS WORK (the short version for learners)
//   - A "hook" is a program Claude Code runs automatically at certain moments.
//     This one runs on "PreToolUse": right BEFORE Claude uses a tool (here:
//     the Bash / PowerShell tool, which is how Claude runs shell commands).
//   - Claude Code sends the hook a JSON description of the tool call on
//     STDIN, e.g.  { "tool_name": "Bash", "tool_input": { "command": "..." } }
//   - The hook answers by printing JSON on STDOUT. If it says
//     permissionDecision = "deny", the tool call is cancelled and the
//     "reason" text is shown to Claude, so Claude knows what to do instead.
//   - If the hook prints nothing and exits 0, the tool call goes ahead as normal.
//
// WHY BLOCK THE COMMIT INSTEAD OF EDITING CLAUDE.md OURSELVES?
//   A script can't understand the code that changed — Claude can. So the hook
//   just stops the commit once and hands Claude clear instructions. Claude
//   does the thinking/editing, then retries the commit.
//
// THE DECISION LOGIC
//   1. Not a `git commit`?                       -> allow (do nothing)
//   2. CLAUDE.md is already staged?              -> allow (it was just updated)
//   3. We already blocked this exact set of
//      changes once (marker file matches)?        -> allow (Claude reviewed it and
//                                                   decided no update was needed)
//   4. Otherwise                                  -> deny + remember this change set
//
//   Step 3 is what stops an infinite loop: without it, a commit where CLAUDE.md
//   genuinely needs no changes could never succeed.
//
// SAFETY NET
//   If anything in this script throws, we "fail open" (allow the commit). A bug
//   in a guardrail should never lock you out of committing.
// =============================================================================

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

// ---- Helpers ----------------------------------------------------------------

// Run a git command and return its output as text.
// We use execFileSync (not exec) so arguments are passed directly to git with
// no shell in between — that avoids quoting headaches on Windows vs. Mac/Linux.
function git(...args) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    // maxBuffer raised because `git diff` on a big change can exceed the default 1 MB.
    maxBuffer: 64 * 1024 * 1024,
    // Ignore stderr so git warnings (e.g. line-ending notices) don't pollute our output.
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

// Tell Claude Code "cancel this tool call" and give Claude the reason.
function deny(reason) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason,
      },
    })
  );
  process.exit(0);
}

// "Allow" simply means: print nothing and exit successfully.
function allow() {
  process.exit(0);
}

// ---- Main -------------------------------------------------------------------

try {
  // 1) Read the JSON Claude Code sends us on stdin. File descriptor 0 = stdin.
  const input = JSON.parse(readFileSync(0, 'utf8') || '{}');
  const command = input?.tool_input?.command ?? '';

  // 2) Is this command a `git commit`?
  //    The pattern matches "git commit", and also forms like
  //    "git -C some/dir commit" or "git -c user.name=x commit".
  //    \b = word boundary, so "git committee" would not match. It also matches
  //    inside chains like `git add . && git commit -m "x"`, which is what we want.
  const isGitCommit = /\bgit\b(?:\s+-[^\s]+(?:\s+[^\s-][^\s]*)?)*\s+commit\b/.test(command);
  if (!isGitCommit) allow();

  // 3) If CLAUDE.md is already part of what's being committed, Claude has
  //    already done the update — let the commit through.
  //    `--name-only` lists just the file names; `--cached` = the staging area.
  const stagedFiles = git('diff', '--cached', '--name-only').split('\n').map((f) => f.trim());
  if (stagedFiles.includes('CLAUDE.md')) allow();

  // 4) Build a fingerprint of the current changes (staged + unstaged, vs. the
  //    last commit). If this fingerprint is unchanged since the last time we
  //    blocked, Claude has had its chance to review and chose not to edit
  //    CLAUDE.md, so we let the commit through.
  //    A hash is used so the marker file stays tiny no matter how big the diff is.
  const fingerprint = createHash('sha256').update(git('diff', 'HEAD')).digest('hex');

  // The marker lives inside .git/ so it is never committed or shown in `git status`.
  // `git rev-parse --git-path` gives the correct location even in worktrees.
  const markerPath = git('rev-parse', '--git-path', 'claude-md-reviewed').trim();

  if (existsSync(markerPath) && readFileSync(markerPath, 'utf8').trim() === fingerprint) {
    allow();
  }

  // 5) First attempt for this set of changes: remember it, then block with
  //    instructions for Claude.
  writeFileSync(markerPath, fingerprint);

  deny(
    [
      'Commit paused: before committing, make sure CLAUDE.md is up to date with what has been built.',
      '',
      'Do this now:',
      '1. Read the current CLAUDE.md.',
      '2. Look at what this commit contains: `git status`, `git diff --cached` (and `git diff` for unstaged changes), plus any new untracked files that are part of the commit.',
      '3. Update CLAUDE.md wherever it is out of date. Check every section: Stack, Conventions, Privacy rule, Setup, "Core (current phase)", the "Future features" list (move anything that has now been built out of "do NOT start" / into the current phase), and External APIs. Also record new migrations, routes, components or env vars the project now depends on. Keep the existing style and keep it concise.',
      '4. If you changed it, stage it with `git add CLAUDE.md` and retry the same commit command (include CLAUDE.md in the commit).',
      '5. If CLAUDE.md is already accurate and needs no changes, simply retry the same commit command unchanged — it will be allowed through.',
    ].join('\n')
  );
} catch {
  // Fail open: a broken guardrail must never block all commits.
  allow();
}
