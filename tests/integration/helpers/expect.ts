// Small assertion helpers for results from the Supabase JS client.
//
// WHY THEY EXIST
// `supabase-js` does not throw when the database says no: it RETURNS `{ data, error }`. A test that
// forgets to look at `error` passes silently, and a test that only checks `data` can't tell "the rule
// blocked me" from "the query was wrong". These helpers turn each of the outcomes we care about into one
// clear assertion with a readable failure message.
//
// The codes are Postgres SQLSTATEs, passed through by PostgREST in `error.code`:
//   42501  insufficient privilege. TWO different protections use this same code, and the tests must be able to
//          tell them apart, because they guard different things:
//            - NO PRIVILEGE: a GRANT was never given (or a function's EXECUTE right). The message starts
//              "permission denied for table people" / "permission denied for function take_api_budget".
//              The request is stopped before row-level security is even consulted.
//            - RLS REJECTED: the privilege exists, but a row-level security policy refused this row. The message
//              is `new row violates row-level security policy for table "job_listings"`.
//          A test written to prove "there is no grant" must not pass just because RLS happens to refuse the same
//          write, otherwise adding a grant by mistake would go unnoticed. That is why there are two helpers.
//   23505  unique violation        23503  foreign key violation       23514  CHECK constraint violation
//   P0002  "no data found", which our own functions raise for "not yours" / "unknown"
//   P0001  a custom `raise exception` (the append-only trigger on security_events)
import assert from "node:assert/strict";

type PgError = { code?: string; message?: string; details?: string | null; hint?: string | null };
// Structurally compatible with what supabase-js returns, without importing its types.
export type DbResult<T = unknown> = { data: T | null; error: PgError | null };

// Describes a result for a failure message, without dumping a whole table.
function summarize(result: DbResult): string {
  return result.error ? `error ${result.error.code ?? "?"}: ${result.error.message}` : `data ${JSON.stringify(result.data)?.slice(0, 200)}`;
}

// The call worked. Returns the data so the test can go on to check it.
//
// The return type is `any` unless the caller names one (`assertOk<Row[]>(...)`). Why: the app has no generated
// database types, so supabase-js cannot know what a table's rows look like, and its own types for a single row end
// up unusable. In test code, where the next line is an assertion on the value, a plain `any` is clearer than
// fighting the library's generics.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function assertOk<T = any>(result: { data: unknown; error: PgError | null }, what: string): T {
  assert.equal(result.error, null, `${what}: expected success, got ${summarize(result as DbResult)}`);
  return result.data as T; // calls that return nothing (a void function, a delete) give null, and the test ignores it
}

// The database refused with exactly this SQLSTATE.
export function assertDbError(result: DbResult, code: string, what: string): void {
  assert.ok(result.error, `${what}: expected error ${code}, but it succeeded with ${summarize(result)}`);
  assert.equal(result.error.code, code, `${what}: expected error ${code}, got ${summarize(result)}`);
}

// "No privilege": the GRANT (or EXECUTE right) was never given, so the request is refused before row-level security
// is consulted. Use this to prove a table, column or function is closed to a role. It deliberately does NOT accept an
// RLS rejection, which has the same code but a different message (see the top of this file).
export function assertNoPrivilege(result: DbResult, what: string): void {
  assertDbError(result, "42501", what);
  assert.match(
    result.error?.message ?? "",
    /^permission denied/,
    `${what}: the code is 42501 but this is not a missing privilege (a row-level security rejection says "violates row-level security policy"); got ${summarize(result)}`,
  );
}

// "RLS rejected": the caller HAS the privilege but a row-level security policy refused the row being written.
// Use this to prove an insert/update is blocked by a policy (for example "only the owning company may add a listing").
export function assertRlsRejected(result: DbResult, what: string): void {
  assertDbError(result, "42501", what);
  assert.match(
    result.error?.message ?? "",
    /violates row-level security policy/,
    `${what}: the code is 42501 but this is not a row-level security rejection (a missing grant says "permission denied for ..."); got ${summarize(result)}`,
  );
}

// The call succeeded but matched nothing. This is how row-level security hides rows (a SELECT returns [],
// an UPDATE or DELETE touches 0 rows): there is no error to see, so the TEST has to look at the result.
export function assertNoRows(result: DbResult, what: string): void {
  assert.equal(result.error, null, `${what}: expected an empty result, got ${summarize(result)}`);
  const rows = Array.isArray(result.data) ? result.data : result.data == null ? [] : [result.data];
  assert.equal(rows.length, 0, `${what}: expected no rows, got ${summarize(result)}`);
}
