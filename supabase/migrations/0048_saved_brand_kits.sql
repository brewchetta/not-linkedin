-- Saved brand kits: a signed-in person or company can keep up to 3 of the brand identity kits they made
-- on Resources > Brand kit, and use them in the Social ad generator (Resources > Ad generator).
-- Until now a kit lived only in the page; this is the first time a kit is stored.
--
-- WHO CAN DO WHAT
--   - A kit is PRIVATE. Only its owner can read it and only its owner can delete it (row level security,
--     `owner_id = auth.uid()`). Nobody else can see that a kit exists: no admin screen, no public page.
--   - Visitors who are not signed in have no privilege at all (anon).
--   - Nobody can INSERT or UPDATE a row directly: the table has no insert or update grant. The ONLY way to
--     add a kit is `save_brand_kit()` below, a `security definer` function that checks `auth.uid()` INSIDE
--     the database. Anyone holding the public API key can call a function directly, so every rule (the shape
--     of a kit, the cap of 3) lives here and not only in the Server Action. To change a kit you delete it
--     and save it again (the same minimal-privilege choice as `company_perks`, 0041).
--
-- THE SHAPE OF A KIT
--   The CHECKs repeat the rules of `parseBrandKit` in src/lib/creative-brief.ts (name 1-40, tagline 1-80,
--   3-5 voice notes of 1-100, exactly five colours one per role each `#rrggbb` with a name of 1-30, and a
--   font pairing from the fixed list of six). A drift test (src/lib/brand-kit-store.test.ts) reads THIS file
--   and checks the numbers and the font ids agree with the TypeScript. Text is stored exactly as the
--   validator cleaned it: no leading or trailing space and no control characters (so no line breaks).
--
-- THE CAP
--   At most 3 kits per account. A before-insert trigger takes a per-account advisory lock and counts, so two
--   requests at the same moment can't both slip under the limit. The 4th is refused with error 54000
--   (program_limit_exceeded, the same code as the perks and watchlist caps); the app turns it into a message.
--
-- WHAT IS NOT HERE ON PURPOSE
--   - No language screen (`screen_text`): a kit is never shown to another member. Its words only ever reach
--     the owner's own screen and, inside the DATA markers, the ad generator's prompt.
--   - No link between a kit and anything readable by others, so nothing here can point at one person.
--   - Ads made with a kit are NEVER stored. Only the kit is.
--   - Deleting an account deletes its kits (`on delete cascade`).

create table brand_kits (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references accounts (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 40 and name = btrim(name) and name !~ '[[:cntrl:]]'),
  tagline text not null check (char_length(tagline) between 1 and 80 and tagline = btrim(tagline) and tagline !~ '[[:cntrl:]]'),
  -- 3 to 5 short notes on how the brand sounds (checked by brand_kit_voice_ok below).
  voice_notes text[] not null,
  -- Exactly five colours, one per role (checked by brand_kit_palette_ok below). Stored in the order the
  -- validator uses (primary, secondary, accent, background, text); the app re-validates and re-orders on read.
  palette jsonb not null,
  -- An id from the fixed pairing list in src/lib/creative-brief.ts (FONT_PAIRINGS): never a free font name.
  font_pairing text not null check (font_pairing in ('poster', 'editorial', 'friendly', 'technical', 'classic', 'handmade')),
  created_at timestamptz not null default now()
);

-- "Show me my kits, oldest first" is the only lookup the app does.
create index brand_kits_owner on brand_kits (owner_id, created_at);

-- ---------- Shape checks that need more than one line ----------
-- Used by CHECK constraints, so they must be `immutable` and must never raise: a wrong shape returns false.

create function brand_kit_voice_ok(p_notes text[])
returns boolean
language sql immutable as $$
  select p_notes is not null
     and cardinality(p_notes) between 3 and 5
     and not exists (
       select 1 from unnest(p_notes) as n
       where n is null or char_length(n) not between 1 and 100 or n <> btrim(n) or n ~ '[[:cntrl:]]'
     )
$$;

create function brand_kit_palette_ok(p_palette jsonb)
returns boolean
language sql immutable as $$
  select case
    when p_palette is null or jsonb_typeof(p_palette) <> 'array' or jsonb_array_length(p_palette) <> 5 then false
    else (
      -- Five distinct roles, and every entry is an object with exactly the keys role, name and hex.
      select count(distinct e ->> 'role') = 5
         and coalesce(bool_and(
           case
             when jsonb_typeof(e) <> 'object' then false
             else (e - 'role' - 'name' - 'hex') = '{}'::jsonb
              and (e ->> 'role') in ('primary', 'secondary', 'accent', 'background', 'text')
              and (e ->> 'hex') ~ '^#[0-9a-f]{6}$'
              and jsonb_typeof(e -> 'name') = 'string'
              and char_length(e ->> 'name') between 1 and 30
              and (e ->> 'name') = btrim(e ->> 'name')
              and (e ->> 'name') !~ '[[:cntrl:]]'
           end
         ), false)
      from jsonb_array_elements(p_palette) as e
    )
  end
$$;

alter table brand_kits add constraint brand_kits_voice_ok check (brand_kit_voice_ok(voice_notes));
alter table brand_kits add constraint brand_kits_palette_ok check (brand_kit_palette_ok(palette));

-- ---------- The cap of 3 ----------
create function brand_kits_enforce_cap() returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- One account's saves are serialised, so two parallel requests can't both count 2 and both insert.
  perform pg_advisory_xact_lock(hashtextextended('brand-kit:' || new.owner_id::text, 0));
  if (select count(*) from brand_kits where owner_id = new.owner_id) >= 3 then
    raise exception 'too many brand kits' using errcode = '54000';
  end if;
  return new;
end;
$$;

create trigger brand_kits_cap before insert on brand_kits
  for each row execute function brand_kits_enforce_cap();

-- ---------- Privileges ----------
-- Supabase gives new tables broad default privileges; start from NOTHING and add only what is needed.
revoke all on brand_kits from anon, authenticated;
grant select on brand_kits to authenticated;
grant delete on brand_kits to authenticated;
-- No insert and no update grant: see `save_brand_kit`.

alter table brand_kits enable row level security;

-- ---------- Row Level Security ----------
create policy "read own kits" on brand_kits for select to authenticated using (owner_id = auth.uid());
create policy "delete own kits" on brand_kits for delete to authenticated using (owner_id = auth.uid());

-- ---------- The only way to add a kit ----------
-- Runs as the function's owner (so it may insert although the caller has no insert grant) but the row's
-- owner is ALWAYS `auth.uid()`: the caller can't save a kit for someone else, and a caller who is not signed in
-- gets 42501. A kit that breaks a rule is refused by the table CHECKs (23514); the 4th kit by the trigger (54000).
-- The caller passes the pieces of the kit; `id`, `owner_id` and `created_at` are never taken from the caller.
create function save_brand_kit(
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
  insert into brand_kits (owner_id, name, tagline, voice_notes, palette, font_pairing)
  values (v_uid, p_name, p_tagline, p_voice_notes, p_palette, p_font_pairing)
  returning id into v_id;
  return v_id;
end
$$;

revoke execute on function save_brand_kit(text, text, text[], jsonb, text) from public, anon;
grant execute on function save_brand_kit(text, text, text[], jsonb, text) to authenticated;
-- The shape helpers are only for the CHECK constraints, not something the API should offer.
revoke execute on function brand_kit_voice_ok(text[]) from public, anon, authenticated;
revoke execute on function brand_kit_palette_ok(jsonb) from public, anon, authenticated;
