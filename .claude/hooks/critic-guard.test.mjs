// Tests for critic-guard.mjs, the hook that keeps the /critique reviewer read-only.
// Run with:  node --test .claude/hooks/critic-guard.test.mjs
// (They live here, not in src/lib, because the guard is tooling, not app code, so
// `npm test` deliberately doesn't pick them up.)
//
// The guard's job is to say NO to anything that could change a file or print a
// Claude-specific file. So most cases below are things that must be refused,
// one per trick a shell offers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { decide, isClaudePath, lexCommand, toHookOutput } from './critic-guard.mjs';

const bash = (command) => decide({ tool_name: 'Bash', tool_input: { command } });

// ---------- commands a reviewer needs: allowed ----------

test('read-only commands a reviewer needs are allowed without asking', () => {
  const allowed = [
    'git status --porcelain',
    'git diff HEAD --stat',
    'git diff HEAD --name-only',
    'git diff HEAD -- src/lib/api-limits.ts src/lib/api-limits.test.ts',
    "git log --format='%h %ad %s' --date=short -- src/lib/match.ts",
    'git log --oneline -5',
    'git log -p --oneline -- src/lib/match.ts',
    'git show HEAD:src/lib/match.ts',
    "git show --no-patch --format='%h %s' HEAD",
    'git blame src/lib/match.ts',
    'git ls-files src/lib',
    'git rev-parse HEAD',
    'ls -la src/lib',
    'wc -l src/lib/match.ts',
    'head -n 40 src/lib/match.ts',
    'tail -n 20 src/lib/match.ts',
    "find src -name '*.test.ts'",
    'git diff HEAD --stat | sort | uniq -c',
    "git ls-files | grep 'test'",
    'npm test',
    'npm run test:coverage',
    'node --experimental-strip-types --test src/lib/match.test.ts',
  ];
  for (const command of allowed) assert.equal(bash(command).decision, 'allow', command);
});

// ---------- shell tricks that could write or run something else: denied ----------

test('chaining, redirects, substitution, variables and line breaks are refused', () => {
  const tricks = [
    'git status; touch x',
    'git status && touch x',
    'git status || touch x',
    'git status & touch x',
    'git diff HEAD --stat > out.txt',
    'sort < src/lib/match.ts',
    'ls `touch x`',
    'ls $(touch x)',
    'ls $HOME',
    'ls "$(touch x)"', // double quotes still run substitutions
    'git status\ntouch x',
    'ls \\\ntouch x', // backslash-newline continuation
    "ls 'unclosed",
  ];
  for (const command of tricks) assert.equal(bash(command).decision, 'deny', JSON.stringify(command));
});

test('a glued-on second command is refused BECAUSE of the separator, not by luck', () => {
  // `ls` and `git status` accept any arguments, so without the separator rule these would
  // be read as `ls` with the argument "src;touch". Checking the reason proves which rule fired.
  for (const command of ['ls src;touch x', 'ls src&touch x', 'git status --short;touch x', 'ls src>x']) {
    const result = bash(command);
    assert.equal(result.decision, 'deny', command);
    assert.match(result.reason, /not allowed \(no chaining, redirects/, command);
  }
});

test('single quotes make those characters plain text, so a quoted format string is fine', () => {
  assert.equal(bash("git log --format='%h; %s (%an) > %ad' --date=short").decision, 'allow');
});

test('commands that are not on the allowlist are refused, however harmless they look', () => {
  for (const command of ['touch x', 'cat src/lib/match.ts', 'echo hi', 'rm -rf src', 'sed -i s/a/b/ x', 'tee x', 'cp a b', 'npx tsc', 'bash -c ls', 'FOO=1 git status', '/usr/bin/git status']) {
    assert.equal(bash(command).decision, 'deny', command);
  }
});

test('write and program-running options of allowed commands are refused', () => {
  const sneaky = [
    'git -c core.pager=touch status', // global option before the subcommand
    'git -C /tmp status',
    'git diff HEAD --output=x.patch -- src/lib/match.ts',
    'git diff --ext-diff HEAD -- src/lib/match.ts',
    'git diff --no-index a b',
    'git commit -m x',
    'git checkout main',
    'git stash',
    'git grep foo', // would search CLAUDE.md too; the Grep tool is the way to search
    "find . -name '*.ts' -delete",
    "find . -name '*.ts' -exec rm {} ;",
    'find . -fprint out.txt',
    'git diff HEAD --stat | sort -o out.txt',
    'git status | uniq - out.txt',
    'sort src/lib/match.ts',
    'tail -f src/lib/match.ts',
    'npm install',
    'npm test -- --watch',
    'npm run build',
    'node -e "1"',
    'node --test ../outside.test.ts',
    'node --experimental-strip-types --test scripts/scrape-cnbc.ts',
  ];
  for (const command of sneaky) assert.equal(bash(command).decision, 'deny', command);
});

test('grep and rg may filter piped output but not search files (they would recurse into Claude files)', () => {
  assert.equal(bash('grep -r foo .').decision, 'deny');
  assert.equal(bash('rg foo').decision, 'deny');
  assert.equal(bash('git ls-files | rg lib').decision, 'allow');
});

test('unquoted wildcards are refused because the shell would expand them to file names', () => {
  assert.equal(bash('head -n 5 *.md').decision, 'deny'); // would include CLAUDE.md
  assert.equal(bash('wc -l src/lib/?atch.ts').decision, 'deny');
  assert.equal(bash('ls ~').decision, 'deny');
});

// ---------- authorship hints: commit bodies and full diffs ----------

test('git log and git show never print commit bodies or trailers', () => {
  assert.equal(bash('git log').decision, 'deny'); // the default format includes the body
  assert.equal(bash('git log -5').decision, 'deny');
  assert.equal(bash("git log --format='%h %B'").decision, 'deny');
  assert.equal(bash("git log --format='%(trailers)'").decision, 'deny');
  assert.equal(bash('git show HEAD').decision, 'deny');
  assert.equal(bash("git show --format='%b' --no-patch HEAD").decision, 'deny');
});

test('a full diff or patch must name its files, so Claude files never appear in the output', () => {
  assert.equal(bash('git diff HEAD').decision, 'deny');
  assert.equal(bash('git log -p --oneline').decision, 'deny');
});

// ---------- Claude-specific files ----------

test('isClaudePath spots Claude files and folders in any position and any case', () => {
  for (const p of ['CLAUDE.md', './claude.md', 'docs/CLAUDE.local.md', 'AGENTS.md', '.claude', '.claude/settings.json', '/home/x/.claude/skills/a.md', 'src/../.claude/x', '**/CLAUDE.md', '.claude\\hooks\\x.mjs']) {
    assert.equal(isClaudePath(p), true, p);
  }
  for (const p of ['src/lib/claude-chat.ts', 'src/lib/claude.ts', 'README.md', '', undefined, null, 42]) {
    assert.equal(isClaudePath(p), false, String(p));
  }
});

test('Read, Grep and Glob are refused for Claude files and passed through otherwise', () => {
  const read = (file_path) => decide({ tool_name: 'Read', tool_input: { file_path } }).decision;
  assert.equal(read('/repo/CLAUDE.md'), 'deny');
  assert.equal(read('/repo/.claude/settings.json'), 'deny');
  assert.equal(read('/repo/src/lib/claude-chat.ts'), 'pass'); // a normal app file that happens to say "claude"

  assert.equal(decide({ tool_name: 'Grep', tool_input: { pattern: 'x', path: '.claude' } }).decision, 'deny');
  assert.equal(decide({ tool_name: 'Grep', tool_input: { pattern: 'x', glob: '**/CLAUDE.md' } }).decision, 'deny');
  // Searching FOR the words is not reading the file.
  assert.equal(decide({ tool_name: 'Grep', tool_input: { pattern: 'CLAUDE.md', path: 'src' } }).decision, 'pass');
  assert.equal(decide({ tool_name: 'Glob', tool_input: { pattern: '.claude/**' } }).decision, 'deny');
  assert.equal(decide({ tool_name: 'Glob', tool_input: { pattern: 'src/**/*.ts' } }).decision, 'pass');
});

test('shell arguments naming Claude files are refused even for allowed commands', () => {
  for (const command of ['head CLAUDE.md', 'wc -l .claude/settings.json', 'git show HEAD:CLAUDE.md', 'git diff HEAD -- CLAUDE.md', 'ls .claude', 'git blame AGENTS.md']) {
    assert.equal(bash(command).decision, 'deny', command);
  }
});

// ---------- failing closed ----------

test('anything unexpected is refused: other tools, missing or odd input', () => {
  assert.equal(decide({ tool_name: 'Edit', tool_input: { file_path: 'src/x.ts' } }).decision, 'deny');
  assert.equal(decide({ tool_name: 'Write', tool_input: {} }).decision, 'deny');
  assert.equal(decide({}).decision, 'deny');
  assert.equal(decide(null).decision, 'deny');
  assert.equal(bash('').decision, 'deny');
  assert.equal(bash('   ').decision, 'deny');
  assert.equal(decide({ tool_name: 'Bash', tool_input: { command: 42 } }).decision, 'deny');
  assert.equal(bash('ls |').decision, 'deny');
  assert.equal(bash('| ls').decision, 'deny');
});

// ---------- output format ----------

test('toHookOutput prints the documented PreToolUse JSON, and nothing for "pass"', () => {
  assert.equal(toHookOutput({ decision: 'pass' }), '');
  assert.deepEqual(JSON.parse(toHookOutput({ decision: 'deny', reason: 'no' })), {
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'no' },
  });
});

test('lexCommand splits pipelines into words and keeps quoted text together', () => {
  assert.deepEqual(lexCommand(`git log --format='%h %s' | grep "a b"`).segments, [
    ['git', 'log', '--format=%h %s'],
    ['grep', 'a b'],
  ]);
  assert.deepEqual(lexCommand(`grep ''`).segments, [['grep', '']]); // an empty quoted word is still a word
});
