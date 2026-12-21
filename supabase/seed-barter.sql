-- Fictional Barter / Trade seed (migration 0051): lets you SEE the feature locally.
--
-- Safe to re-run. Like the other seed files, these people are fictional and must never be shown
-- on a public site. It opts three of the seeded people in at grid points around New York City
-- (the same 0.05 degree grid the database rounds real locations to) and gives two of them skills
-- the dashboard can find. Run it after seed.sql:
--   docker exec -i supabase_db_notlinkedin psql -U postgres < supabase/seed-barter.sql
-- (or pipe it into whatever psql your local database uses).
insert into skills (name) values ('Photography'), ('Video editing'), ('Copywriting')
on conflict (name) do nothing;

-- priya-raman: Manhattan, offers Photography and Video editing.
-- marcus-bell: Brooklyn (a few miles away), offers Copywriting.
-- hana-kobayashi: Hartford CT area (about 100 miles away), offers Photography.
insert into barter_profiles (account_id, lat, lng) values
  ('5eed0000-0000-4000-9000-000000000101', 40.75, -74.00),
  ('5eed0000-0000-4000-9000-000000000102', 40.65, -73.95),
  ('5eed0000-0000-4000-9000-000000000103', 41.75, -72.70)
on conflict (account_id) do update set lat = excluded.lat, lng = excluded.lng;

update people set barter_opt_in = true
where account_id in (
  '5eed0000-0000-4000-9000-000000000101',
  '5eed0000-0000-4000-9000-000000000102',
  '5eed0000-0000-4000-9000-000000000103'
);

insert into person_skills (person_id, skill_id)
select p.id, s.id
from (values
  ('5eed0000-0000-4000-9000-000000000101'::uuid, 'Photography'),
  ('5eed0000-0000-4000-9000-000000000101'::uuid, 'Video editing'),
  ('5eed0000-0000-4000-9000-000000000102'::uuid, 'Copywriting'),
  ('5eed0000-0000-4000-9000-000000000103'::uuid, 'Photography')
) as p(id, skill)
join skills s on s.name = p.skill
on conflict do nothing;
