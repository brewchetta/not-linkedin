#!/usr/bin/env node
// =============================================================================
// critic-guard.mjs: the "PreToolUse" hook that keeps the /critique sub-agent
// read-only and away from Claude-specific files
// =============================================================================
//
// WHAT THIS DOES
//   The /critique skill hands code to a separate reviewer sub-agent
//   (.claude/agents/code-critic.md). That agent may look at the code but must
//   never change it, and should not read the files written for Claude
//   (CLAUDE.md, AGENTS.md, anything in .claude/). Those files describe how the
//   code was produced, and a reviewer who knows that tends to judge more kindly.
//
//   This script runs BEFORE every Read, Grep, Glob and Bash call the agent makes
//   and decides whether to let it through. It is registered ONLY in the
//   agent's own frontmatter, so it never affects the main session.
//
// HOW CLAUDE CODE HOOKS WORK (short version, see claude-md-check.mjs for more)
//   - Claude Code sends a JSON description of the tool call on STDIN, e.g.
//       { "tool_name": "Bash", "tool_input": { "command": "git status" } }
//   - We answer on STDOUT with a "permissionDecision":
//       "deny"  -> the call is cancelled and our reason is shown to the agent
//       "allow" -> the call runs without asking the user (we only say this for
//                  shell commands that passed the allowlist below)
//       nothing -> Claude Code's normal permission rules decide (used for
//                  harmless reads that passed our checks)
//
// WHY "FAIL CLOSED" HERE (the opposite of the project's other hooks)
//   claude-md-check.mjs and session-start.mjs "fail open": if they crash, work
//   carries on, because they are conveniences. This file is a security guard.
//   If it crashes, or sees a command it doesn't understand, the safe answer is
//   "no". An over-strict guard costs the agent a retry; an over-lenient one could
//   let it edit the repo.
//
// WHY AN ALLOWLIST AND NOT A BLOCKLIST
//   There are endless ways to write to a file from a shell (`>`, `tee`, `sed -i`,
//   `sort -o`, `git -c core.pager=...`). Listing the bad ones would always miss
//   one. Instead we list the few commands a reviewer needs and refuse everything
//   else. Every rule below answers "how could this command change a file, or
//   print a Claude file's contents?"
// =============================================================================

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// ---- Claude-specific paths ---------------------------------------------------

// File names the critic must not open, in any folder. Compared case-insensitively
// because macOS and Windows treat "claude.md" and "CLAUDE.md" as the same file.
const CLAUDE_FILE_NAMES = new Set(['claude.md', 'claude.local.md', 'agents.md']);

// True when a path (or glob pattern) points at a Claude file or into a `.claude`
// folder. We look at every path segment, so `src/../.claude/x`, `~/.claude/x`
// and `.claude` itself are all caught. `:` also counts as a separator because git
// names "this file at that revision" as `HEAD:CLAUDE.md`.
export function isClaudePath(value) {
  if (typeof value !== 'string' || value === '') return false;
  const segments = value.split(/[\\/:]+/).map((s) => s.toLowerCase());
  return segments.some((s) => s === '.claude' || CLAUDE_FILE_NAMES.has(s));
}

// ---- A tiny shell lexer --------------------------------------------------------

// Characters that are only dangerous OUTSIDE single quotes. Inside double quotes the
// shell still expands `$` and backticks, so those stay forbidden there too.
//   ;  &          run a second command (or run one in the background)
//   > <           redirect output to (or input from) a file
//   ` $ ( )       command substitution, variables and subshells
//   newline       a second command on the next line
const FORBIDDEN_UNQUOTED = new Set([';', '&', '>', '<', '`', '$', '(', ')', '\n', '\r']);
const FORBIDDEN_IN_DOUBLE_QUOTES = new Set(['`', '$']);

// Unquoted, the shell expands these into lists of file names (`head *.md` would print
// CLAUDE.md). Quoted, they are plain text (`find . -name '*.ts'` is fine).
const GLOB_CHARS = new Set(['*', '?', '[', ']', '{', '}', '~']);

// Splits a command line into pipeline segments, each a list of words, the way a POSIX
// shell would for the simple commands we allow. Returns { segments } or { error }.
// It refuses anything it doesn't fully understand instead of guessing.
export function lexCommand(command) {
  const segments = [];
  let words = [];
  let word = '';
  let inWord = false; // true once the current word has started, even if it is '' (from "")
  let quote = null; // null, "'" or '"'

  const endWord = () => {
    if (inWord) words.push(word);
    word = '';
    inWord = false;
  };

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];

    if (quote === "'") {
      // Single quotes: everything is literal until the closing quote.
      if (ch === "'") quote = null;
      else word += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      else if (FORBIDDEN_IN_DOUBLE_QUOTES.has(ch)) return { error: `"${ch}" is not allowed, even inside double quotes` };
      else if (ch === '\\' && i + 1 < command.length) word += command[++i];
      else word += ch;
      continue;
    }

    // Outside quotes.
    if (ch === "'" || ch === '"') {
      quote = ch;
      inWord = true;
    } else if (ch === '\\') {
      // A backslash makes the next character literal (or continues the line, which we refuse).
      const next = command[i + 1];
      if (next === undefined || next === '\n' || next === '\r') return { error: 'line continuations are not allowed' };
      word += next;
      inWord = true;
      i++;
    } else if (ch === '|') {
      if (command[i + 1] === '|') return { error: '"||" (run a second command) is not allowed' };
      endWord();
      if (words.length === 0) return { error: 'empty command before "|"' };
      segments.push(words);
      words = [];
    } else if (ch === ' ' || ch === '\t') {
      endWord();
    } else if (FORBIDDEN_UNQUOTED.has(ch)) {
      return { error: `"${ch === '\n' ? '\\n' : ch}" is not allowed (no chaining, redirects, variables or subshells)` };
    } else if (GLOB_CHARS.has(ch)) {
      return { error: `unquoted "${ch}" is not allowed (the shell would expand it into file names); quote patterns like '*.ts'` };
    } else {
      word += ch;
      inWord = true;
    }
  }

  if (quote) return { error: 'unclosed quote' };
  endWord();
  if (words.length === 0) return { error: segments.length ? 'empty command after "|"' : 'empty command' };
  segments.push(words);
  return { segments };
}

// ---- Per-command rules ---------------------------------------------------------

// Each checker gets the words AFTER the command name and whether this command reads
// from a pipe (i.e. is not the first segment). It returns null when the command is
// fine, or a reason string when it is not.

const startsWithAny = (arg, prefixes) => prefixes.some((p) => arg === p || arg.startsWith(`${p}=`));
const positional = (args) => args.filter((a) => !a.startsWith('-'));

// git output modes that list only names or numbers, never file contents.
const GIT_NAMES_ONLY = ['--name-only', '--name-status', '--stat', '--numstat', '--shortstat', '--dirstat', '--summary'];

// git format placeholders that would print commit-message bodies or trailers
// (`Co-Authored-By: ...`), which reveal how the code was written.
const GIT_BODY_PLACEHOLDERS = /%B|%b|%\(trailers|%N|%\(contents/;

// Options that make git run another program (a diff driver or text converter).
const GIT_RUNS_PROGRAMS = ['--ext-diff', '--textconv', '--output', '-O'];

function checkGitFormat(args) {
  for (const a of args) {
    if ((a.startsWith('--format') || a.startsWith('--pretty')) && GIT_BODY_PLACEHOLDERS.test(a)) {
      return 'that format would print commit bodies or trailers; use placeholders like %h %ad %s';
    }
  }
  return null;
}

// True when the arguments include `--` followed by at least one path, which limits a
// diff or log to those paths (and so keeps Claude files out of the output).
function hasPathspec(args) {
  const i = args.indexOf('--');
  return i !== -1 && i < args.length - 1;
}

const GIT_SUBCOMMANDS = {
  // Names of changed files only. Safe as is.
  status: () => null,
  'ls-files': () => null,
  'rev-parse': () => null,

  // A diff prints file contents, so it must either list names only or be limited to
  // explicit paths with `--` (the arg check below then refuses Claude paths).
  diff(args) {
    if (args.some((a) => startsWithAny(a, GIT_RUNS_PROGRAMS))) return 'that option writes a file or runs another program';
    if (args.includes('--no-index')) return '--no-index (diffing arbitrary files) is not allowed';
    if (args.some((a) => GIT_NAMES_ONLY.includes(a)) || hasPathspec(args)) return null;
    return 'a full diff must be limited to explicit files: add `-- <path> ...` (or use --stat / --name-only)';
  },

  // Line-by-line authorship of one file. The arg check refuses Claude files.
  blame(args) {
    if (args.some((a) => a.startsWith('--contents'))) return '--contents is not allowed';
    return positional(args).length ? null : 'name the file to blame';
  },

  // History: one line per commit only, never bodies, and patches only for named paths.
  log(args) {
    const oneLine = args.some((a) => a === '--oneline' || a.startsWith('--format=') || a.startsWith('--pretty=format:'));
    if (!oneLine) return 'git log needs --oneline or --format=... (commit bodies are off-limits)';
    const bad = checkGitFormat(args);
    if (bad) return bad;
    if (args.some((a) => startsWithAny(a, GIT_RUNS_PROGRAMS))) return 'that option writes a file or runs another program';
    const showsPatch = args.some((a) => ['-p', '-u', '--patch'].includes(a));
    if (showsPatch && !hasPathspec(args)) return 'git log -p must be limited to explicit files with `-- <path> ...`';
    return null;
  },

  // One file at a revision (`git show HEAD:src/x.ts`), or one-line commit info.
  show(args) {
    const bad = checkGitFormat(args);
    if (bad) return bad;
    if (args.some((a) => startsWithAny(a, GIT_RUNS_PROGRAMS))) return 'that option writes a file or runs another program';
    const revs = positional(args).filter((a) => a !== '--');
    if (revs.length && revs.every((a) => a.includes(':'))) return null; // rev:path form
    const formatted = args.some((a) => a === '--oneline' || a.startsWith('--format=') || a.startsWith('--pretty=format:'));
    const noPatch = args.includes('--no-patch') || args.includes('-s');
    if (formatted && (noPatch || hasPathspec(args))) return null;
    return 'use `git show <rev>:<path>`, or --format=... with --no-patch or `-- <path> ...`';
  },
};

const COMMANDS = {
  git(args) {
    // The subcommand must come first: global options such as `-c core.pager=...` or
    // `-C <dir>` can make git run programs or look somewhere else.
    const [sub, ...rest] = args;
    if (!sub || sub.startsWith('-')) return 'put the git subcommand first (no global options like -c or -C)';
    const check = GIT_SUBCOMMANDS[sub];
    if (!check) return `git ${sub} is not on the read-only list (allowed: ${Object.keys(GIT_SUBCOMMANDS).join(', ')})`;
    return check(rest);
  },

  // Listing names never shows contents.
  ls: () => null,

  // Reading a file's start or end, or counting lines. The arg check refuses Claude files.
  // `-f` would wait forever for new lines, so it is refused.
  head: () => null,
  wc: () => null,
  tail(args) {
    return args.some((a) => ['-f', '-F', '--follow'].includes(a) || a.startsWith('--follow=')) ? 'tail -f is not allowed' : null;
  },

  // Filters for piped output only. `sort -o file` and `uniq in out` write files.
  sort(args, piped) {
    if (args.some((a) => a === '-o' || startsWithAny(a, ['--output']))) return 'sort -o writes a file';
    return piped && positional(args).length === 0 ? null : 'use sort only to filter piped output, e.g. `... | sort`';
  },
  uniq(args, piped) {
    return piped && positional(args).length === 0 ? null : 'use uniq only to filter piped output, e.g. `... | uniq -c`';
  },

  // Searching. Only allowed on piped output: on files they recurse into folders and
  // would print CLAUDE.md. For searching the code, use the Grep tool instead.
  grep(_args, piped) {
    return piped ? null : 'use grep only to filter piped output; search files with the Grep tool';
  },
  rg(_args, piped) {
    return piped ? null : 'use rg only to filter piped output; search files with the Grep tool';
  },

  // Listing files by name, minus every action that runs a program or writes a file.
  find(args) {
    const banned = ['-exec', '-execdir', '-ok', '-okdir', '-delete', '-fprint', '-fprint0', '-fprintf', '-fls'];
    const hit = args.find((a) => banned.includes(a));
    return hit ? `find ${hit} is not allowed` : null;
  },

  // Running the project's existing tests. They only read files, and their results are
  // the best evidence a reviewer can give. Exactly these two forms, nothing appended.
  npm(args) {
    const line = args.join(' ');
    return line === 'test' || line === 'run test:coverage' ? null : 'only `npm test` and `npm run test:coverage` are allowed';
  },

  // Running chosen test files directly, as `npm test` does: Node's test runner on
  // paths under src/ (no `..`, so nothing outside src/ can be run).
  node(args) {
    const flags = args.filter((a) => a.startsWith('-'));
    const paths = positional(args);
    const allowedFlags = ['--experimental-strip-types', '--test', '--experimental-test-coverage'];
    if (!flags.includes('--test') || flags.some((f) => !allowedFlags.includes(f))) {
      return 'only `node --experimental-strip-types --test <src/... test files>` is allowed';
    }
    if (paths.length === 0 || paths.some((p) => !p.startsWith('src/') || p.split('/').includes('..'))) {
      return 'test paths must be under src/ (no "..")';
    }
    return null;
  },
};

// ---- The decision ---------------------------------------------------------------

// Decides one tool call. Returns { decision: 'allow' | 'deny' | 'pass', reason? }.
// 'pass' means "no objection, let Claude Code's normal rules decide".
// Pure (no file or network access), so the test file can call it directly.
export function decide(payload) {
  const tool = payload?.tool_name;
  const input = payload?.tool_input ?? {};

  if (tool === 'Read' || tool === 'Grep' || tool === 'Glob') {
    // The fields that name WHERE to look. (Grep's `pattern` is text to search for, so a
    // search for the words "CLAUDE.md" is not a read of that file.)
    const places = [input.file_path, input.path, input.glob, tool === 'Glob' ? input.pattern : undefined];
    if (places.some(isClaudePath)) {
      return { decision: 'deny', reason: 'CLAUDE.md, AGENTS.md and the .claude/ folder are off-limits for this review. Judge the code on its own.' };
    }
    return { decision: 'pass' };
  }

  if (tool === 'Bash') {
    const command = input.command;
    if (typeof command !== 'string' || command.trim() === '') return { decision: 'deny', reason: 'empty command' };
    const lexed = lexCommand(command);
    if (lexed.error) return { decision: 'deny', reason: `Read-only review: ${lexed.error}.` };

    for (const [index, [name, ...args]] of lexed.segments.entries()) {
      // No argument may name a Claude file, whatever the command.
      if (args.some(isClaudePath)) {
        return { decision: 'deny', reason: 'CLAUDE.md, AGENTS.md and the .claude/ folder are off-limits for this review.' };
      }
      const check = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : null;
      if (!check) {
        return {
          decision: 'deny',
          reason: `Read-only review: "${name}" is not on the allowlist (${Object.keys(COMMANDS).join(', ')}). Use the Read, Grep and Glob tools to look at files.`,
        };
      }
      const problem = check(args, index > 0);
      if (problem) return { decision: 'deny', reason: `Read-only review: ${problem}.` };
    }
    return { decision: 'allow', reason: 'read-only command on the critic allowlist' };
  }

  // The agent only has the four tools above; anything else is unexpected, so refuse it.
  return { decision: 'deny', reason: `the ${tool ?? 'unknown'} tool is not available in this review` };
}

// Turns a decision into the JSON Claude Code expects ('pass' prints nothing).
export function toHookOutput(result) {
  if (result.decision === 'pass') return '';
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: result.decision,
      permissionDecisionReason: result.reason,
    },
  });
}

// ---- Entry point -------------------------------------------------------------------

// Only read STDIN when run as a script, so the test file can import this module.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  let out;
  try {
    out = toHookOutput(decide(JSON.parse(readFileSync(0, 'utf8'))));
  } catch (error) {
    // Fail closed: if we can't understand the call, refuse it.
    out = toHookOutput({ decision: 'deny', reason: `critic guard could not check this call (${error?.message ?? 'unknown error'})` });
  }
  if (out) process.stdout.write(out);
  process.exit(0);
}
