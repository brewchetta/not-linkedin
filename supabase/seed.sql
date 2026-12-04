-- Test data: publicly traded companies for trying out the CNBC stock + news feature,
-- plus 10 employees per company, each with a work experience and an anonymous review
-- (company_reviews, migration 0009).
--
-- How to run it:
--   - Local Supabase: `supabase db reset` runs every migration and then this file
--     automatically (seed.sql is the Supabase CLI's convention).
--   - Hosted project: paste it into the SQL editor (or run it with psql). It is
--     safe to run more than once: it skips companies that already exist and just
--     re-applies their details.
--
-- Why insert into auth.users? In this app a company is not just a row in
-- `companies`: every account is a Supabase Auth user, and the `handle_new_user`
-- trigger (migration 0001) creates the matching `accounts` + `companies` rows from
-- the user's metadata. Inserting the auth user is therefore the same path a real
-- sign-up takes, so the data ends up exactly as the app expects it.
--
-- These accounts can NOT be logged into: they have no password (an empty
-- encrypted_password never matches anything). They exist only so their public
-- profiles at /p/<handle> can be viewed by any signed-in user. The emails use the
-- reserved `.test` domain, which can never receive real mail.
--
-- The tickers deliberately cover the cases the scraper handles:
--   NVDA, ADBE = plain US tickers
--   BRK-B      = share class written with a dash (CNBC calls it BRK.B; the scraper retries)
--   VOD-GB     = a foreign market (London), where CNBC itself uses the dash
--
-- The seeded reviews are FICTIONAL, written only to give the review feature realistic
-- data. Each company is skewed on purpose, with a couple of outliers that disagree:
--   NVIDIA             = positive  (mostly 4-5, one 3, one burned-out 1)
--   Berkshire Hathaway = positive  (calm and autonomous but lower pay/growth; one 2)
--   Adobe              = neutral   (mostly 3, with one glowing 5 and one 1)
--   Vodafone           = negative  (mostly 1-2, one 3, one happy 5)

-- ---------- 1. The auth users (the trigger creates accounts + companies) ----------
-- Fixed ids (instead of gen_random_uuid()) so re-running finds the same rows, and
-- `on conflict (id) do nothing` skips any that already exist.
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  -- Supabase Auth expects these to be '' rather than NULL; NULLs can break
  -- listing users in the dashboard.
  confirmation_token, recovery_token, email_change_token_new, email_change
)
select
  '00000000-0000-0000-0000-000000000000', s.id::uuid, 'authenticated', 'authenticated', s.email, '',
  '{"provider": "email", "providers": ["email"]}'::jsonb,
  -- The same metadata the sign-up form sends (see signUp in src/app/actions.ts).
  jsonb_build_object('account_type', 'company', 'handle', s.handle, 'display_name', s.name),
  now(), now(),
  '', '', '', ''
from (values
  ('5eed0000-0000-4000-8000-000000000001', 'nvidia@seed.notlinkedin.test',    'nvidia',             'NVIDIA'),
  ('5eed0000-0000-4000-8000-000000000002', 'adobe@seed.notlinkedin.test',     'adobe',              'Adobe'),
  ('5eed0000-0000-4000-8000-000000000003', 'berkshire@seed.notlinkedin.test', 'berkshire-hathaway', 'Berkshire Hathaway'),
  ('5eed0000-0000-4000-8000-000000000004', 'vodafone@seed.notlinkedin.test',  'vodafone',           'Vodafone')
) as s (id, email, handle, name)
on conflict (id) do nothing;

-- ---------- 2. Company details, including the stock ticker ----------
-- An UPDATE (not part of the insert) so re-running the file also refreshes these
-- details on companies that were seeded earlier.
update companies c
set industry = d.industry,
    size_range = d.size_range,
    website = d.website,
    location = d.location,
    description = d.description,
    stock_ticker = d.stock_ticker
from (values
  ('5eed0000-0000-4000-8000-000000000001', 'Semiconductors', '10,001+', 'https://www.nvidia.com', 'Santa Clara, CA',
   'Designs GPUs and AI computing platforms.', 'NVDA'),
  ('5eed0000-0000-4000-8000-000000000002', 'Software', '10,001+', 'https://www.adobe.com', 'San Jose, CA',
   'Makes creative, document and marketing software.', 'ADBE'),
  ('5eed0000-0000-4000-8000-000000000003', 'Conglomerate', '10,001+', 'https://www.berkshirehathaway.com', 'Omaha, NE',
   'Holding company that owns insurance, rail, energy and consumer businesses.', 'BRK-B'),
  ('5eed0000-0000-4000-8000-000000000004', 'Telecommunications', '10,001+', 'https://www.vodafone.com', 'Newbury, UK',
   'Mobile and broadband network operator.', 'VOD-GB')
) as d (id, industry, size_range, website, location, description, stock_ticker)
where c.account_id = d.id::uuid;

-- ---------- 2b. FEC links for the campaign-finance card (migration 0011) ----------
-- Which FEC records belong to each company. Only NVIDIA has a PAC id here (C00960070, its
-- employee PAC, checked against the FEC in Dec 2026); the others only list employer
-- spellings, and Vodafone (a UK company) is left unlinked on purpose so that the card's
-- "nothing linked" state can be seen too. Invented ids would show wrong data, so don't
-- add one unless you've looked it up on fec.gov/data/committees.
update companies c
set fec_committee_ids = d.committee_ids,
    donation_employer_names = d.employers
from (values
  ('5eed0000-0000-4000-8000-000000000001', array['C00960070'], array['NVIDIA', 'NVIDIA CORPORATION']),
  ('5eed0000-0000-4000-8000-000000000002', array[]::text[],    array['ADOBE', 'ADOBE INC']),
  ('5eed0000-0000-4000-8000-000000000003', array[]::text[],    array['BERKSHIRE HATHAWAY']),
  ('5eed0000-0000-4000-8000-000000000004', array[]::text[],    array[]::text[])
) as d (id, committee_ids, employers)
where c.account_id = d.id::uuid;

-- ---------- 3. The employee list (one temp table feeds sections 4-7) ----------
-- Each employee needs rows in four places (auth user, people details, work experience,
-- review), so we write the 40 of them ONCE here and let the next statements read from
-- it. A TEMP table lives only for this database session and is dropped at the end.
--
-- The three generated columns build the fixed ids from the employee number `n`
-- (company number * 100 + 1..10, e.g. 304 = Adobe's 4th employee). Fixed ids are what
-- make the seed safe to re-run: the same ids are found again instead of duplicated.
--   person_id / experience_id / review_id differ only in the 4th group (9000 / a000 / b000)
--   company_id matches the ids used in section 1 (...8000-00000000000<company_n>)
drop table if exists pg_temp.seed_employees;
create temp table seed_employees (
  n int primary key,
  company_n int not null,
  name text not null,
  handle text not null,
  location text not null,
  headline text not null,         -- shown on the person's profile
  job_title text not null,        -- the work experience title (also shown, anonymously, on the review)
  start_date date not null,
  end_date date,                  -- null = still works there
  overall int not null,           -- ratings are 1 (worst) to 5 (best)
  culture int not null,
  compensation int not null,
  work_life_balance int not null,
  management int not null,
  career_growth int not null,
  review_headline text not null,
  pros text not null,
  cons text not null,
  reviewed_at date not null,
  person_id uuid generated always as (('5eed0000-0000-4000-9000-' || lpad(n::text, 12, '0'))::uuid) stored,
  experience_id uuid generated always as (('5eed0000-0000-4000-a000-' || lpad(n::text, 12, '0'))::uuid) stored,
  review_id uuid generated always as (('5eed0000-0000-4000-b000-' || lpad(n::text, 12, '0'))::uuid) stored,
  company_id uuid generated always as (('5eed0000-0000-4000-8000-' || lpad(company_n::text, 12, '0'))::uuid) stored
);

insert into seed_employees
  (n, company_n, name, handle, location, headline, job_title, start_date, end_date,
   overall, culture, compensation, work_life_balance, management, career_growth,
   review_headline, pros, cons, reviewed_at)
values
  -- ===== NVIDIA (1): POSITIVE. Mostly 4-5, one 3, one burned-out outlier at 1. =====
  (101, 1, 'Priya Raman', 'priya-raman', 'Santa Clara, CA', 'Senior GPU Software Engineer at NVIDIA',
   'Senior GPU Software Engineer', '2021-03-01', null, 5, 5, 5, 3, 4, 5,
   'Hard problems, great people',
   'Genuinely hard problems, worked on with colleagues who are experts in their corner of the stack. Pay, including equity, is excellent, and engineers are trusted to make technical decisions.',
   'The pace is fast and priorities shift quickly. Some weeks around product launches are heavy.',
   '2026-10-14'),
  (102, 1, 'Marcus Bell', 'marcus-bell', 'Santa Clara, CA', 'Research scientist at NVIDIA',
   'Research Scientist', '2022-06-13', null, 5, 5, 5, 4, 5, 5,
   'Best place I have done applied research',
   'Direct access to the hardware and software teams means research ideas reach real products quickly. Leadership is technical and approachable.',
   'The company is so large now that finding the right team to talk to takes effort.',
   '2026-09-02'),
  (103, 1, 'Hana Kobayashi', 'hana-kobayashi', 'Austin, TX', 'Design verification engineer at NVIDIA',
   'Design Verification Engineer', '2019-09-09', null, 4, 4, 5, 3, 4, 4,
   'Rewarding work, demanding schedule',
   'Strong engineering culture and rigorous reviews, so you learn a lot. Pay and stock are very competitive.',
   'Tape-out deadlines mean long stretches of evenings. Work-life balance depends heavily on your team.',
   '2026-07-21'),
  (104, 1, 'Diego Alvarez', 'diego-alvarez', 'Remote, US', 'Former developer technology engineer at NVIDIA',
   'Developer Technology Engineer', '2020-02-17', '2025-11-28', 4, 5, 4, 4, 3, 4,
   'Solid years, I left for a startup',
   'Great mentors, interesting customers, and a brand that opens doors. Generous learning budget.',
   'Promotion cycles felt opaque, and my manager changed twice in three years.',
   '2026-02-10'),
  (105, 1, 'Sofia Lindqvist', 'sofia-lindqvist', 'Santa Clara, CA', 'Technical program manager at NVIDIA',
   'Technical Program Manager', '2023-01-23', null, 5, 5, 4, 4, 5, 4,
   'Collaborative and mission-driven',
   'People genuinely want to help each other. Clear goals and very little politics for a company this size.',
   'Cross-team dependencies can slow things down, and documentation is uneven.',
   '2026-05-18'),
  (106, 1, 'James Okafor', 'james-okafor', 'Seattle, WA', 'Senior systems software engineer at NVIDIA',
   'Senior Systems Software Engineer', '2018-04-02', null, 5, 4, 5, 4, 4, 5,
   'Eight years and still learning',
   'New technical challenges every year, a high engineering bar and great benefits. I am rarely bored.',
   'Internal tooling is sometimes behind what we build for customers.',
   '2026-11-03'),
  (107, 1, 'Mei Chen', 'mei-chen', 'Santa Clara, CA', 'Former compiler engineer at NVIDIA',
   'Compiler Engineer', '2021-08-16', '2026-06-30', 4, 4, 5, 3, 4, 4,
   'Great team, I left to relocate',
   'Smart colleagues and a supportive team. Compensation was well above market.',
   'There was no remote flexibility for my role, which is why I moved on.',
   '2026-08-05'),
  (108, 1, 'Omar Haddad', 'omar-haddad', 'Santa Clara, CA', 'Senior product manager at NVIDIA',
   'Senior Product Manager', '2020-11-02', null, 5, 5, 5, 4, 5, 5,
   'Moving fast with real impact',
   'Decisions get made quickly and the company backs bets on new markets. Leaders are close to the technology.',
   'Expectations are high, and it can feel like there is always a bigger goal to hit.',
   '2026-10-27'),
  (109, 1, 'Grace Nwosu', 'grace-nwosu', 'Austin, TX', 'Software QA engineer at NVIDIA',
   'Software QA Engineer', '2022-03-07', null, 3, 3, 4, 2, 3, 3,
   'Good pay, but my team is stretched thin',
   'Compensation and benefits are great and the people on my team are kind.',
   'Our QA group is understaffed for the number of releases. Overtime is expected near deadlines and growth paths for QA are unclear.',
   '2026-04-09'),
  -- Outlier: one team on permanent crunch.
  (110, 1, 'Tyler Brooks', 'tyler-brooks', 'Remote, US', 'Former software engineer at NVIDIA',
   'Software Engineer', '2023-05-15', '2025-12-12', 1, 2, 3, 1, 1, 2,
   'Burned out in under three years',
   'Pay is very high and some of my teammates were excellent.',
   'My team ran on permanent crunch with a constant stream of urgent asks. Feedback was rare and my manager rarely pushed back on unrealistic timelines. I left exhausted. Other teams may well be different.',
   '2026-01-20'),

  -- ===== Berkshire Hathaway (3): POSITIVE, lean and autonomous. Pay and growth are the
  --       weak spots. Mostly 4, one 5, one 3, one outlier at 2. =====
  (301, 3, 'Walter Haines', 'walter-haines', 'Omaha, NE', 'Senior underwriter at Berkshire Hathaway',
   'Senior Underwriter', '2015-05-04', null, 4, 5, 3, 5, 4, 3,
   'Calm, trusting, and long-term',
   'Managers give you real autonomy and trust you to do your job. Nobody watches the clock, and the long-term mindset is real.',
   'Pay is fair but not exciting, and there is little structure for moving up.',
   '2026-03-11'),
  (302, 3, 'Linda Park', 'linda-park', 'Omaha, NE', 'Senior accountant at Berkshire Hathaway',
   'Senior Accountant', '2018-09-10', null, 4, 4, 3, 5, 4, 3,
   'Great work-life balance',
   'Predictable hours, low politics and a culture of integrity. Very stable.',
   'Few perks and lean staffing, so you wear many hats. Slow to adopt new tools.',
   '2026-06-22'),
  (303, 3, 'Robert Nguyen', 'robert-nguyen', 'Omaha, NE', 'Investment analyst at Berkshire Hathaway',
   'Investment Analyst', '2020-01-13', null, 4, 5, 3, 4, 4, 3,
   'Learn how to think about businesses',
   'Exposure to how capital is allocated and what makes a business durable is unmatched. Leadership is generous with their time.',
   'A very small team, so openings are rare and the career ladder is flat.',
   '2026-09-30'),
  (304, 3, 'Elena Petrova', 'elena-petrova', 'Omaha, NE', 'Operations manager at Berkshire Hathaway',
   'Operations Manager', '2012-03-19', null, 5, 5, 4, 5, 5, 4,
   'A rare workplace with real trust',
   'Decentralised, so I run my operation as if it were my own. Honest leadership and no reorganisation of the month.',
   'There is little formal training or mentoring. You are expected to figure things out.',
   '2026-02-26'),
  (305, 3, 'Samuel Adeyemi', 'samuel-adeyemi', 'Omaha, NE', 'Former IT systems administrator at Berkshire Hathaway',
   'IT Systems Administrator', '2019-06-03', '2026-03-31', 4, 4, 3, 4, 3, 2,
   'Stable and low-pressure',
   'No pressure, good colleagues and a real respect for people''s time.',
   'Technology and security tooling lag behind other companies. There are few chances to learn modern stacks, so I left to build my skills.',
   '2026-04-15'),
  (306, 3, 'Katherine Moore', 'katherine-moore', 'Omaha, NE', 'Associate counsel at Berkshire Hathaway',
   'Associate Counsel', '2021-02-08', null, 4, 4, 3, 4, 4, 3,
   'Thoughtful, respectful, low drama',
   'Colleagues treat each other with respect and meetings are short. Good benefits, including a 401(k) match.',
   'Compensation tops out earlier than at law firms and there are few senior roles.',
   '2026-07-08'),
  (307, 3, 'Jamal Carter', 'jamal-carter', 'Omaha, NE', 'Claims specialist at Berkshire Hathaway',
   'Claims Specialist', '2022-10-17', null, 3, 4, 2, 4, 3, 3,
   'Fine, but pay lags',
   'Good colleagues and manageable hours.',
   'Pay is below what I see for the same role elsewhere and raises are small.',
   '2026-05-04'),
  (308, 3, 'Ingrid Solberg', 'ingrid-solberg', 'Omaha, NE', 'HR generalist at Berkshire Hathaway',
   'HR Generalist', '2017-04-24', null, 4, 4, 3, 5, 4, 3,
   'Trusting, but expect to be self-directed',
   'Autonomy, very low turnover and a culture where people are trusted to do the right thing.',
   'With such a small corporate staff there is little support infrastructure. You do most things yourself.',
   '2026-10-02'),
  (309, 3, 'Victor Mendes', 'victor-mendes', 'Omaha, NE', 'Former staff accountant at Berkshire Hathaway',
   'Staff Accountant', '2020-07-20', '2025-12-19', 4, 4, 3, 5, 3, 3,
   'Great first stop in my career',
   'I learned the fundamentals from patient senior colleagues and had real responsibility early.',
   'I wanted more mentorship and a visible path to the next level, so I moved on.',
   '2026-01-14'),
  -- Outlier: someone who needed structure and feedback.
  (310, 3, 'Rachel Goldberg', 'rachel-goldberg', 'Omaha, NE', 'Former communications specialist at Berkshire Hathaway',
   'Communications Specialist', '2022-08-01', '2026-09-15', 2, 3, 2, 4, 1, 1,
   'Not for people who want structure',
   'Kind coworkers and a calm environment.',
   'I was given almost no direction or feedback for months. Communications is not a priority here, so my work felt invisible and I had nowhere to grow.',
   '2026-10-20'),

  -- ===== Adobe (2): NEUTRAL. Mostly 3 (a few 2s and 4s), one glowing 5, one 1. =====
  (201, 2, 'Aisha Rahman', 'aisha-rahman', 'San Jose, CA', 'Software engineer at Adobe',
   'Software Engineer II', '2021-05-10', null, 3, 4, 3, 3, 3, 3,
   'Decent job, nothing special',
   'Good benefits, smart peers and a reasonable pace most of the year. A strong brand on a resume.',
   'Org changes happen often and priorities are reset, which makes long projects hard. Pay is middle of the pack for the Bay Area.',
   '2026-04-02'),
  (202, 2, 'Daniel Kim', 'daniel-kim', 'San Jose, CA', 'Senior product designer at Adobe',
   'Senior Product Designer', '2019-11-04', null, 3, 4, 3, 3, 3, 2,
   'Great craft, slow decisions',
   'Design is genuinely respected and the design community is strong.',
   'Many stakeholders make decisions slow, and a lot of time goes into alignment meetings.',
   '2026-08-18'),
  (203, 2, 'Fatima Zahra', 'fatima-zahra', 'Seattle, WA', 'Product manager at Adobe',
   'Product Manager', '2022-02-14', null, 3, 3, 3, 4, 3, 3,
   'Mixed experience depending on the org',
   'Well funded, with plenty of room to move teams internally. Colleagues are friendly.',
   'The experience varies enormously by org and manager, and there is bureaucracy around planning and reviews.',
   '2026-06-09'),
  (204, 2, 'Lucas Weber', 'lucas-weber', 'San Jose, CA', 'Former senior data analyst at Adobe',
   'Senior Data Analyst', '2020-08-24', '2026-02-28', 3, 3, 3, 4, 3, 2,
   'OK place to learn, not to grow',
   'Good work-life balance and flexible hours. Generous time off.',
   'Promotions are slow and tied to headcount, not performance. I outgrew my role.',
   '2026-03-24'),
  (205, 2, 'Chloe Martin', 'chloe-martin', 'Lehi, UT', 'Marketing manager at Adobe',
   'Marketing Manager', '2018-03-12', null, 4, 4, 4, 4, 4, 3,
   'Solid, stable employer',
   'A stable company with good benefits and flexible work arrangements. My manager is great.',
   'Compensation is fine, and progression is slower than it used to be.',
   '2026-09-14'),
  (206, 2, 'Ravi Patel', 'ravi-patel', 'San Jose, CA', 'Customer support engineer at Adobe',
   'Customer Support Engineer', '2021-09-27', null, 2, 2, 2, 3, 2, 2,
   'Underpaid and overlooked',
   'Nice people and good benefits.',
   'Support is treated as a cost centre: heavy ticket volume, thin staffing and little upward mobility. Pay was behind engineering roles at the same level.',
   '2026-05-27'),
  (207, 2, 'Emily Foster', 'emily-foster', 'Seattle, WA', 'Senior technical writer at Adobe',
   'Senior Technical Writer', '2017-07-17', null, 3, 4, 3, 3, 3, 3,
   'Comfortable and predictable',
   'Low stress and flexible, and I work with people I like.',
   'Layoff rumours come up every year, and big strategic bets change direction frequently.',
   '2026-11-11'),
  (208, 2, 'Noah Fischer', 'noah-fischer', 'San Jose, CA', 'Former security engineer at Adobe',
   'Security Engineer', '2022-04-04', '2026-08-31', 4, 4, 4, 4, 4, 3,
   'Good team, bureaucratic company',
   'A talented security team and a good tooling budget.',
   'Slow approvals and process overhead. I left for a smaller company where I could ship faster.',
   '2026-09-05'),
  -- Outlier: a glowing review.
  (209, 2, 'Zoe Campbell', 'zoe-campbell', 'San Jose, CA', 'Former principal designer at Adobe',
   'Principal Designer', '2014-01-06', '2026-05-29', 5, 5, 4, 5, 5, 5,
   'Fantastic leaders, best years of my career',
   'I had a manager who invested in me and a team that shared credit. Excellent mentorship, flexible work and real creative freedom.',
   'Pay is not top of market, and a lot depends on the luck of your org.',
   '2026-06-12'),
  -- Outlier: a harsh review.
  (210, 2, 'Brandon Hughes', 'brandon-hughes', 'Remote, US', 'Former solutions consultant at Adobe',
   'Solutions Consultant', '2023-01-09', '2025-12-05', 1, 1, 2, 2, 1, 1,
   'Unrealistic targets and no support',
   'The benefits were good while I was there.',
   'Quotas kept rising while territories shrank, and managers focused on pipeline numbers rather than helping. Several of my teammates left in the same quarter.',
   '2026-01-08'),

  -- ===== Vodafone (4): NEGATIVE. Mostly 1-2, one 3, one happy outlier at 5. =====
  (401, 4, 'Oliver Grant', 'oliver-grant', 'Newbury, UK', 'Senior network engineer at Vodafone',
   'Senior Network Engineer', '2016-02-01', null, 2, 2, 2, 3, 2, 2,
   'Good colleagues, poor leadership',
   'Talented engineers who care about customers, and a decent pension.',
   'Constant cost cutting and restructures. Fewer people do more work, and decisions from senior management change every few months.',
   '2026-02-05'),
  (402, 4, 'Amara Okeke', 'amara-okeke', 'Manchester, UK', 'Former customer care advisor at Vodafone',
   'Customer Care Advisor', '2023-03-06', '2026-03-20', 1, 2, 1, 2, 1, 1,
   'Targets over people',
   'A friendly team and good training at the start.',
   'A metrics-driven culture: call-time targets leave no room to actually solve customer problems. Pay is low for the stress, and shift patterns change at short notice.',
   '2026-04-01'),
  (403, 4, 'Harry Whitfield', 'harry-whitfield', 'Leeds, UK', 'Retail store manager at Vodafone',
   'Retail Store Manager', '2014-09-15', null, 2, 2, 2, 2, 3, 2,
   'Stretched thin',
   'Good colleagues in store, and a staff discount.',
   'Stores are understaffed and head office keeps adding targets. The bonus is hard to reach.',
   '2026-06-17'),
  (404, 4, 'Sanjana Iyer', 'sanjana-iyer', 'London, UK', 'Business analyst at Vodafone',
   'Business Analyst', '2020-10-12', null, 2, 3, 2, 3, 2, 2,
   'Heavy bureaucracy',
   'Flexible hybrid working and a decent holiday allowance.',
   'Layers of approvals mean simple changes take months. Reorganisations leave roles unclear and morale is low.',
   '2026-08-26'),
  (405, 4, 'Callum Reid', 'callum-reid', 'Leeds, UK', 'Former field technician at Vodafone',
   'Field Technician', '2018-05-21', '2026-01-30', 1, 1, 1, 2, 2, 1,
   'Underpaid and overworked',
   'A sense of independence out on the road.',
   'A heavy on-call burden, poor pay, equipment shortages, and managers who rarely visited the field.',
   '2026-02-18'),
  (406, 4, 'Isla Murray', 'isla-murray', 'London, UK', 'Enterprise account manager at Vodafone',
   'Enterprise Account Manager', '2019-04-08', null, 2, 2, 3, 2, 2, 2,
   'Targets keep moving',
   'A great product portfolio and big-name clients.',
   'Targets change mid-year and commission plans get rewritten, which makes it hard to trust the numbers. Frequent leadership changes.',
   '2026-07-30'),
  (407, 4, 'Tomasz Kowalski', 'tomasz-kowalski', 'Newbury, UK', 'Former software developer at Vodafone',
   'Software Developer', '2021-11-15', '2026-10-30', 3, 3, 3, 3, 3, 2,
   'Okay if you land on the right team',
   'My team was great, the work was interesting and the hybrid policy was flexible.',
   'Legacy systems, slow processes and little budget for training. Your experience depends heavily on your team.',
   '2026-11-10'),
  (408, 4, 'Beatrice Laurent', 'beatrice-laurent', 'London, UK', 'Former finance business partner at Vodafone',
   'Finance Business Partner', '2017-01-09', '2026-05-15', 1, 1, 2, 2, 1, 1,
   'I wanted out after the last restructure',
   'Good colleagues and a solid pension.',
   'Repeated redundancy rounds meant constant uncertainty. Workload kept rising as headcount fell, and leaders communicated very little.',
   '2026-06-01'),
  (409, 4, 'Dev Malhotra', 'dev-malhotra', 'Newbury, UK', 'Programme manager at Vodafone',
   'Programme Manager', '2022-06-27', null, 2, 2, 3, 2, 2, 2,
   'Slow, political, and tiring',
   'Interesting international projects and flexible working.',
   'Siloed teams compete for budget, steering committees never end, and there is little accountability at the top.',
   '2026-10-08'),
  -- Outlier: a graduate-scheme success story.
  (410, 4, 'Hannah Price', 'hannah-price', 'Newbury, UK', 'Graduate network engineer at Vodafone',
   'Graduate Network Engineer', '2023-09-04', null, 5, 5, 4, 5, 5, 4,
   'A fantastic graduate scheme',
   'The graduate programme is superb: rotations across teams, excellent mentors and real responsibility from the first month. Everyone I worked with wanted me to succeed.',
   'Older colleagues tell me life after the graduate scheme is tougher, with fewer opportunities.',
   '2026-11-19');

-- ---------- 4. The employees' auth users (the trigger creates accounts + people) ----------
-- Same pattern as the companies in section 1, but account_type is 'person'. These
-- can't be logged into either (empty password), and the emails use the reserved
-- `.test` domain.
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change_token_new, email_change
)
select
  '00000000-0000-0000-0000-000000000000', e.person_id, 'authenticated', 'authenticated',
  e.handle || '@seed.notlinkedin.test', '',
  '{"provider": "email", "providers": ["email"]}'::jsonb,
  jsonb_build_object('account_type', 'person', 'handle', e.handle, 'display_name', e.name),
  now(), now(),
  '', '', '', ''
from seed_employees e
on conflict (id) do nothing;

-- ---------- 5. Profile details ----------
-- The trigger only creates an empty `people` row, so fill in headline and location.
-- An UPDATE, so re-running the file refreshes them.
update people p
set headline = e.headline,
    location = e.location
from seed_employees e
where p.account_id = e.person_id;

-- ---------- 6. Work experiences ----------
-- One stint per employee at their company. This is what lets them review it: the
-- review's insert policy (migration 0009) requires a work experience at that company.
-- `end_date` null = current employee. `company_name` is copied from the company row,
-- as the app does when it links a work experience to a company profile.
insert into work_experiences
  (id, person_id, company_id, company_name, title, employment_type, start_date, end_date)
select
  e.experience_id, e.person_id, e.company_id, c.name, e.job_title, 'full_time', e.start_date, e.end_date
from seed_employees e
join companies c on c.account_id = e.company_id
on conflict (id) do update
  set title = excluded.title,
      start_date = excluded.start_date,
      end_date = excluded.end_date;

-- ---------- 7. The reviews ----------
-- This file runs with database-owner rights, so it skips the "insert grant + RLS
-- policy" a normal signed-in user would go through. `created_at` is fixed (not now())
-- so the seeded reviews are spread over the past year and re-running doesn't shuffle them.
-- `updated_at` is set to the same moment as `created_at` so none of them look "edited".
insert into company_reviews
  (id, company_id, reviewer_id, work_experience_id,
   overall_rating, culture_rating, compensation_rating,
   work_life_balance_rating, management_rating, career_growth_rating,
   headline, pros, cons, created_at, updated_at)
select
  e.review_id, e.company_id, e.person_id, e.experience_id,
  e.overall, e.culture, e.compensation, e.work_life_balance, e.management, e.career_growth,
  e.review_headline, e.pros, e.cons, e.reviewed_at, e.reviewed_at
from seed_employees e
on conflict (id) do update
  set overall_rating = excluded.overall_rating,
      culture_rating = excluded.culture_rating,
      compensation_rating = excluded.compensation_rating,
      work_life_balance_rating = excluded.work_life_balance_rating,
      management_rating = excluded.management_rating,
      career_growth_rating = excluded.career_growth_rating,
      headline = excluded.headline,
      pros = excluded.pros,
      cons = excluded.cons,
      created_at = excluded.created_at,
      updated_at = excluded.updated_at;

drop table seed_employees;
