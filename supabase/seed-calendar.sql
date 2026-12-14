-- Sample calendar events for December 2026 (fictional; for looking at the community calendar).
--
-- Run by `supabase db reset` (listed after seed-more.sql in supabase/config.jsonc, because it needs
-- those accounts) and can be pasted into the SQL editor. SAFE TO RE-RUN: an event is skipped when
-- its organizer already has an event with the same title.
--
-- What it makes: 27 events (Dec 16 to Dec 30) organized by the fictional seed accounts, mixing
-- people and companies. Days with OVERLAPPING events: Dec 16, 17, 18, 21, 30 and, to see a crowded
-- day, Dec 23 with FIFTEEN events. Times are US Eastern (EST, UTC-5, written as -05).
-- Each event goes through add_event (migration 0032), so it also gets its board thread.
-- Skills are made up of ordinary skill names; unknown ones are added to `skills`.
-- Never run this on a public site: everything here is invented.
do $$
declare
  r record;
  v_org uuid;
begin
  for r in
    select * from (values
  ('p', 1, 'workshop', 'SQL for Analysts: Joins Without Tears', 'SQL for Analysts: Joins Without Tears. A friendly, open-to-everyone session. Everything about this event is fictional sample data for the calendar.', '2026-12-16 18:00:00-05', '2026-12-16 20:00:00-05', 'Downtown Library, Room B', false, 'Technology', null, array['SQL','Data Analysis'], 30),
  ('c', 2, 'volunteering', 'Neighborhood Park Cleanup', 'Neighborhood Park Cleanup. A friendly, open-to-everyone session. Everything about this event is fictional sample data for the calendar.', '2026-12-16 18:30:00-05', '2026-12-16 20:30:00-05', 'Riverside Park gate', false, 'Nonprofit', null, array['Teamwork','Logistics'], 40),
  ('p', 3, 'office_hours', 'Mock Interview Night', 'Mock Interview Night. A friendly, open-to-everyone session. Everything about this event is fictional sample data for the calendar.', '2026-12-16 19:00:00-05', '2026-12-16 21:00:00-05', null, true, 'Education', null, array['Interviewing','Communication'], 12),
  ('p', 4, 'office_hours', 'Career Switchers Q&A', 'Career Switchers Q&A. A friendly, open-to-everyone session. Everything about this event is fictional sample data for the calendar.', '2026-12-17 12:00:00-05', '2026-12-17 13:00:00-05', null, true, 'Education', null, array['Career Planning'], null),
  ('c', 5, 'workshop', 'Lunch and Learn: Cloud Basics', 'Lunch and Learn: Cloud Basics. A friendly, open-to-everyone session. Everything about this event is fictional sample data for the calendar.', '2026-12-17 12:30:00-05', '2026-12-17 13:30:00-05', 'Online', true, 'Technology', null, array['AWS','Cloud Computing'], 100),
  ('c', 6, 'career', 'Engineering Hiring Day', 'Engineering Hiring Day. A friendly, open-to-everyone session. Everything about this event is fictional sample data for the calendar.', '2026-12-18 10:00:00-05', '2026-12-18 16:00:00-05', 'Company HQ, lobby entrance', false, 'Technology', null, array['Software Engineering','Python'], 80),
  ('p', 7, 'collab', 'Open Source Collab Sprint', 'Open Source Collab Sprint. A friendly, open-to-everyone session. Everything about this event is fictional sample data for the calendar.', '2026-12-18 13:00:00-05', '2026-12-18 17:00:00-05', null, true, 'Technology', null, array['Git','JavaScript'], null),
  ('p', 8, 'office_hours', 'Resume Teardown Hour', 'Resume Teardown Hour. A friendly, open-to-everyone session. Everything about this event is fictional sample data for the calendar.', '2026-12-18 14:00:00-05', '2026-12-18 15:00:00-05', null, true, 'Education', null, array['Resume Writing'], 10),
  ('c', 9, 'volunteering', 'Shelter Meal Prep Shift', 'Shelter Meal Prep Shift. A friendly, open-to-everyone session. Everything about this event is fictional sample data for the calendar.', '2026-12-21 16:00:00-05', '2026-12-21 19:00:00-05', 'Hope Street Shelter kitchen', false, 'Nonprofit', null, array['Cooking','Teamwork'], 20),
  ('p', 10, 'workshop', 'Public Speaking Practice Circle', 'Public Speaking Practice Circle. A friendly, open-to-everyone session. Everything about this event is fictional sample data for the calendar.', '2026-12-21 17:00:00-05', '2026-12-21 18:30:00-05', 'Community Center, Room 2', false, 'Education', null, array['Public Speaking','Communication'], 16),
  ('c', 11, 'volunteering', 'Early Bird Food Drive Sorting', 'Early Bird Food Drive Sorting. A friendly, open-to-everyone session. Everything about this event is fictional sample data for the calendar.', '2026-12-23 08:00:00-05', '2026-12-23 10:00:00-05', 'Eastside Food Bank', false, 'Nonprofit', null, array['Logistics','Teamwork'], 25),
  ('p', 12, 'office_hours', 'Morning Salary Negotiation Clinic', 'Morning Salary Negotiation Clinic. A friendly, open-to-everyone session. Everything about this event is fictional sample data for the calendar.', '2026-12-23 08:30:00-05', '2026-12-23 09:30:00-05', null, true, 'Finance', null, array['Negotiation'], 8),
  ('c', 13, 'workshop', 'Intro to Welding Safety', 'Intro to Welding Safety. A friendly, open-to-everyone session. Everything about this event is fictional sample data for the calendar.', '2026-12-23 09:00:00-05', '2026-12-23 12:00:00-05', 'Trades Training Center', false, 'Manufacturing', null, array['Welding','Workplace Safety'], 14),
  ('p', 14, 'collab', 'Podcast Co-Hosts Wanted', 'Podcast Co-Hosts Wanted. A friendly, open-to-everyone session. Everything about this event is fictional sample data for the calendar.', '2026-12-23 09:30:00-05', '2026-12-23 11:00:00-05', null, true, 'Media', null, array['Audio Editing','Writing'], null),
  ('p', 15, 'workshop', 'Spreadsheet Formulas Bootcamp', 'Spreadsheet Formulas Bootcamp. A friendly, open-to-everyone session. Everything about this event is fictional sample data for the calendar.', '2026-12-23 10:00:00-05', '2026-12-23 12:00:00-05', null, true, 'Finance', null, array['Excel','Data Analysis'], 60),
  ('c', 16, 'career', 'Healthcare Careers Open House', 'Healthcare Careers Open House. A friendly, open-to-everyone session. Everything about this event is fictional sample data for the calendar.', '2026-12-23 10:30:00-05', '2026-12-23 12:30:00-05', 'Memorial Clinic atrium', false, 'Healthcare', null, array['Nursing','Patient Care'], 50),
  ('p', 17, 'office_hours', 'UX Portfolio Feedback', 'UX Portfolio Feedback. A friendly, open-to-everyone session. Everything about this event is fictional sample data for the calendar.', '2026-12-23 11:00:00-05', '2026-12-23 12:00:00-05', null, true, 'Design', null, array['Figma','UX Design'], 6),
  ('p', 18, 'workshop', 'Lunchtime Python for Beginners', 'Lunchtime Python for Beginners. A friendly, open-to-everyone session. Everything about this event is fictional sample data for the calendar.', '2026-12-23 12:00:00-05', '2026-12-23 13:30:00-05', 'Library Computer Lab', false, 'Technology', null, array['Python'], 20),
  ('c', 19, 'volunteering', 'Holiday Gift Wrapping for Seniors', 'Holiday Gift Wrapping for Seniors. A friendly, open-to-everyone session. Everything about this event is fictional sample data for the calendar.', '2026-12-23 12:30:00-05', '2026-12-23 14:30:00-05', 'Maple Court Senior Home', false, 'Nonprofit', null, array['Teamwork','Customer Service'], 30),
  ('p', 20, 'collab', 'Hackathon Team Matchmaking', 'Hackathon Team Matchmaking. A friendly, open-to-everyone session. Everything about this event is fictional sample data for the calendar.', '2026-12-23 13:00:00-05', '2026-12-23 15:00:00-05', null, true, 'Technology', null, array['JavaScript','Product Management'], null),
  ('c', 21, 'workshop', 'Grant Writing Basics', 'Grant Writing Basics. A friendly, open-to-everyone session. Everything about this event is fictional sample data for the calendar.', '2026-12-23 14:00:00-05', '2026-12-23 16:00:00-05', 'Online', true, 'Nonprofit', null, array['Grant Writing','Writing'], 40),
  ('c', 22, 'office_hours', 'Ask a Hiring Manager Anything', 'Ask a Hiring Manager Anything. A friendly, open-to-everyone session. Everything about this event is fictional sample data for the calendar.', '2026-12-23 15:00:00-05', '2026-12-23 16:00:00-05', null, true, 'Retail', null, array['Interviewing','Management'], 25),
  ('p', 23, 'career', 'After-Work Networking Mixer', 'After-Work Networking Mixer. A friendly, open-to-everyone session. Everything about this event is fictional sample data for the calendar.', '2026-12-23 16:00:00-05', '2026-12-23 18:00:00-05', 'The Corner Cafe', false, 'Business', null, array['Networking'], 70),
  ('c', 24, 'volunteering', 'Candlelight Coat Collection', 'Candlelight Coat Collection. A friendly, open-to-everyone session. Everything about this event is fictional sample data for the calendar.', '2026-12-23 17:30:00-05', '2026-12-23 19:30:00-05', 'Town Square', false, 'Nonprofit', null, array['Logistics'], null),
  ('p', 25, 'workshop', 'Evening Data Visualization Lab', 'Evening Data Visualization Lab. A friendly, open-to-everyone session. Everything about this event is fictional sample data for the calendar.', '2026-12-23 19:00:00-05', '2026-12-23 21:00:00-05', null, true, 'Technology', null, array['Tableau','Data Analysis'], 35),
  ('p', 26, 'workshop', 'New Year Career Planning Workshop', 'New Year Career Planning Workshop. A friendly, open-to-everyone session. Everything about this event is fictional sample data for the calendar.', '2026-12-30 11:00:00-05', '2026-12-30 12:30:00-05', 'Community College, Hall A', false, 'Education', null, array['Career Planning','Goal Setting'], 45),
  ('c', 27, 'volunteering', 'Winter Coat Giveaway Helpers', 'Winter Coat Giveaway Helpers. A friendly, open-to-everyone session. Everything about this event is fictional sample data for the calendar.', '2026-12-30 11:30:00-05', '2026-12-30 13:00:00-05', 'Union Station', false, 'Nonprofit', null, array['Customer Service','Teamwork'], 25)
    ) as t(kind, n, etype, title, descr, starts, ends, loc, online, industry, unused, skills, cap)
  loop
    -- The n-th seed person (ids 5eed0000-0000-4000-9000-...) or company (5eed0000-0000-4000-8000-...).
    select id into v_org from accounts
    where id::text like case when r.kind = 'p' then '5eed0000-0000-4000-9000-%' else '5eed0000-0000-4000-8000-%' end
    order by id offset r.n - 1 limit 1;
    continue when v_org is null;
    continue when exists (select 1 from events e where e.organizer_id = v_org and e.title = r.title);
    perform add_event(v_org, r.etype, r.title, r.descr, r.starts::timestamptz, r.ends::timestamptz,
                      r.loc, r.online, r.industry, r.skills, r.cap);
  end loop;
end
$$;
