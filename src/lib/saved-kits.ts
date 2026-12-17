// Reads the signed-in account's own saved brand kits (table `brand_kits`, migration 0048) for the two pages that
// show them (Resources > Brand kit and Resources > Ad generator).
//
// `server-only`: it reads with the visitor's session cookie. NO ADMIN CLIENT: row level security
// (`owner_id = auth.uid()`) means this query can only ever return the caller's own kits, whatever the code asks for.
// A signed-out visitor, or any error, gives an empty list: the pages still work, they just show no saved kits.
import "server-only";
import { createClient } from "@/lib/supabase/server";
import { savedKitsFromRows, type SavedKit } from "@/lib/brand-kit-store";

export async function loadSavedKits(): Promise<SavedKit[]> {
  const supabase = await createClient();
  // Named columns (never `select *`), oldest first so the list keeps a stable order.
  const { data, error } = await supabase
    .from("brand_kits")
    .select("id, name, tagline, voice_notes, palette, font_pairing")
    .order("created_at", { ascending: true });
  if (error) return [];
  // Each row is re-validated: a kit is never used on trust (see brand-kit-store.ts).
  return savedKitsFromRows(data);
}
