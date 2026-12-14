-- seed-signups.sql: 12 fictional workshops and volunteer opportunities for the one-click signup
-- feature (migration 0033), plus a few signups so the counts, a full event and a closed event
-- can be seen. Loaded by `supabase db reset` / `npm run db:start` after seed.sql and seed-more.sql
-- (listed in `sql_paths` of supabase/config.jsonc). SAFE TO RE-RUN: an event is only created when
-- the same organizer has no event with that title yet, and signups use `on conflict do nothing`.
--
-- Everything here is invented (the organizers are the fictional seeded companies and people, the
-- events don't exist); never put it on a public site.
--
-- It needs migration 0032 (the `events` table and the closed helper `add_event`, which also makes
-- each event's board thread) and 0033 (signups), and the seeded accounts from seed-more.sql.
-- Start times are "N days from now" at the given hour, so after a reset the events are always
-- upcoming. (On a re-run later the old rows keep their old dates; reset to refresh them.)

-- ---------- 1. The events ----------
-- One row per event: who organizes it, the type, the text, when, where, industry, skills, capacity.
-- capacity NULL = unlimited. Organizer ids are the seeded fictional companies
-- (5eed0000-0000-4000-8000-...) and two seeded people (5eed0000-0000-4000-9000-...).
with new_events (organizer, kind, title, descr, days_ahead, hour, hours_long, place, online, industry, skills, cap) as (
  values
  ('5eed0000-0000-4000-8000-000000000035'::uuid, 'workshop', 'Portfolio Review Night',
   'Bring one project and get a friendly, honest review from two working designers. We look at layout, type and the story your work tells. Bring a laptop or printouts. Beginners welcome.',
   6, 18, 2, 'Paperkite Studio, 410 Mill Street', false, 'Design and branding', array['Figma','Graphic Design'], 12),
  ('5eed0000-0000-4000-8000-000000000052'::uuid, 'workshop', 'Spreadsheet to Dashboard in 90 Minutes',
   'A hands-on session: take a messy spreadsheet, clean it, and turn it into a dashboard you can show your manager. We use free tools only. Exercises provided.',
   10, 17, 2, NULL, true, 'Data analytics software', array['Excel','Data Analysis','SQL'], 40),
  ('5eed0000-0000-4000-8000-000000000048'::uuid, 'workshop', 'Spot the Phish: Email Security Basics',
   'Short, practical workshop on recognizing phishing emails, safe password habits and what to do after a click. No technical background needed. Great for small teams.',
   12, 12, 1, NULL, true, 'Cybersecurity', array['Cybersecurity','Information Security'], NULL),
  ('5eed0000-0000-4000-8000-000000000034'::uuid, 'workshop', 'Teaching Adults to Code: A Facilitator Workshop',
   'For anyone who mentors or trains career changers. We practice explaining loops and functions without jargon and plan a first-week lesson. Small room, lots of practice.',
   15, 10, 3, 'Lumen Classroom Labs, 88 Harbor Ave', false, 'Education technology', array['Public Speaking','Teaching','Python'], 8),
  ('5eed0000-0000-4000-8000-000000000032'::uuid, 'workshop', 'Intro to MIG Welding: Open Shop Saturday',
   'Learn the basics of MIG welding in a safe, supervised shop: setup, joints, and your first clean bead. Safety gear provided. Closed-toe shoes required.',
   18, 9, 4, 'Ironbridge Fabrication shop floor', false, 'Metal manufacturing', array['Welding','Fabrication'], 6),
  ('5eed0000-0000-4000-9000-000000000501'::uuid, 'workshop', 'Negotiating Your First Offer',
   'A frank, no-slides conversation about how to ask for more: what to say, what not to say, and how to practice. Bring a real offer (anonymized) if you have one.',
   21, 19, 2, NULL, true, NULL, array['Negotiation','Communication'], 25),
  ('5eed0000-0000-4000-8000-000000000044'::uuid, 'volunteering', 'Community Food Pantry: Saturday Sorting Shift',
   'Help sort and pack donations for about 150 families. Light lifting, friendly crew, snacks provided. No experience needed; sign in at the side door.',
   5, 9, 3, 'Open Door Community Fund, 12 Elm Court', false, 'Nonprofit', array['Teamwork','Logistics'], 20),
  ('5eed0000-0000-4000-8000-000000000046'::uuid, 'volunteering', 'Build Day: Repairs for a Neighbor',
   'Join a Stonebrook crew to repair porches and ramps for older homeowners. Skilled carpenters lead each team; tools and lunch provided. Ages 18 and up.',
   8, 8, 7, 'Meet at the Stonebrook yard, 301 Quarry Road', false, 'Construction', array['Carpentry','Construction'], 5),
  ('5eed0000-0000-4000-8000-000000000038'::uuid, 'volunteering', 'Solar for Schools: Install Helpers',
   'Help the Gridline crew prepare a rooftop solar install at a local elementary school: ground work, labeling, and cleanup. Safety briefing at the start.',
   11, 8, 6, 'Maple Grove Elementary', false, 'Solar energy', array['Electrical','Solar Installation'], 10),
  ('5eed0000-0000-4000-8000-000000000050'::uuid, 'volunteering', 'Blood Pressure Check Table at the Farmers Market',
   'Nurses and health aides welcome: staff a free blood pressure and wellness table. Hand out information, chat with neighbors, log nothing personal. Training provided at 8:30.',
   14, 9, 4, 'Riverside Farmers Market', false, 'Hospitals and health systems', array['Nursing','Patient Care'], 8),
  ('5eed0000-0000-4000-9000-000000000502'::uuid, 'volunteering', 'Resume Clinic for Job Seekers (Online)',
   'Give 30 minutes of one-on-one resume feedback to a local job seeker over video. A short guide is provided. A good first volunteering shift for anyone who reads resumes at work.',
   7, 18, 2, NULL, true, NULL, array['Resume Review','Mentoring'], NULL),
  ('5eed0000-0000-4000-8000-000000000037'::uuid, 'volunteering', 'Harvest Weekend at the Co-op Farm',
   'Pick, wash and box vegetables for the weekend delivery to local pantries. Work is outdoors and on your feet; bring water and a hat. Gloves provided.',
   4, 8, 5, 'Sunmeadow Farms, County Road 9', false, 'Agriculture', array['Agriculture','Teamwork'], 15)
)
select add_event(
  n.organizer, n.kind, n.title, n.descr,
  date_trunc('day', now()) + make_interval(days => n.days_ahead, hours => n.hour),
  date_trunc('day', now()) + make_interval(days => n.days_ahead, hours => n.hour + n.hours_long),
  n.place, n.online, n.industry, n.skills, n.cap
)
from new_events n
where exists (select 1 from accounts a where a.id = n.organizer) -- skip quietly if a seed file is missing
  and not exists (select 1 from events e where e.organizer_id = n.organizer and e.title = n.title);

-- ---------- 2. A few signups ----------
-- A deterministic spread: every event gets the first few seeded people (lowest ids first, so a
-- re-run picks the same ones, and never the organizer). Roughly half of each event's capacity (10 for unlimited ones).
-- The pantry shift (capacity 20) and the welding class (capacity 6) are made FULL on purpose so
-- the "full" state can be seen; one event is CLOSED to new signups (section 3).
insert into event_signups (event_id, account_id)
select e.id, p.id
from events e
cross join lateral (
  select a.id,
         row_number() over (order by a.id) as rn
  from accounts a
  where a.id::text like '5eed0000-0000-4000-9000-%'
    and a.id <> e.organizer_id
) p
where e.organizer_id::text like '5eed0000-%'
  and e.event_type in ('workshop', 'volunteering')
  and e.title in (
    'Portfolio Review Night', 'Spreadsheet to Dashboard in 90 Minutes', 'Spot the Phish: Email Security Basics',
    'Teaching Adults to Code: A Facilitator Workshop', 'Intro to MIG Welding: Open Shop Saturday',
    'Negotiating Your First Offer', 'Community Food Pantry: Saturday Sorting Shift',
    'Build Day: Repairs for a Neighbor', 'Solar for Schools: Install Helpers',
    'Blood Pressure Check Table at the Farmers Market', 'Resume Clinic for Job Seekers (Online)',
    'Harvest Weekend at the Co-op Farm'
  )
  and p.rn <= case e.title
    when 'Intro to MIG Welding: Open Shop Saturday' then 6          -- = capacity: FULL
    when 'Community Food Pantry: Saturday Sorting Shift' then 20    -- = capacity: FULL
    when 'Build Day: Repairs for a Neighbor' then 3
    when 'Teaching Adults to Code: A Facilitator Workshop' then 4
    else coalesce(least(e.capacity / 2, 12), 10)
  end
on conflict do nothing;

-- ---------- 3. One event closed to new signups ----------
-- The solar install day: the organizer has stopped taking new volunteers (people already in keep
-- their place). The closure is "done by" its organizer.
insert into event_signup_closures (event_id, closed_by)
select e.id, e.organizer_id from events e
where e.title = 'Solar for Schools: Install Helpers' and e.organizer_id = '5eed0000-0000-4000-8000-000000000038'
on conflict do nothing;
