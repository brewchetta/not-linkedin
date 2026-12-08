// Throw-away users for the tests.
//
// HOW A USER IS MADE
// We create the auth user with the service-role "admin" API and give it the same metadata the real sign-up form
// sends (account_type, handle, display_name). That fires the REAL database trigger `handle_new_user`, which
// creates the matching `accounts` row and the `people` or `companies` row, so the trigger is exercised every time
// and the user is exactly what a real sign-up produces. We pass `email_confirm: true` so no confirmation email is
// needed, then sign in to get a client that acts as that user.
//
// WHY RANDOM NAMES
// Every user gets a random handle and email, so tests never collide with each other, with the seed data (fixed
// ids starting 5eed0000-...), or with leftovers from an earlier run that crashed. Nothing depends on the database
// being empty.
//
// CLEANUP: exactly what is removed
// `cleanupUsers()` removes, for everything created in this process:
//   1. the auth users. Deleting one cascades (foreign keys with ON DELETE CASCADE) to the account, the person or
//      company row, work experiences, reviews, listings, screening sessions and so on;
//   2. the security-log rows whose `actor_id` is one of those users, and the security ALERTS whose `group_value` is one
//      of their ids (the log has no foreign key to users, so these would otherwise stay behind);
//   3. the log rows and alerts for any "group value" a test registered with `trackLogGroup(...)`. Some events have
//      no actor (a failed sign-in is grouped by an email or IP fingerprint, a budget event by its subject), so a
//      security test that makes such events must register the value it used, otherwise they are NOT cleaned up.
// Nothing else is removed. Register it once per test file: `after(cleanupUsers)`.
//
// CLEANUP IS FORGIVING AND HONEST
// It tries every deletion even if one fails, treats "already gone" as success (so calling it twice is safe), keeps
// the ids it could not remove so a retry can finish the job, and throws ONE error listing everything that failed.
import { randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, signIn } from "./clients.ts";

export type AccountKind = "person" | "company";

export type TestUser = {
  id: string; // the auth user id, which is also accounts.id / people.account_id / companies.account_id
  kind: AccountKind;
  handle: string;
  displayName: string;
  email: string;
  password: string;
  client: SupabaseClient; // signed in as this user
};

// Ids of everything created in this process, so cleanup knows what to remove.
const createdIds: string[] = [];
// Values (fingerprints, subjects) that security tests used to group events without an actor.
const trackedGroups: string[] = [];

async function createUser(kind: AccountKind, displayName?: string): Promise<TestUser> {
  const suffix = randomBytes(4).toString("hex");
  // accounts.handle must match ^[a-z0-9][a-z0-9-]{1,38}$ (lower-case letters, digits, dashes).
  const handle = `it-${kind}-${suffix}`;
  const email = `${handle}@integration.test`;
  const password = randomBytes(16).toString("hex");
  const name = displayName ?? `Test ${kind} ${suffix}`;

  const { data, error } = await adminClient().auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { account_type: kind, handle, display_name: name },
  });
  if (error || !data.user) throw new Error(`Could not create a test ${kind}: ${error?.message}`);
  createdIds.push(data.user.id);

  return { id: data.user.id, kind, handle, displayName: name, email, password, client: await signIn(email, password) };
}

// A person account (can have skills, work experience, write reviews, take interviews).
export function createPerson(displayName?: string): Promise<TestUser> {
  return createUser("person", displayName);
}

// A company account (can post jobs, see candidates, read its own screening results).
export function createCompany(displayName?: string): Promise<TestUser> {
  return createUser("company", displayName);
}

// Registers a value used to group security events that have no actor (an `ip_hash`, an `email_hash` or a `subject`),
// so `cleanupUsers()` removes those events and the alerts they opened. Call it with the SAME value the test inserted.
export function trackLogGroup(value: string): void {
  trackedGroups.push(value);
}

// Runs `remove` for EVERY id, even after a failure, and returns the ones that failed with the reason.
// `remove` returns null on success or an error message. A thrown error counts as a failure too.
// (Plain function, no database: tested directly in 00-smoke.test.ts.)
export async function removeEach(ids: string[], remove: (id: string) => Promise<string | null>): Promise<{ id: string; message: string }[]> {
  const failures: { id: string; message: string }[] = [];
  for (const id of ids) {
    try {
      const message = await remove(id);
      if (message) failures.push({ id, message });
    } catch (error) {
      failures.push({ id, message: error instanceof Error ? error.message : String(error) });
    }
  }
  return failures;
}

// Looks like a uuid (the log's `actor_id` column is a uuid, and a database error would follow if we compared it
// with something else).
const isUuid = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

// Removes everything the tests created (see the list at the top of this file). Safe to call twice.
export async function cleanupUsers(): Promise<void> {
  const ids = createdIds.splice(0); // take the lists and empty them
  const groups = trackedGroups.splice(0);
  if (ids.length === 0 && groups.length === 0) return;
  const admin = adminClient();
  const problems: string[] = [];

  // 1. The security log and its alerts. Only UPDATE is blocked on the log; the service role may DELETE.
  const actorIds = [...ids, ...groups.filter(isUuid)]; // actor_id is a uuid column, so only uuids may be compared with it
  const everyGroup = [...ids, ...groups];
  const logSteps: [label: string, run: () => PromiseLike<{ error: { message: string } | null }>][] = [];
  if (everyGroup.length > 0) logSteps.push(["alerts", () => admin.from("security_alerts").delete().in("group_value", everyGroup)]);
  if (actorIds.length > 0) logSteps.push(["events by actor", () => admin.from("security_events").delete().in("actor_id", actorIds)]);
  if (groups.length > 0) {
    logSteps.push(["events by ip fingerprint", () => admin.from("security_events").delete().in("ip_hash", groups)]);
    logSteps.push(["events by email fingerprint", () => admin.from("security_events").delete().in("email_hash", groups)]);
    logSteps.push(["events by subject", () => admin.from("security_events").delete().in("subject", groups)]);
  }
  let logFailed = false;
  for (const [label, run] of logSteps) {
    const { error } = await run();
    if (error) {
      logFailed = true;
      problems.push(`security log (${label}): ${error.message}`);
    }
  }

  // 2. The users themselves. A user that is already gone counts as removed, so a retry after a partial failure works.
  const failedUsers = await removeEach(ids, async (id) => {
    const { error } = await admin.auth.admin.deleteUser(id);
    if (!error) return null;
    return /not found/i.test(error.message) || error.status === 404 ? null : error.message;
  });
  for (const failure of failedUsers) problems.push(`user ${failure.id}: ${failure.message}`);

  // 3. Remember what is still left, so calling cleanup again can finish the job, then report everything at once.
  if (logFailed) {
    createdIds.push(...ids);
    trackedGroups.push(...groups);
  } else {
    createdIds.push(...failedUsers.map((failure) => failure.id));
  }
  if (problems.length > 0) throw new Error(`Cleanup did not finish:\n  ${problems.join("\n  ")}`);
}
