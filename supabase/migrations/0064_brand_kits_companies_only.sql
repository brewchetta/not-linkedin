-- Migration 0064: only COMPANY accounts may save a brand kit (branch: claude/resources-corp-only).
--
-- WHY: the whole Resources section (brand kit, ad generator, cost estimator, design tools) became companies-only
--   (the owner's rule, Dec 23 2026). The pages and Server Actions check the account type, but `save_brand_kit`
--   (0048) can be called directly by anyone holding the public API key, without going through any page or
--   action. So the rule must live HERE too, inside the database: every rule lives in Postgres (CLAUDE.md).
--
-- WHAT CHANGES
--   * `save_brand_kit()` now also refuses a caller whose `accounts.account_type` is not exactly 'company', with
--     the same error code as "not signed in" (42501, insufficient_privilege), so the app's existing mapping
--     (`kitSaveErrorFromDb` in src/lib/brand-kit-store.ts) already treats it as "not allowed". Nothing is inserted.
--     Everything else about the function is unchanged: the owner is still ALWAYS `auth.uid()`, and the table's
--     CHECKs and the cap-of-3 trigger still apply.
--
-- WHAT DOES NOT CHANGE, ON PURPOSE (the owner's choice)
--   * People's EXISTING kits are kept, not deleted. They stay private to their owner as before (0048's
--     row level security: `owner_id = auth.uid()`), and their owner can still READ and DELETE them (the select
--     and delete grants and policies are untouched), so nobody is stuck with data they can't remove.
--   * No table, grant or policy changes. Only the one function is replaced.
--
-- WHY 'company' EXACTLY (not "anything but 'person'"): refusing whatever we don't recognise (a missing row, a
--   new account type added later) is the safe default when the question is "may this account do it?". The app
--   uses the same exact comparison (`canUseResources` in src/lib/resources.ts); a drift test reads this file.

create or replace function save_brand_kit(
  p_name text,
  p_tagline text,
  p_voice_notes text[],
  p_palette jsonb,
  p_font_pairing text
)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_id uuid;
begin
  if v_uid is null or not exists (select 1 from accounts where id = v_uid) then
    raise exception 'sign in to save a brand kit' using errcode = '42501';
  end if;
  -- NEW in 0064: companies only. Runs as the function's owner (security definer), so it can read the caller's
  -- account row whatever that row's own policies say; it reads ONLY the caller's row (`auth.uid()`), never
  -- one named by the caller.
  if not exists (select 1 from accounts where id = v_uid and account_type = 'company') then
    raise exception 'only company accounts can save a brand kit' using errcode = '42501';
  end if;
  insert into brand_kits (owner_id, name, tagline, voice_notes, palette, font_pairing)
  values (v_uid, p_name, p_tagline, p_voice_notes, p_palette, p_font_pairing)
  returning id into v_id;
  return v_id;
end
$$;

-- `create or replace` keeps the function's existing grants, but they are restated here so this file alone says
-- who may call it: signed-in users only, never anonymous visitors.
revoke execute on function save_brand_kit(text, text, text[], jsonb, text) from public, anon;
grant execute on function save_brand_kit(text, text, text[], jsonb, text) to authenticated;
