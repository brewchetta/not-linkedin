// Small assertion helpers for results from the Supabase JS client.
//
// WHY THEY EXIST
// `supabase-js` does not throw when the database says no: it RETURNS `{ data, error }`. A test that
// forgets to look at `error` passes silently, and a test that only checks `data` can't tell "the rule
// blocked me" from "the query was wrong". These helpers turn each of the outcomes we care about into one
// clear assertion with a readable failure message.
//
// The codes are Postgres SQLSTATEs, passed through by PostgREST in `error.code`:
//   42501  insufficient privilege: a missing GRANT, or a function the caller may not EXECUTE (security by privilege)
//   23505  unique violation        23503  foreign key violation       23514  CHECK constraint violation
//   P0002  "no data found", which our own functions raise for "not yours" / "unknown"
//   P0001  a custom `raise exception` (the append-only trigger on security_events)
import assert from "node:assert/strict";

type PgError = { code?: string; message?: string; details?: string | null; hint?: string | null };
// Structurally compatible with what supabase-js returns, without importing its types.
export type DbResult<T = unknown> = { data: T | null; error: PgError | null };

// Describes a result for a failure message, without dumping a whole table.
function describe(result: DbResult): string {
  const body = result.error ? `error ${result.error.code ?? "?"}: ${result.error.message}` : `data ${JSON.stringify(result.data)?.slice(0, 200)}`;
  return body;
}

// The call worked. Returns the data so the test can go on to check it.
//
// The return type is `any` unless the caller names one (`assertOk<Row[]>(...)`). Why: the app has no generated
// database types, so supabase-js cannot know what a table's rows look like, and its own types for a single row end
// up unusable. In test code, where the next line is an assertion on the value, a plain `any` is clearer than
// fighting the library's generics.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function assertOk<T = any>(result: { data: unknown; error: PgError | null }, what: string): T {
  assert.equal(result.error, null, `${what}: expected success, got ${describe(result as DbResult)}`);
  return result.data as T; // calls that return nothing (a void function, a delete) give null, and the test ignores it
}

// The database refused with exactly this SQLSTATE.
export function assertDbError(result: DbResult, code: string, what: string): void {
  assert.ok(result.error, `${what}: expected error ${code}, but it succeeded with ${describe(result)}`);
  assert.equal(result.error.code, code, `${what}: expected error ${code}, got ${describe(result)}`);
}

// "Permission denied" (42501): the privilege was never granted, so the request never even reached RLS.
export function assertDenied(result: DbResult, what: string): void {
  assertDbError(result, "42501", what);
}

// The call succeeded but matched nothing. This is how row-level security hides rows (a SELECT returns [],
// an UPDATE or DELETE touches 0 rows): there is no error to see, so the TEST has to look at the result.
export function assertNoRows(result: DbResult, what: string): void {
  assert.equal(result.error, null, `${what}: expected an empty result, got ${describe(result)}`);
  const rows = Array.isArray(result.data) ? result.data : result.data == null ? [] : [result.data];
  assert.equal(rows.length, 0, `${what}: expected no rows, got ${describe(result)}`);
}
