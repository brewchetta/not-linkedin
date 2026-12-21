import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Claude worktrees are full copies of the repo (thousands of files). Without this, lint in
    // the main checkout also lints every worktree: ~6x the work and ~2 GB of memory.
    ".claude/worktrees/**",
  ]),
]);

export default eslintConfig;
