// =============================================================================
// quality-bait.ts  —  DELIBERATELY BAD CODE. DO NOT MERGE. DO NOT IMPORT.
// =============================================================================
//
// What this file is for: an experiment to prove that GitHub's "Require code
// quality results" branch rule really blocks a pull request. The rule only
// blocks when GitHub Code Quality (a static analyser, like a very picky
// proofreader for code) reports a finding at or above the severity we chose.
// So to test the rule we need code that the analyser will complain about.
//
// How the file is written: every function below contains one or more classic,
// well-known code smells that static analysers flag. They are all still VALID
// TypeScript (the compiler accepts them), and none of them uses `any`, so the
// project's other CI checks (typecheck, lint, tests, build) are not the thing
// that fails — only the code quality check should. That keeps the experiment
// clean: if the PR is blocked, we know the new rule is what blocked it.
//
// Safety: nothing imports this file, so none of it ever runs in the app.
// After the experiment, delete this file (and this whole branch).

// SMELL 1: unused import. We import a helper and never use it. Analysers flag
// this because dead imports clutter the file and slow builds slightly.
import { readFileSync } from "node:fs";

// SMELL 2: unused top-level variable. It is assigned but nothing reads it.
const NEVER_READ_CONSTANT = 42;

/**
 * Pretends to check whether a number is "special".
 * Contains several comparison mistakes.
 */
export function isSpecial(value: number): boolean {
  // SMELL 3: comparing a value with itself. `value === value` is true for
  // every number except NaN, so this is almost always a typo for comparing
  // two different things.
  if (value === value) {
    return true;
  }

  // SMELL 4: a condition that is always true. `value` is typed as a number,
  // so `typeof value === "number"` can never be false; the check is noise.
  if (typeof value === "number") {
    return value > 100;
  }

  // SMELL 5: unreachable code. Every path above already returned, so these
  // lines can never execute. Analysers flag dead code because it misleads
  // readers into thinking it matters.
  console.log("this line is never reached");
  return false;
}

/**
 * Returns a label for a score.
 * Contains duplicated branches and a pointless condition.
 */
export function labelScore(score: number): string {
  // SMELL 6: both branches of the if/else do exactly the same thing, so the
  // condition is pointless (a copy-paste mistake is the usual cause).
  if (score > 50) {
    return "ok";
  } else {
    return "ok";
  }
}

/**
 * Sums an array of numbers.
 * Contains a self-assignment, an unused parameter and a useless variable.
 */
export function sumAll(numbers: number[], unusedOption: boolean): number {
  // SMELL 7: unused function parameter (`unusedOption` is never read).

  let total = 0;
  // SMELL 8: unused local variable.
  const leftover = numbers.length * 2;

  for (let i = 0; i < numbers.length; i++) {
    total += numbers[i];
    // SMELL 9: self-assignment. `total = total` changes nothing; it is
    // normally a mistake for `total = total + something`.
    total = total;
  }

  return total;
}

/**
 * Tries to read a file and swallows every problem.
 * Contains an empty catch block and a constant condition.
 */
export function readOrNothing(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    // SMELL 10: an empty catch block silently hides errors, so when something
    // goes wrong nobody can tell why. At minimum it should log or rethrow.
  }

  // SMELL 11: a loop whose condition is a constant `true` with a `break` on
  // the first line. It runs at most once, so it is just a confusing `if`.
  while (true) {
    break;
  }

  return "";
}

/**
 * Compares two values loosely and strictly in the same expression.
 * Contains mixed equality operators and a useless ternary.
 */
export function sameThing(a: string | null, b: string | null): boolean {
  // SMELL 12: `== null` and `=== null` mixed in one function. Loose equality
  // (`==`) does type coercion, which surprises people; analysers prefer `===`.
  if (a == null && b === null) {
    return true;
  }

  // SMELL 13: a ternary that returns `true` / `false` for a boolean
  // expression. `return a === b;` says the same thing in a fraction of the code.
  return a === b ? true : false;
}
