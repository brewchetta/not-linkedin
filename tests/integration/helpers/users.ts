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
// CLEANUP
// `cleanupUsers()` deletes every user created in this process. Deleting the auth user cascades (foreign keys with
// ON DELETE CASCADE) to the account, the person or company row, work experiences, reviews, listings, screening
// sessions and so on. The security log has no foreign key to users, so its rows for those actors are removed
// explicitly. Register it once per test file: `after(cleanupUsers)`.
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

// Removes everything the tests created. Safe to call twice.
export async function cleanupUsers(): Promise<void> {
  const ids = createdIds.splice(0); // take the list and empty it
  if (ids.length === 0) return;
  const admin = adminClient();

  // The append-only log can still be DELETED from by the service role (only UPDATE is blocked).
  const logResult = await admin.from("security_events").delete().in("actor_id", ids);
  if (logResult.error) throw new Error(`Could not clean up the security log: ${logResult.error.message}`);

  for (const id of ids) {
    const { error } = await admin.auth.admin.deleteUser(id);
    if (error) throw new Error(`Could not delete test user ${id}: ${error.message}`);
  }
}
