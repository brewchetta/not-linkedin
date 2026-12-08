// The three ways a test can talk to the database, mirroring the three kinds of caller the app has.
//
//   anonClient()      NOT signed in. Holds only the public "anon" key, like a stranger's browser. It must be able
//                     to see almost nothing.
//   signIn(...)       Signed in as one user. Requests carry that user's access token, so the database sees a
//                     normal `authenticated` caller and applies the real grants and row-level security (RLS).
//                     This is what almost every test should use: it is what an attacker with an account has.
//   adminClient()     The service-role key. It BYPASSES row-level security and may call service-only functions.
//                     Tests use it only to (a) create fixtures a user cannot create (a review, a screening
//                     session, a backdated timestamp) and (b) read the truth back to check what a user's
//                     request really did. Never use it to test a permission: it is allowed to do everything.
//
// All of them talk to the same URL, over HTTP, through PostgREST (the REST API in front of Postgres) and GoTrue
// (the sign-in service), so a test exercises the same path the app uses.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { integrationEnv } from "./env.ts";

// Tests share one connection config and never keep a login between runs.
const options = { auth: { persistSession: false, autoRefreshToken: false } } as const;

let admin: SupabaseClient | undefined;

// The service-role client (one shared instance). `integrationEnv()` is also the safety guard: it throws unless
// the URL is local.
export function adminClient(): SupabaseClient {
  if (!admin) {
    const { url, serviceRoleKey } = integrationEnv();
    admin = createClient(url, serviceRoleKey, options);
  }
  return admin;
}

// A client with no session: only the anon key.
export function anonClient(): SupabaseClient {
  const { url, anonKey } = integrationEnv();
  return createClient(url, anonKey, options);
}

// Signs in with an email and password and returns a client whose requests carry that user's token.
// Throws if the sign-in fails (a test setup problem, not something a test should assert on).
export async function signIn(email: string, password: string): Promise<SupabaseClient> {
  const { url, anonKey } = integrationEnv();
  const client = createClient(url, anonKey, options);
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw new Error(`Could not sign in as ${email}: ${error.message}`);
  return client;
}
