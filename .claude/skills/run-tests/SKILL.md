---
name: run-tests
description: Run the project's unit tests (`npm test`) and report how many passed, how many failed, and which ones failed. Plain results only, no interpretation. Use when the user runs /run-tests.
disable-model-invocation: true
---

# /run-tests: run the unit tests and report the results

This skill runs the project's unit test suite once and reports the outcome. It does
**not** fix anything, edit any file, or explain why tests fail. It only reports.

## Step 1: Run the tests

From the project root, run:

```bash
npm test
```

Capture the full output, including the summary at the end. Node's built-in test runner
prints a summary block at the end with lines such as `# tests`, `# pass`, `# fail`,
and `# skipped` / `# todo`.

Do not run `npm run test:coverage` unless the user asks for coverage.

## Step 2: Read the summary

From the summary block, take these numbers:

- **Total** tests (`# tests`)
- **Passed** (`# pass`)
- **Failed** (`# fail`)
- **Skipped / todo** (`# skipped`, `# todo`), only if they are not zero

If the summary block is missing (for example, the command failed before the tests ran,
or `npm` itself was not found), say so and show the last lines of the output instead.

## Step 3: Find the failures

For each failing test (lines beginning with `not ok`, including nested ones), note:

- The test name, and the file it is in if the output shows it
- The first line of its error message (the `error:` field), and the expected vs actual
  values if they are printed

Do not add cause analysis, suggested fixes, or commentary.

## Step 4: Report

Reply with a short report in this shape:

```
Tests: <total> total, <passed> passed, <failed> failed[, <skipped> skipped]

Failed:
- <test name> (<file>): <first line of error>
- ...
```

If nothing failed, write `Failed: none` and leave out the list.
If the suite did not run at all, write `Tests did not run:` followed by the error
line that stopped it.

Keep the report to the numbers and the failure list. Do not paste the full output
unless the user asks for it.
