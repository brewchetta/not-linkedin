// Live check of the FEC reader: asks the real OpenFEC API about ONE committee (and
// optionally one employer name) and prints the summary our parser builds. Handy when you
// want to look up a PAC, test an employer spelling, or see whether the FEC changed
// something.
//
// Usage:  npm run fetch:fec -- C00227546
//         npm run fetch:fec -- C00227546 "MICROSOFT"     (also counts that employer name)
//         npm run fetch:fec -- none "MICROSOFT"          (employer only, no PAC)
//         (the `--` passes the arguments through npm to this script)
//
// Needs FEC_API_KEY in .env.local (free: https://api.data.gov/signup). The script reads
// it for you. This calls the FEC directly, with no database and no weekly cache, and a big
// employer can take 10-20 requests, so please don't run it in a loop. The app itself goes
// through src/lib/political-snapshot.ts, which enforces the once-a-week limit.
import { fetchPoliticalSnapshot, normalizeCommitteeId } from "../src/lib/fec.ts";

const [idArg, employerArg] = process.argv.slice(2);
const committeeId = idArg ? normalizeCommitteeId(idArg) : null;
if (!idArg || (!committeeId && idArg !== "none")) {
  console.error('Usage: npm run fetch:fec -- <committee id like C00227546, or "none"> ["EMPLOYER NAME"]');
  process.exit(1);
}
const apiKey = process.env.FEC_API_KEY ?? "";
if (!apiKey) {
  console.error("FEC_API_KEY isn't set. Add it to .env.local (free key: https://api.data.gov/signup).");
  process.exit(1);
}

const result = await fetchPoliticalSnapshot(
  { committeeIds: committeeId ? [committeeId] : [], employerNames: employerArg ? [employerArg] : [] },
  apiKey,
);
if (!result.ok) {
  console.error(`Fetch failed: ${result.error}`);
  process.exit(1); // non-zero exit code = "something went wrong", for scripts/CI
}
console.log(JSON.stringify(result.snapshot, null, 2));
