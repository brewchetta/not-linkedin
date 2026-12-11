// Small helpers shared by the Happy Hour pages (the files in this folder).
//
// A plain module (not a page, not a Server Action file), so it can export anything. It is only
// imported by Server Components, which is why it may use the server Supabase client.
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

// The signed-in viewer, or a redirect to the login page. Every Happy Hour page needs this: the
// board is for signed-in accounts only (the proxy also redirects, and the database functions
// return nothing to a signed-out caller, so this is a third layer, not the only one).
//   - `isCompany`: companies post under their own name only, so their forms hide the alias box;
//   - `name`: shown in that checkbox's label ("Post under a random alias instead of my name (Ada)").
export async function getViewer() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");
  const { data: me } = await supabase.from("accounts").select("account_type, display_name").eq("id", data.user.id).single();
  return {
    supabase,
    user: data.user,
    isCompany: me?.account_type === "company",
    name: me?.display_name ?? "",
  };
}

// Times are shown in US Eastern, like the news cards, and passed explicitly because this runs on
// the SERVER, whose own time zone could be anything.
const boardTimeFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
export function boardTime(iso: string): string {
  return boardTimeFormat.format(new Date(iso));
}

// A query-string value as one plain string, or undefined (Next gives `string | string[] | undefined`).
export function firstParam(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}
