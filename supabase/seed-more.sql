-- More test data: 50 companies across many industries, 150 people who work (or used to
-- work) at them, and 100 job listings. Runs AFTER `seed.sql` (see `sql_paths` in
-- supabase/config.jsonc) and does not touch anything it created.
--
-- What is in here
--   * 50 companies: 24 REAL, publicly traded ones (real names, real stock tickers, so the
--     CNBC stock card has something to show) and 26 FICTIONAL private ones (no ticker, so
--     the "not publicly traded" card shows). Industries range from software and hospitals to
--     welding shops, farms, hotels and nonprofits, so search, recommendations and matching
--     can be tried on more than tech.
--   * 150 people with a headline, a location, one main job at one of those companies (a few
--     have already left it, one is an internship), usually one earlier job, and 4-6 skills.
--     About half have turned on "let companies find me" (`open_to_matches`), so a company
--     owner looking at one of its job pages sees candidates.
--   * 3 to 6 anonymous company reviews for EVERY company (about 170 in all, generated from phrase
--     pools, see section 9), so every company has the 3 reviews it needs for a company score and a
--     place on the front-page scoreboard. Reviewers are existing people: the 18 companies that had
--     only two employees get one more reviewer, a person who used to work there (section 6b).
--   * 100 job listings (every company has at least one) whose descriptions follow the layout
--     the matcher understands ("## Requirements" / "## Nice to have"), so /matches, the
--     candidate ranking on /jobs/<id> and the chatbot's recommendations work on them.
--
-- EVERYTHING HERE IS FICTIONAL EXCEPT THE COMPANY NAMES AND TICKERS. The people, their jobs,
-- and above all the job openings are invented test data: the real companies have not posted
-- these jobs and are not connected to this project. Fictional company names were made up and
-- may coincide with a real business by accident. Do not put this data on a public site.
--
-- How to run it
--   - Local Supabase: `supabase db reset` (or `npm run db:reset`) runs every migration, then
--     `seed.sql`, then this file.
--   - Hosted project: paste it into the SQL editor AFTER seed.sql. Do that only on purpose:
--     the hosted project is real (security audit F21 says development should not use it).
--   - Safe to run more than once: fixed ids plus `on conflict` mean a second run updates the
--     same rows instead of adding new ones.
--
-- Same technique as seed.sql, in short: we insert rows into auth.users, and the
-- `handle_new_user` trigger (migration 0001) creates the matching `accounts` + `people` /
-- `companies` rows from the metadata, exactly like a real sign-up. These accounts have no
-- password, so nobody can log in as them, and their emails use the reserved `.test` domain.
--
-- Fixed ids (so a re-run finds the same rows). The 4th group tells the kinds apart:
--   8000 = companies (company number n = 5..54; 1..4 belong to seed.sql)
--   9000 = people    (n = 501..650; seed.sql uses 101..410)
--   a000 = the person's main job, a100 = their earlier job
--   c000 = job listings (n = 1..100)
--
-- The tests under tests/integration look for seeded people by the `5eed0000-0000-4000-9000-`
-- prefix to check that the chatbot never leaks them, so keep that prefix for any new person.

-- ---------- 1. The companies (written once, read by the statements further down) ----------
-- A TEMP table lives only for this database session and is dropped at the end. The generated
-- column builds the account id from the company number `n`.
drop table if exists pg_temp.seed_companies;
create temp table seed_companies (
  n int primary key,
  handle text not null,            -- the /p/<handle> address: lowercase letters, digits, dashes
  name text not null,
  industry text not null,          -- free text, at most 80 characters (migration 0014)
  size_range text not null,        -- free text, e.g. '11-50'
  website text not null,
  location text not null,
  description text not null,
  stock_ticker text,               -- null = privately held, no stock card
  company_id uuid generated always as (('5eed0000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid) stored
);

insert into seed_companies (n, handle, name, industry, size_range, website, location, description, stock_ticker) values
  -- ===== Real, publicly traded companies (real tickers) =====
  (5,  'microsoft', 'Microsoft', 'Software', '10,001+', 'https://www.microsoft.com', 'Redmond, WA',
   'Develops software, cloud services and devices for consumers and businesses.', 'MSFT'),
  (6,  'salesforce', 'Salesforce', 'Software', '10,001+', 'https://www.salesforce.com', 'San Francisco, CA',
   'Makes cloud software for sales, customer service, marketing and data.', 'CRM'),
  (7,  'walmart', 'Walmart', 'Retail', '10,001+', 'https://www.walmart.com', 'Bentonville, AR',
   'Runs large retail stores and online shopping, backed by a big distribution network.', 'WMT'),
  (8,  'target', 'Target', 'Retail', '10,001+', 'https://www.target.com', 'Minneapolis, MN',
   'General merchandise retailer with stores and online ordering across the United States.', 'TGT'),
  (9,  'johnson-and-johnson', 'Johnson & Johnson', 'Healthcare', '10,001+', 'https://www.jnj.com', 'New Brunswick, NJ',
   'Healthcare company focused on pharmaceuticals and medical technology.', 'JNJ'),
  (10, 'pfizer', 'Pfizer', 'Pharmaceuticals', '10,001+', 'https://www.pfizer.com', 'New York, NY',
   'Develops and manufactures medicines and vaccines.', 'PFE'),
  (11, 'hca-healthcare', 'HCA Healthcare', 'Hospitals and health systems', '10,001+', 'https://hcahealthcare.com', 'Nashville, TN',
   'Operates hospitals and outpatient care centers.', 'HCA'),
  (12, 'jpmorgan-chase', 'JPMorgan Chase', 'Banking', '10,001+', 'https://www.jpmorganchase.com', 'New York, NY',
   'Large bank offering consumer banking, investment banking and asset management.', 'JPM'),
  (13, 'visa', 'Visa', 'Financial services', '10,001+', 'https://www.visa.com', 'San Francisco, CA',
   'Operates a global payments network that connects consumers, merchants and banks.', 'V'),
  (14, 'caterpillar', 'Caterpillar', 'Heavy machinery', '10,001+', 'https://www.caterpillar.com', 'Irving, TX',
   'Builds construction and mining equipment, engines and turbines.', 'CAT'),
  (15, 'boeing', 'Boeing', 'Aerospace and defense', '10,001+', 'https://www.boeing.com', 'Arlington, VA',
   'Designs and builds commercial aircraft, defense systems and spacecraft.', 'BA'),
  (16, 'ford-motor-company', 'Ford Motor Company', 'Automotive', '10,001+', 'https://www.ford.com', 'Dearborn, MI',
   'Designs and builds cars, trucks and electric vehicles.', 'F'),
  (17, 'tesla', 'Tesla', 'Automotive and clean energy', '10,001+', 'https://www.tesla.com', 'Austin, TX',
   'Makes electric vehicles, batteries and solar products.', 'TSLA'),
  (18, 'exxonmobil', 'ExxonMobil', 'Oil and gas', '10,001+', 'https://corporate.exxonmobil.com', 'Spring, TX',
   'Finds, produces and refines oil and natural gas, and makes chemicals.', 'XOM'),
  (19, 'nextera-energy', 'NextEra Energy', 'Utilities and renewables', '10,001+', 'https://www.nexteraenergy.com', 'Juno Beach, FL',
   'Electric utility holding company and a large producer of wind and solar power.', 'NEE'),
  (20, 'procter-and-gamble', 'Procter & Gamble', 'Consumer goods', '10,001+', 'https://us.pg.com', 'Cincinnati, OH',
   'Makes household and personal care brands.', 'PG'),
  (21, 'nike', 'Nike', 'Apparel and footwear', '10,001+', 'https://www.nike.com', 'Beaverton, OR',
   'Designs and sells athletic footwear, apparel and equipment.', 'NKE'),
  (22, 'starbucks', 'Starbucks', 'Restaurants and food service', '10,001+', 'https://www.starbucks.com', 'Seattle, WA',
   'Coffeehouse chain with company-operated and licensed stores worldwide.', 'SBUX'),
  (23, 'marriott-international', 'Marriott International', 'Hospitality', '10,001+', 'https://www.marriott.com', 'Bethesda, MD',
   'Franchises and manages hotels and resorts under many brands.', 'MAR'),
  (24, 'ups', 'UPS', 'Logistics and delivery', '10,001+', 'https://www.ups.com', 'Atlanta, GA',
   'Package delivery and supply chain company.', 'UPS'),
  (25, 'walt-disney-company', 'The Walt Disney Company', 'Media and entertainment', '10,001+', 'https://thewaltdisneycompany.com', 'Burbank, CA',
   'Film, television, streaming and theme park company.', 'DIS'),
  (26, 'coursera', 'Coursera', 'Education technology', '1,001-5,000', 'https://www.coursera.org', 'Mountain View, CA',
   'Online learning platform with courses and degrees from universities and companies.', 'COUR'),
  (27, 'cbre', 'CBRE', 'Commercial real estate', '10,001+', 'https://www.cbre.com', 'Dallas, TX',
   'Commercial real estate services and investment firm.', 'CBRE'),
  (28, 'deere-and-company', 'Deere & Company', 'Agricultural equipment', '10,001+', 'https://www.deere.com', 'Moline, IL',
   'Builds farm, construction and lawn equipment.', 'DE'),

  -- ===== Fictional private companies (no ticker; `.example` is a reserved, unregistrable domain) =====
  (29, 'brightwell-dental', 'Brightwell Dental Group', 'Dental care', '201-500', 'https://www.brightwelldental.example', 'Columbus, OH',
   'Family dental offices across central Ohio.', null),
  (30, 'cedar-and-sage', 'Cedar & Sage Kitchens', 'Restaurants and food service', '51-200', 'https://www.cedarandsage.example', 'Asheville, NC',
   'Locally minded restaurant group with five farm-to-table kitchens.', null),
  (31, 'pinecrest-pediatrics', 'Pinecrest Pediatrics', 'Healthcare', '51-200', 'https://www.pinecrestpediatrics.example', 'Boise, ID',
   'Children''s clinics offering checkups, vaccines and urgent care.', null),
  (32, 'ironbridge-fabrication', 'Ironbridge Fabrication', 'Metal manufacturing', '201-500', 'https://www.ironbridgefab.example', 'Pittsburgh, PA',
   'Welds and machines steel parts for bridges, buildings and industrial equipment.', null),
  (33, 'tidewater-freight', 'Tidewater Freight Lines', 'Trucking and freight', '501-1,000', 'https://www.tidewaterfreight.example', 'Norfolk, VA',
   'Regional trucking company moving freight along the Atlantic coast.', null),
  (34, 'lumen-classroom-labs', 'Lumen Classroom Labs', 'Education technology', '11-50', 'https://www.lumenclassroomlabs.example', 'Austin, TX',
   'Small startup making software for school science labs.', null),
  (35, 'paperkite-studio', 'Paperkite Studio', 'Design and branding', '11-50', 'https://www.paperkite.example', 'Brooklyn, NY',
   'Independent design studio for logos, packaging and campaigns.', null),
  (36, 'quillfeather-press', 'Quillfeather Press', 'Publishing', '51-200', 'https://www.quillfeatherpress.example', 'Chicago, IL',
   'Publisher of nonfiction books and a regional magazine.', null),
  (37, 'sunmeadow-farms', 'Sunmeadow Farms Cooperative', 'Agriculture', '201-500', 'https://www.sunmeadowfarms.example', 'Fresno, CA',
   'Growers'' cooperative packing fruit and nuts for grocery chains.', null),
  (38, 'gridline-solar', 'Gridline Solar', 'Solar energy', '201-500', 'https://www.gridlinesolar.example', 'Phoenix, AZ',
   'Designs and installs rooftop and small commercial solar systems.', null),
  (39, 'copperline-credit-union', 'Copperline Credit Union', 'Banking', '201-500', 'https://www.copperlinecu.example', 'Denver, CO',
   'Member-owned credit union with branches across Colorado.', null),
  (40, 'marlowe-and-finch', 'Marlowe & Finch LLP', 'Legal services', '51-200', 'https://www.marlowefinch.example', 'Boston, MA',
   'Law firm handling business disputes and contracts.', null),
  (41, 'anchorpoint-insurance', 'Anchorpoint Insurance', 'Insurance', '501-1,000', 'https://www.anchorpointins.example', 'Hartford, CT',
   'Property and auto insurer for households and small businesses.', null),
  (42, 'skyfold-aviation', 'Skyfold Aviation Services', 'Aviation maintenance', '201-500', 'https://www.skyfoldaviation.example', 'Wichita, KS',
   'Maintains and repairs small and regional aircraft.', null),
  (43, 'nimbus-bakery', 'Nimbus Bakery Collective', 'Food manufacturing', '51-200', 'https://www.nimbusbakery.example', 'Minneapolis, MN',
   'Worker-owned bakery supplying bread and pastries to cafes and stores.', null),
  (44, 'open-door-community-fund', 'Open Door Community Fund', 'Nonprofit', '11-50', 'https://www.opendoorfund.example', 'Cleveland, OH',
   'Nonprofit helping families find housing, food and steady work.', null),
  (45, 'foxglove-games', 'Foxglove Games', 'Video games', '51-200', 'https://www.foxglovegames.example', 'Seattle, WA',
   'Independent studio making story-driven adventure games.', null),
  (46, 'stonebrook-construction', 'Stonebrook Construction', 'Construction', '201-500', 'https://www.stonebrookbuilds.example', 'Charlotte, NC',
   'General contractor building offices, schools and apartment blocks.', null),
  (47, 'vantage-row-realty', 'Vantage Row Realty', 'Real estate', '51-200', 'https://www.vantagerow.example', 'Atlanta, GA',
   'Residential leasing and commercial brokerage in the Atlanta area.', null),
  (48, 'kestrel-cyber-defense', 'Kestrel Cyber Defense', 'Cybersecurity', '51-200', 'https://www.kestrelcyber.example', 'Reston, VA',
   'Security consultancy that tests and protects customers'' cloud systems.', null),
  (49, 'helix-harbor-biosciences', 'Helix Harbor Biosciences', 'Biotechnology', '51-200', 'https://www.helixharbor.example', 'San Diego, CA',
   'Early-stage lab developing new treatments for rare diseases.', null),
  (50, 'meridian-valley-health', 'Meridian Valley Health', 'Hospitals and health systems', '1,001-5,000', 'https://www.meridianvalleyhealth.example', 'Kansas City, MO',
   'Nonprofit health system with three hospitals and a network of clinics.', null),
  (51, 'summit-ridge-broadband', 'Summit Ridge Broadband', 'Telecommunications', '201-500', 'https://www.summitridgebb.example', 'Billings, MT',
   'Brings fiber internet to small towns and farms in the northern Rockies.', null),
  (52, 'fieldnote-analytics', 'Fieldnote Analytics', 'Data analytics software', '11-50', 'https://www.fieldnoteanalytics.example', 'Raleigh, NC',
   'Startup building analytics tools for field research teams.', null),
  (53, 'driftwood-inn-collective', 'Driftwood Inn Collective', 'Hospitality', '201-500', 'https://www.driftwoodinns.example', 'Savannah, GA',
   'Family-run group of historic inns and event spaces.', null),
  (54, 'peak-form-fitness', 'Peak Form Fitness', 'Fitness and wellness', '51-200', 'https://www.peakformfitness.example', 'Salt Lake City, UT',
   'Neighborhood gyms and personal training studios.', null);

-- ---------- 2. The people ----------
-- One row per person; sections 4-8 read from this table, so each person is written ONCE.
--   company_n   : which company in section 1 they work(ed) at (their MAIN job)
--   start_date / end_date : that job (end_date null = still works there)
--   open_to_matches : true = they ticked "let companies find me in their candidate matches"
--   skills      : comma-separated skill names (section 7 turns them into `skills` +
--                 `person_skills` rows; names should match what job postings write)
--   prev_*      : an optional EARLIER job at a company that is not in this seed, ending the
--                 day before the main job started and lasting prev_years years
-- The headline is built from the job title and the company name in section 5.
-- The generated columns work out the fixed ids from the person number `n`.
drop table if exists pg_temp.seed_people;
create temp table seed_people (
  n int primary key,
  company_n int not null,
  name text not null,
  handle text not null,
  location text not null,
  title text not null,
  employment_type employment_type not null,
  start_date date not null,
  end_date date,
  open_to_matches boolean not null,
  skills text not null,
  prev_company text,
  prev_title text,
  prev_years int,
  person_id uuid generated always as (('5eed0000-0000-4000-9000-' || lpad(n::text, 12, '0'))::uuid) stored,
  experience_id uuid generated always as (('5eed0000-0000-4000-a000-' || lpad(n::text, 12, '0'))::uuid) stored,
  prev_experience_id uuid generated always as (('5eed0000-0000-4000-a100-' || lpad(n::text, 12, '0'))::uuid) stored
);

insert into seed_people
  (n, company_n, name, handle, location, title, employment_type, start_date, end_date, open_to_matches, skills, prev_company, prev_title, prev_years)
values
  -- ===== Microsoft (5) =====
  (501, 5, 'Ananya Krishnan', 'ananya-krishnan', 'Redmond, WA', 'Senior Software Engineer', 'full_time', '2019-07-08', null, true,
   'C#, .NET, Azure, SQL, Distributed Systems, Unit Testing', 'Brightpath Systems', 'Software Engineer', 3),
  (502, 5, 'Tomás Herrera', 'tomas-herrera', 'Seattle, WA', 'Cloud Solutions Architect', 'full_time', '2020-02-03', null, false,
   'Azure, Terraform, Kubernetes, Cybersecurity, System Design, Account Management', 'Redline Consulting', 'Systems Engineer', 5),
  (503, 5, 'Emily Zhao', 'emily-zhao', 'Redmond, WA', 'Product Manager', 'full_time', '2021-09-13', null, true,
   'Product Management, Roadmapping, User Research, Data Analysis, Agile, Microsoft Excel', 'Brightpath Systems', 'Associate Product Manager', 2),
  (504, 5, 'Jabari Thompson', 'jabari-thompson', 'Atlanta, GA', 'Technical Account Manager', 'full_time', '2018-04-16', null, false,
   'Account Management, Azure, Customer Success, Negotiation, Public Speaking', 'Northfield Telecom', 'Support Engineer', 4),
  (505, 5, 'Lena Brandt', 'lena-brandt', 'Redmond, WA', 'UX Designer', 'full_time', '2022-01-10', null, true,
   'UX Design, Figma, Prototyping, User Research, UI Design', null, null, null),
  (506, 5, 'Kwame Mensah', 'kwame-mensah', 'Remote, US', 'Customer Support Engineer', 'full_time', '2021-06-01', '2026-08-14', true,
   'Azure, Linux, Customer Success, Python, Bash', 'Harbor IT Services', 'Help Desk Analyst', 2),

  -- ===== Salesforce (6) =====
  (507, 6, 'Rachel Abramson', 'rachel-abramson', 'San Francisco, CA', 'Account Executive', 'full_time', '2020-10-05', null, false,
   'Salesforce, Negotiation, Account Management, Public Speaking, Forecasting', 'Vectorline Software', 'Sales Development Representative', 2),
  (508, 6, 'Arjun Mehta', 'arjun-mehta', 'Austin, TX', 'Software Engineer', 'full_time', '2022-08-22', null, true,
   'Java, React, REST APIs, PostgreSQL, Unit Testing, Git', null, null, null),
  (509, 6, 'Camille Dubois', 'camille-dubois', 'New York, NY', 'Marketing Manager', 'full_time', '2019-03-18', null, false,
   'Content Marketing, Email Marketing, HubSpot, SEO, Google Analytics, Copywriting', 'Paperboat Media', 'Content Strategist', 3),
  (510, 6, 'Darnell Washington', 'darnell-washington', 'Indianapolis, IN', 'Customer Success Manager', 'full_time', '2021-02-01', null, true,
   'Customer Success, Salesforce, Account Management, Project Management, Public Speaking', 'Corvid Analytics', 'Support Lead', 3),
  (511, 6, 'Yuki Tanaka', 'yuki-tanaka', 'San Francisco, CA', 'Data Scientist', 'full_time', '2023-04-03', null, true,
   'Python, Machine Learning, SQL, Statistics, Pandas, Snowflake', null, null, null),

  -- ===== Walmart (7) =====
  (512, 7, 'Brenda Lopez', 'brenda-lopez', 'Bentonville, AR', 'Supply Chain Analyst', 'full_time', '2020-06-08', null, true,
   'Supply Chain, Microsoft Excel, Forecasting, Data Analysis, SQL, Inventory Management', 'Delta Grain Co.', 'Logistics Coordinator', 2),
  (513, 7, 'Marcus Tillman', 'marcus-tillman', 'Tulsa, OK', 'Store Manager', 'full_time', '2012-09-17', null, false,
   'Store Operations, Merchandising, Recruiting, Budgeting, Loss Prevention, Customer Service', null, null, null),
  (514, 7, 'Sneha Kulkarni', 'sneha-kulkarni', 'Bentonville, AR', 'Software Engineer', 'full_time', '2021-11-01', null, true,
   'Java, Kotlin, Microservices, Kafka, SQL, Docker', 'Quanta Retail Tech', 'Junior Developer', 2),
  (515, 7, 'Terrence Boyd', 'terrence-boyd', 'Dallas, TX', 'Distribution Center Supervisor', 'full_time', '2016-05-23', null, false,
   'Warehouse Management, Forklift Operation, Inventory Management, OSHA Compliance, Lean Manufacturing', 'Lone Star Freight', 'Warehouse Associate', 5),
  (516, 7, 'Mariana Silva', 'mariana-silva', 'Fayetteville, AR', 'Merchandising Analyst', 'full_time', '2022-07-11', null, true,
   'Merchandising, Data Analysis, Tableau, Microsoft Excel, Forecasting', null, null, null),

  -- ===== Target (8) =====
  (517, 8, 'Hailey Anderson', 'hailey-anderson', 'Minneapolis, MN', 'Senior Buyer', 'full_time', '2017-03-06', null, false,
   'Merchandising, Negotiation, Forecasting, Microsoft Excel, Budgeting', 'Maple Row Department Stores', 'Assistant Buyer', 4),
  (518, 8, 'Ravi Shankar', 'ravi-shankar', 'Minneapolis, MN', 'Data Engineer', 'full_time', '2021-01-25', null, true,
   'Python, SQL, Apache Spark, Airflow, ETL, BigQuery', 'Pinnacle Insights', 'Data Analyst', 3),
  (519, 8, 'Olivia Brennan', 'olivia-brennan', 'Chicago, IL', 'Store Team Lead', 'full_time', '2023-05-01', null, true,
   'Customer Service, Store Operations, Visual Merchandising, Point of Sale Systems, Conflict Resolution', null, null, null),
  (520, 8, 'Samir Al-Farsi', 'samir-al-farsi', 'Minneapolis, MN', 'UX Researcher', 'full_time', '2020-09-14', null, false,
   'User Research, UX Design, Statistics, Prototyping, Figma', 'Bluepeak Digital', 'Research Assistant', 2),

  -- ===== Johnson & Johnson (9) =====
  (521, 9, 'Naomi Fletcher', 'naomi-fletcher', 'New Brunswick, NJ', 'Regulatory Affairs Specialist', 'full_time', '2019-08-12', null, false,
   'Regulatory Affairs, Clinical Documentation, Quality Control, Project Management', 'Granite Pharma', 'Quality Associate', 3),
  (522, 9, 'Hiroshi Nakamura', 'hiroshi-nakamura', 'Raritan, NJ', 'Biomedical Engineer', 'full_time', '2018-02-05', null, true,
   'Mechanical Design, SolidWorks, FEA Simulation, Quality Control, Six Sigma', null, null, null),
  (523, 9, 'Imani Clarke', 'imani-clarke', 'Titusville, NJ', 'Clinical Research Associate', 'full_time', '2022-03-14', null, true,
   'Clinical Trials, Clinical Documentation, Regulatory Affairs, Data Analysis, Statistics', 'Cobalt Research Group', 'Research Coordinator', 2),
  (524, 9, 'Lukas Novak', 'lukas-novak', 'New Brunswick, NJ', 'Manufacturing Engineer', 'full_time', '2020-11-09', null, false,
   'Lean Manufacturing, Six Sigma, Quality Control, Preventive Maintenance, AutoCAD', 'Ridgeway Devices', 'Process Technician', 3),

  -- ===== Pfizer (10) =====
  (525, 10, 'Valentina Rossi', 'valentina-rossi', 'New York, NY', 'Medical Science Liaison', 'full_time', '2019-10-21', null, false,
   'Clinical Trials, Public Speaking, Regulatory Affairs, Clinical Documentation, Statistics', 'Lindenmark Biotech', 'Research Scientist', 4),
  (526, 10, 'Ethan Park', 'ethan-park', 'Kalamazoo, MI', 'Process Engineer', 'full_time', '2021-04-12', null, true,
   'Lean Manufacturing, Six Sigma, Quality Control, Statistics, Preventive Maintenance', null, null, null),
  -- An internship that has already ended.
  (527, 10, 'Zainab Bello', 'zainab-bello', 'New York, NY', 'Data Analyst Intern', 'internship', '2026-06-01', '2026-08-28', true,
   'SQL, Python, Tableau, Data Analysis, Statistics, Microsoft Excel', null, null, null),

  -- ===== HCA Healthcare (11) =====
  (528, 11, 'Patricia Gomez', 'patricia-gomez', 'Nashville, TN', 'Registered Nurse', 'full_time', '2018-06-04', null, true,
   'Patient Care, Medication Administration, Electronic Health Records, BLS Certification, ACLS Certification, Triage', 'Riverbend Clinic', 'Licensed Practical Nurse', 3),
  (529, 11, 'Andre Williams', 'andre-williams', 'Houston, TX', 'Respiratory Therapist', 'full_time', '2020-01-13', null, false,
   'Patient Care, BLS Certification, ACLS Certification, Electronic Health Records, Infection Control', null, null, null),
  (530, 11, 'Sarah Lindgren', 'sarah-lindgren', 'Orlando, FL', 'Medical Coder', 'full_time', '2021-07-19', null, true,
   'Medical Coding, Medical Billing, HIPAA Compliance, Electronic Health Records, Microsoft Excel', 'Greenleaf Billing Services', 'Billing Clerk', 3),
  (531, 11, 'Kofi Boateng', 'kofi-boateng', 'Nashville, TN', 'Hospital Operations Analyst', 'full_time', '2022-09-12', null, false,
   'Data Analysis, SQL, Tableau, Budgeting, Project Management, Forecasting', null, null, null),
  (532, 11, 'Rosa Delgado', 'rosa-delgado', 'San Antonio, TX', 'Charge Nurse', 'full_time', '2015-03-02', '2026-09-30', true,
   'Patient Care, Triage, Medication Administration, BLS Certification, ACLS Certification, Conflict Resolution', 'Mercy Hollow Hospital', 'Staff Nurse', 6),

  -- ===== JPMorgan Chase (12) =====
  (533, 12, 'Nathan Cho', 'nathan-cho', 'New York, NY', 'Investment Banking Analyst', 'full_time', '2023-07-10', null, true,
   'Financial Modeling, Microsoft Excel, Forecasting, Accounting, Public Speaking', null, null, null),
  (534, 12, 'Gabrielle Martin', 'gabrielle-martin', 'Columbus, OH', 'Software Engineer', 'full_time', '2019-05-20', null, false,
   'Java, Spring Boot, Microservices, Kafka, SQL, AWS', 'Lakeshore Financial Tech', 'Developer', 3),
  (535, 12, 'Priscilla Owusu', 'priscilla-owusu', 'Plano, TX', 'Risk Analyst', 'full_time', '2021-10-04', null, true,
   'Risk Management, Statistics, Python, SQL, Credit Analysis, Regulatory Compliance', null, null, null),
  (536, 12, 'Daniel Rosenberg', 'daniel-rosenberg', 'New York, NY', 'Wealth Management Advisor', 'full_time', '2014-01-27', null, false,
   'Financial Planning, Account Management, Negotiation, Public Speaking, Budgeting', 'Hartwell Advisors', 'Associate Advisor', 5),
  (537, 12, 'Mei-Ling Wu', 'mei-ling-wu', 'Chicago, IL', 'Cybersecurity Analyst', 'full_time', '2022-05-09', null, true,
   'Cybersecurity, Linux, Python, Bash, Regulatory Compliance', null, null, null),

  -- ===== Visa (13) =====
  (538, 13, 'Oscar Jimenez', 'oscar-jimenez', 'Foster City, CA', 'Staff Software Engineer', 'full_time', '2017-09-11', null, true,
   'Java, Distributed Systems, Kafka, System Design, Microservices, Kubernetes', 'Bayline Payments', 'Senior Engineer', 4),
  (539, 13, 'Aisling Murphy', 'aisling-murphy', 'Austin, TX', 'Fraud Analyst', 'full_time', '2021-03-08', null, false,
   'Data Analysis, SQL, Python, Risk Management, Anti-Money Laundering, Machine Learning', null, null, null),
  (540, 13, 'Tariq Hussain', 'tariq-hussain', 'Atlanta, GA', 'Product Marketing Manager', 'full_time', '2020-08-17', null, true,
   'Product Strategy, Content Marketing, Public Speaking, Google Analytics, Account Management', 'Everline Fintech', 'Marketing Associate', 3),

  -- ===== Caterpillar (14) =====
  (541, 14, 'Carlos Mendoza', 'carlos-mendoza', 'Peoria, IL', 'Manufacturing Supervisor', 'full_time', '2014-06-02', null, false,
   'Lean Manufacturing, Six Sigma, Quality Control, OSHA Compliance, Preventive Maintenance, Recruiting', null, null, null),
  (542, 14, 'Jessica Kowalczyk', 'jessica-kowalczyk', 'Irving, TX', 'Supply Chain Planner', 'full_time', '2019-02-18', null, true,
   'Supply Chain, Forecasting, Inventory Management, Microsoft Excel, SQL', 'Prairie Parts Co.', 'Buyer', 3),
  (543, 14, 'Ahmed Farouk', 'ahmed-farouk', 'Peoria, IL', 'Mechanical Design Engineer', 'full_time', '2022-06-20', null, true,
   'Mechanical Design, SolidWorks, FEA Simulation, AutoCAD, Systems Engineering', null, null, null),

  -- ===== Boeing (15) =====
  (544, 15, 'Katarina Petrovic', 'katarina-petrovic', 'Everett, WA', 'Avionics Technician', 'full_time', '2016-04-11', null, false,
   'Avionics, Aircraft Maintenance, Quality Control, Blueprint Reading, Electrical Wiring', 'Cascade Air Services', 'Electronics Technician', 4),
  (545, 15, 'Brian Callahan', 'brian-callahan', 'Seattle, WA', 'Systems Engineer', 'full_time', '2018-10-01', null, true,
   'Systems Engineering, Embedded Systems, C++, Python, Test Automation', null, null, null),
  (546, 15, 'Nadia Karim', 'nadia-karim', 'Arlington, VA', 'Program Manager', 'full_time', '2019-07-22', null, false,
   'Program Management, Project Management, Budgeting, Agile, Negotiation', 'Ironwood Defense Systems', 'Project Coordinator', 4),
  (547, 15, 'Joshua Whitaker', 'joshua-whitaker', 'Charleston, SC', 'Manufacturing Engineer', 'full_time', '2021-05-17', null, true,
   'Lean Manufacturing, CAD Drafting, SolidWorks, Quality Control, Six Sigma', null, null, null),

  -- ===== Ford Motor Company (16) =====
  (548, 16, 'Megan Pruitt', 'megan-pruitt', 'Dearborn, MI', 'Software Engineer', 'full_time', '2020-08-03', null, true,
   'C++, Embedded Systems, Linux, Python, Unit Testing, Git', 'Lakeland Auto Electronics', 'Embedded Developer', 3),
  (549, 16, 'Terrell Jackson', 'terrell-jackson', 'Louisville, KY', 'Assembly Line Lead', 'full_time', '2013-03-04', null, false,
   'Lean Manufacturing, Quality Control, OSHA Compliance, Preventive Maintenance, Recruiting', null, null, null),
  (550, 16, 'Priya Venkatesan', 'priya-venkatesan', 'Dearborn, MI', 'Battery Systems Engineer', 'full_time', '2022-01-17', null, true,
   'Battery Systems, Systems Engineering, Python, MATLAB, Test Automation', null, null, null),
  (551, 16, 'Helena Vasquez', 'helena-vasquez', 'Detroit, MI', 'Supplier Quality Engineer', 'full_time', '2019-09-30', '2026-07-31', false,
   'Supplier Quality, Quality Control, Six Sigma, Negotiation, Microsoft Excel', 'Great Lakes Stamping', 'Quality Technician', 4),

  -- ===== Tesla (17) =====
  (552, 17, 'Wesley Tran', 'wesley-tran', 'Austin, TX', 'Manufacturing Technician', 'full_time', '2022-02-14', null, true,
   'Preventive Maintenance, PLC Programming, Electrical Wiring, Quality Control, OSHA Compliance', null, null, null),
  (553, 17, 'Sofia Marchetti', 'sofia-marchetti', 'Palo Alto, CA', 'Firmware Engineer', 'full_time', '2020-06-15', null, false,
   'C++, Embedded Systems, Python, Linux, Unit Testing', 'Fenwick Robotics', 'Firmware Developer', 3),
  (554, 17, 'Anton Volkov', 'anton-volkov', 'Fremont, CA', 'Production Supervisor', 'full_time', '2018-12-03', null, true,
   'Lean Manufacturing, Quality Control, Recruiting, OSHA Compliance, Six Sigma', null, null, null),
  (555, 17, 'Leah Goldstein', 'leah-goldstein', 'Austin, TX', 'Data Scientist', 'full_time', '2023-01-09', null, true,
   'Python, Machine Learning, PyTorch, Computer Vision, SQL', null, null, null),

  -- ===== ExxonMobil (18) =====
  (556, 18, 'Frank Delacroix', 'frank-delacroix', 'Spring, TX', 'Process Engineer', 'full_time', '2015-08-10', null, false,
   'Hazardous Materials Handling, Environmental Compliance, Data Analysis, Statistics, Preventive Maintenance', 'Gulfcoast Refining', 'Operations Technician', 3),
  (557, 18, 'Amina Yusuf', 'amina-yusuf', 'Houston, TX', 'Reservoir Engineer', 'full_time', '2020-09-21', null, true,
   'Python, MATLAB, Statistics, Data Modeling, Microsoft Excel', null, null, null),
  (558, 18, 'Colin Brady', 'colin-brady', 'Baytown, TX', 'Maintenance Technician', 'full_time', '2017-02-27', null, false,
   'Preventive Maintenance, Pipeline Integrity, Hazardous Materials Handling, OSHA Compliance, Electrical Wiring', 'Delta Valley Pipeline', 'Pipefitter', 5),

  -- ===== NextEra Energy (19) =====
  (559, 19, 'Isabelle Fontaine', 'isabelle-fontaine', 'Juno Beach, FL', 'Grid Operations Analyst', 'full_time', '2021-03-22', null, true,
   'Grid Operations, Data Analysis, Python, SQL, Forecasting', null, null, null),
  (560, 19, 'Reggie Coleman', 'reggie-coleman', 'Miami, FL', 'Wind Turbine Technician', 'full_time', '2019-04-29', null, false,
   'Preventive Maintenance, Electrical Wiring, OSHA Compliance, PLC Programming, Blueprint Reading', 'Prairie Wind Services', 'Apprentice Electrician', 3),
  (561, 19, 'Danielle Roy', 'danielle-roy', 'Juno Beach, FL', 'Project Manager', 'full_time', '2018-11-12', null, true,
   'Project Management, Budgeting, Environmental Compliance, Negotiation, Microsoft Excel', null, null, null),

  -- ===== Procter & Gamble (20) =====
  (562, 20, 'Greta Johansson', 'greta-johansson', 'Cincinnati, OH', 'Brand Manager', 'full_time', '2017-06-05', null, false,
   'Brand Strategy, Content Marketing, Forecasting, Google Analytics, Public Speaking', 'Alpine Home Products', 'Marketing Associate', 3),
  (563, 20, 'Vikram Rao', 'vikram-rao', 'Cincinnati, OH', 'Supply Chain Manager', 'full_time', '2016-10-17', null, true,
   'Supply Chain, Forecasting, Inventory Management, Negotiation, Project Management', null, null, null),
  (564, 20, 'Tessa Morrison', 'tessa-morrison', 'Cincinnati, OH', 'Research Chemist', 'full_time', '2022-08-01', null, true,
   'Statistics, Quality Control, Python, Data Analysis, Regulatory Affairs', null, null, null),

  -- ===== Nike (21) =====
  (565, 21, 'Malik Robinson', 'malik-robinson', 'Beaverton, OR', 'Footwear Designer', 'full_time', '2019-01-14', null, false,
   '3D Modeling, Graphic Design, Prototyping, Adobe Illustrator, Brand Strategy', 'Stride Lab Collective', 'Junior Designer', 3),
  (566, 21, 'Chloé Girard', 'chloe-girard', 'Portland, OR', 'E-commerce Analyst', 'full_time', '2021-08-09', null, true,
   'Google Analytics, SQL, Data Analysis, SEO, Tableau', null, null, null),
  (567, 21, 'Diego Fuentes', 'diego-fuentes', 'Beaverton, OR', 'Retail Operations Lead', 'full_time', '2020-03-02', null, false,
   'Store Operations, Visual Merchandising, Inventory Management, Recruiting, Customer Service', null, null, null),

  -- ===== Starbucks (22) =====
  (568, 22, 'Hannah Lee', 'hannah-lee', 'Seattle, WA', 'Store Manager', 'full_time', '2017-04-10', null, false,
   'Store Operations, Recruiting, Food Safety, Customer Service, Budgeting', null, null, null),
  (569, 22, 'Mateo Cardoso', 'mateo-cardoso', 'Seattle, WA', 'Barista Trainer', 'part_time', '2023-03-06', null, true,
   'Customer Service, Food Safety, Barista Training, Point of Sale Systems, Conflict Resolution', null, null, null),
  (570, 22, 'Priyanka Desai', 'priyanka-desai', 'Seattle, WA', 'Supply Chain Analyst', 'full_time', '2020-07-13', null, false,
   'Supply Chain, Data Analysis, SQL, Tableau, Forecasting', 'Evergreen Coffee Roasters', 'Logistics Coordinator', 2),
  (571, 22, 'Jordan Ellis', 'jordan-ellis', 'Seattle, WA', 'Mobile Engineer', 'full_time', '2021-10-18', null, true,
   'React Native, TypeScript, Kotlin, REST APIs, Unit Testing', 'Pixelbarn Apps', 'Mobile Developer', 2),

  -- ===== Marriott International (23) =====
  (572, 23, 'Alessandra Conti', 'alessandra-conti', 'Bethesda, MD', 'Revenue Manager', 'full_time', '2018-05-14', null, true,
   'Revenue Management, Forecasting, Microsoft Excel, Data Analysis, Negotiation', 'Seaside Resorts Group', 'Reservations Analyst', 3),
  (573, 23, 'Kenji Watanabe', 'kenji-watanabe', 'Orlando, FL', 'Front Office Manager', 'full_time', '2016-02-08', null, false,
   'Guest Services, Recruiting, Conflict Resolution, Budgeting, Point of Sale Systems', null, null, null),
  (574, 23, 'Fiona Gallagher', 'fiona-gallagher', 'Chicago, IL', 'Event Sales Manager', 'full_time', '2020-10-26', null, true,
   'Event Planning, Negotiation, Account Management, Catering Operations, Public Speaking', 'Lakefront Banquets', 'Event Coordinator', 3),

  -- ===== UPS (24) =====
  (575, 24, 'Raymond Pierce', 'raymond-pierce', 'Louisville, KY', 'Package Handler Supervisor', 'full_time', '2011-09-19', null, false,
   'Warehouse Management, Forklift Operation, OSHA Compliance, Recruiting, Lean Manufacturing', null, null, null),
  (576, 24, 'Shalini Gupta', 'shalini-gupta', 'Atlanta, GA', 'Operations Research Analyst', 'full_time', '2021-06-07', null, true,
   'Route Planning, Python, SQL, Data Analysis, Statistics, Forecasting', null, null, null),
  (577, 24, 'Leonard Banks', 'leonard-banks', 'Memphis, TN', 'Delivery Driver', 'full_time', '2019-03-11', null, false,
   'Commercial Driving, Route Planning, Customer Service, OSHA Compliance', 'Southern Courier Co.', 'Courier', 4),
  (578, 24, 'Tiffany Nguyen', 'tiffany-nguyen', 'Atlanta, GA', 'Software Engineer', 'full_time', '2022-04-18', null, true,
   'Java, Python, AWS, Microservices, SQL, Git', null, null, null),

  -- ===== The Walt Disney Company (25) =====
  (579, 25, 'Gideon Marks', 'gideon-marks', 'Burbank, CA', 'Video Editor', 'full_time', '2018-08-20', null, false,
   'Video Editing, Motion Graphics, Storytelling, Photography, Project Management', 'Starlit Productions', 'Assistant Editor', 4),
  (580, 25, 'Nia Abara', 'nia-abara', 'Orlando, FL', 'Guest Experience Manager', 'full_time', '2017-01-23', null, true,
   'Guest Services, Conflict Resolution, Recruiting, Event Planning, Public Speaking', null, null, null),
  (581, 25, 'Tobias Ek', 'tobias-ek', 'Burbank, CA', 'Streaming Platform Engineer', 'full_time', '2020-11-30', null, true,
   'Golang, Kubernetes, Kafka, AWS, Distributed Systems, Site Reliability', 'Fjord Media Tech', 'Backend Developer', 3),

  -- ===== Coursera (26) =====
  (582, 26, 'Priscila Barbosa', 'priscila-barbosa', 'Mountain View, CA', 'Instructional Designer', 'full_time', '2021-05-03', null, true,
   'Instructional Design, Curriculum Design, Learning Management Systems, Project Management, Storytelling', 'Brightpath Academy', 'Teacher', 5),
  (583, 26, 'Eli Rosen', 'eli-rosen', 'Remote, US', 'Frontend Engineer', 'full_time', '2022-02-07', null, false,
   'React, TypeScript, JavaScript, GraphQL, Unit Testing', null, null, null),
  (584, 26, 'Monique Charles', 'monique-charles', 'Denver, CO', 'Partnerships Manager', 'full_time', '2019-09-16', null, true,
   'Account Management, Negotiation, Public Speaking, Salesforce, Project Management', 'Open Shelf Learning', 'Program Coordinator', 3),

  -- ===== CBRE (27) =====
  (585, 27, 'Sebastian Wright', 'sebastian-wright', 'Dallas, TX', 'Property Manager', 'full_time', '2016-08-15', null, false,
   'Property Management, Leasing, Budgeting, Negotiation, Conflict Resolution', null, null, null),
  (586, 27, 'Lauren Fitzgerald', 'lauren-fitzgerald', 'New York, NY', 'Real Estate Analyst', 'full_time', '2022-09-06', null, true,
   'Commercial Real Estate, Financial Modeling, Microsoft Excel, Market Analysis, Real Estate Appraisal', null, null, null),

  -- ===== Deere & Company (28) =====
  (587, 28, 'Wyatt Henderson', 'wyatt-henderson', 'Moline, IL', 'Precision Agriculture Specialist', 'full_time', '2020-04-06', null, true,
   'Precision Agriculture, Agronomy, Data Analysis, Customer Success, Python', 'Heartland Seed & Soil', 'Agronomist', 3),
  (588, 28, 'Beatriz Ramos', 'beatriz-ramos', 'Waterloo, IA', 'Manufacturing Engineer', 'full_time', '2019-06-24', null, false,
   'Lean Manufacturing, CNC Machining, Welding, Quality Control, CAD Drafting', null, null, null),
  (589, 28, 'Calvin Mbeki', 'calvin-mbeki', 'Moline, IL', 'Embedded Software Engineer', 'full_time', '2021-12-06', null, true,
   'C++, Embedded Systems, Python, Linux, Test Automation', 'Prairie Robotics', 'Software Engineer', 2),

  -- ===== Brightwell Dental Group (29) =====
  (590, 29, 'Dana Whitmore', 'dana-whitmore', 'Columbus, OH', 'Dental Hygienist', 'full_time', '2017-03-13', null, true,
   'Dental Hygiene, Patient Care, Infection Control, Electronic Health Records, Customer Service', 'Smile Harbor Clinic', 'Dental Assistant', 3),
  (591, 29, 'Luis Prado', 'luis-prado', 'Columbus, OH', 'Practice Manager', 'full_time', '2015-07-20', null, false,
   'Medical Billing, Recruiting, Budgeting, HIPAA Compliance, Customer Service', null, null, null),
  (650, 29, 'Tyrese Holland', 'tyrese-holland', 'Columbus, OH', 'Dental Assistant', 'part_time', '2024-01-08', null, true,
   'Dental Hygiene, Patient Care, Infection Control, Customer Service, Electronic Health Records', null, null, null),

  -- ===== Cedar & Sage Kitchens (30) =====
  (592, 30, 'Antoine Beaumont', 'antoine-beaumont', 'Asheville, NC', 'Executive Chef', 'full_time', '2016-05-09', null, true,
   'Kitchen Management, Menu Development, Food Safety, Catering Operations, Recruiting', 'The Copper Table', 'Sous Chef', 5),
  (593, 30, 'Bree Calloway', 'bree-calloway', 'Asheville, NC', 'Front of House Manager', 'full_time', '2021-09-20', null, false,
   'Guest Services, Conflict Resolution, Point of Sale Systems, Recruiting, Food Safety', null, null, null),

  -- ===== Pinecrest Pediatrics (31) =====
  (594, 31, 'Lucia Ferrari', 'lucia-ferrari', 'Boise, ID', 'Pediatric Nurse Practitioner', 'full_time', '2018-08-06', null, true,
   'Patient Care, Medication Administration, Electronic Health Records, BLS Certification, Triage', 'Treasure Valley Clinic', 'Registered Nurse', 5),
  (595, 31, 'Wes Okonkwo', 'wes-okonkwo', 'Boise, ID', 'Medical Assistant', 'full_time', '2022-11-14', null, false,
   'Phlebotomy, Patient Care, Electronic Health Records, BLS Certification, Customer Service', null, null, null),
  (596, 31, 'Janelle Stokes', 'janelle-stokes', 'Boise, ID', 'Billing Coordinator', 'full_time', '2020-04-20', '2026-05-29', true,
   'Medical Billing, Medical Coding, HIPAA Compliance, Microsoft Excel, Customer Service', 'Cobblestone Family Health', 'Front Desk Receptionist', 2),

  -- ===== Ironbridge Fabrication (32) =====
  (597, 32, 'Stanley Jarosz', 'stanley-jarosz', 'Pittsburgh, PA', 'Lead Welder', 'full_time', '2010-02-15', null, false,
   'Welding, Blueprint Reading, Quality Control, OSHA Compliance, Preventive Maintenance', null, null, null),
  (598, 32, 'Carmen Reyes', 'carmen-reyes', 'Pittsburgh, PA', 'CNC Machinist', 'full_time', '2019-10-07', null, true,
   'CNC Machining, Blueprint Reading, Quality Control, CAD Drafting, SolidWorks', 'Allegheny Tool & Die', 'Machine Operator', 3),

  -- ===== Tidewater Freight Lines (33) =====
  (599, 33, 'Dwayne Mitchell', 'dwayne-mitchell', 'Norfolk, VA', 'Dispatcher', 'full_time', '2018-01-22', null, false,
   'Dispatching, Route Planning, Fleet Management, Customer Service, Freight Brokerage', 'Blue Ridge Haulers', 'Driver', 6),
  (600, 33, 'Yasmin El-Sayed', 'yasmin-el-sayed', 'Richmond, VA', 'Logistics Coordinator', 'full_time', '2022-03-28', null, true,
   'Freight Brokerage, Supply Chain, Microsoft Excel, Customs Compliance, Negotiation', null, null, null),

  -- ===== Lumen Classroom Labs (34) =====
  (601, 34, 'Ravi Menon', 'ravi-menon', 'Austin, TX', 'Full Stack Developer', 'full_time', '2022-05-16', null, true,
   'JavaScript, React, Node.js, PostgreSQL, REST APIs, Git', null, null, null),
  (602, 34, 'Cassandra Doyle', 'cassandra-doyle', 'Austin, TX', 'Curriculum Lead', 'full_time', '2021-08-23', null, false,
   'Curriculum Design, Instructional Design, Classroom Management, Learning Management Systems, Public Speaking', 'Oakmont Public Schools', 'Teacher', 8),

  -- ===== Paperkite Studio (35) =====
  (603, 35, 'Mika Sorensen', 'mika-sorensen', 'Brooklyn, NY', 'Creative Director', 'full_time', '2018-02-12', null, true,
   'Brand Strategy, Graphic Design, Adobe Illustrator, Adobe Photoshop, Public Speaking', 'Halftone Agency', 'Senior Designer', 6),
  (604, 35, 'Joaquin Peralta', 'joaquin-peralta', 'Brooklyn, NY', 'Motion Designer', 'full_time', '2022-10-03', null, false,
   'Motion Graphics, Video Editing, Adobe Illustrator, Figma, Storytelling', null, null, null),

  -- ===== Quillfeather Press (36) =====
  (605, 36, 'Margaret Ashworth', 'margaret-ashworth', 'Chicago, IL', 'Managing Editor', 'full_time', '2014-09-08', null, false,
   'Editing and Proofreading, Project Management, Copywriting, Negotiation, Budgeting', 'Lakeshore Review', 'Copy Editor', 5),
  (606, 36, 'Devon Marsh', 'devon-marsh', 'Chicago, IL', 'Digital Marketing Specialist', 'full_time', '2023-01-16', null, true,
   'SEO, Email Marketing, Social Media, Copywriting, Google Analytics, HubSpot', null, null, null),

  -- ===== Sunmeadow Farms Cooperative (37) =====
  (607, 37, 'Rosalind Tate', 'rosalind-tate', 'Fresno, CA', 'Agronomist', 'full_time', '2016-03-14', null, true,
   'Agronomy, Crop Planning, Precision Agriculture, Data Analysis, Environmental Compliance', 'Valley Grain Co.', 'Field Technician', 4),
  (608, 37, 'Esteban Cruz', 'esteban-cruz', 'Fresno, CA', 'Farm Operations Manager', 'full_time', '2013-11-04', null, false,
   'Heavy Equipment Operation, Crop Planning, Budgeting, Recruiting, Spanish', null, null, null),
  (609, 37, 'Hye-Jin Seo', 'hye-jin-seo', 'Sacramento, CA', 'Food Safety Coordinator', 'full_time', '2021-06-21', null, true,
   'Food Safety, Quality Control, Regulatory Affairs, Environmental Compliance, Microsoft Excel', null, null, null),

  -- ===== Gridline Solar (38) =====
  (610, 38, 'Jamal Rivers', 'jamal-rivers', 'Phoenix, AZ', 'Solar Installer', 'full_time', '2020-02-24', null, true,
   'Solar Installation, Electrical Wiring, OSHA Compliance, Blueprint Reading, Customer Service', 'Desert Sun Electric', 'Apprentice Electrician', 3),
  (611, 38, 'Annika Berg', 'annika-berg', 'Tempe, AZ', 'Energy Analyst', 'full_time', '2022-08-15', null, false,
   'Energy Auditing, Data Analysis, Python, Microsoft Excel, Financial Modeling', null, null, null),

  -- ===== Copperline Credit Union (39) =====
  (612, 39, 'Harold Pemberton', 'harold-pemberton', 'Denver, CO', 'Loan Officer', 'full_time', '2012-05-21', null, false,
   'Loan Underwriting, Credit Analysis, Customer Service, Regulatory Compliance, Negotiation', null, null, null),
  (613, 39, 'Sunita Bhatt', 'sunita-bhatt', 'Denver, CO', 'Financial Advisor', 'full_time', '2020-09-01', null, true,
   'Financial Planning, Customer Service, Account Management, Budgeting, Tax Preparation', 'Rocky Mesa Bank', 'Teller', 3),

  -- ===== Marlowe & Finch LLP (40) =====
  (614, 40, 'Gregory Albright', 'gregory-albright', 'Boston, MA', 'Associate Attorney', 'full_time', '2019-09-09', null, false,
   'Legal Research, Contract Drafting, Litigation Support, Negotiation, Regulatory Compliance', null, null, null),
  (615, 40, 'Nkechi Eze', 'nkechi-eze', 'Boston, MA', 'Paralegal', 'full_time', '2021-01-11', null, true,
   'Legal Research, Litigation Support, Contract Drafting, Microsoft Excel, Regulatory Compliance', 'Kendall Square Legal', 'Legal Assistant', 2),

  -- ===== Anchorpoint Insurance (41) =====
  (616, 41, 'Lorraine Hobbs', 'lorraine-hobbs', 'Hartford, CT', 'Claims Adjuster', 'full_time', '2015-04-13', null, false,
   'Claims Adjusting, Negotiation, Customer Service, Risk Management, Regulatory Compliance', null, null, null),
  (617, 41, 'Mohammed Siddiqui', 'mohammed-siddiqui', 'Hartford, CT', 'Underwriter', 'full_time', '2018-03-05', null, true,
   'Underwriting, Risk Management, Data Analysis, Microsoft Excel, Statistics', 'Cornerstone Mutual', 'Underwriting Assistant', 3),
  (618, 41, 'Elise Harper', 'elise-harper', 'Remote, US', 'Actuarial Analyst', 'full_time', '2022-06-13', null, true,
   'Statistics, Python, SQL, Risk Management, Forecasting, Microsoft Excel', null, null, null),

  -- ===== Skyfold Aviation Services (42) =====
  (619, 42, 'Travis Holloway', 'travis-holloway', 'Wichita, KS', 'Aircraft Mechanic', 'full_time', '2014-08-18', null, false,
   'Aircraft Maintenance, Avionics, Blueprint Reading, Quality Control, Preventive Maintenance', 'Plains Air Charter', 'Mechanic Apprentice', 4),
  (620, 42, 'Renata Szabo', 'renata-szabo', 'Wichita, KS', 'Quality Inspector', 'full_time', '2020-05-11', null, true,
   'Quality Control, Aircraft Maintenance, Blueprint Reading, OSHA Compliance, Microsoft Excel', null, null, null),
  (621, 42, 'Omari Dixon', 'omari-dixon', 'Wichita, KS', 'Avionics Technician', 'full_time', '2021-10-25', '2026-10-02', true,
   'Avionics, Electrical Wiring, Aircraft Maintenance, Embedded Systems, Quality Control', 'Aerofield Repair', 'Technician', 2),

  -- ===== Nimbus Bakery Collective (43) =====
  (622, 43, 'Giulia Romano', 'giulia-romano', 'Minneapolis, MN', 'Head Baker', 'full_time', '2017-10-02', null, true,
   'Baking, Food Safety, Menu Development, Kitchen Management, Inventory Management', null, null, null),
  (623, 43, 'Peter Lindahl', 'peter-lindahl', 'Minneapolis, MN', 'Production Planner', 'full_time', '2019-12-02', null, false,
   'Supply Chain, Inventory Management, Forecasting, Lean Manufacturing, Microsoft Excel', 'Northstar Foods', 'Production Assistant', 3),

  -- ===== Open Door Community Fund (44) =====
  (624, 44, 'Marisol Vega', 'marisol-vega', 'Cleveland, OH', 'Development Director', 'full_time', '2016-01-19', null, false,
   'Fundraising, Grant Writing, Community Outreach, Public Speaking, Budgeting', 'Lakeview Family Services', 'Program Coordinator', 5),
  (625, 44, 'Isaiah Franklin', 'isaiah-franklin', 'Cleveland, OH', 'Case Manager', 'full_time', '2020-08-24', null, true,
   'Case Management, Community Outreach, Volunteer Coordination, Conflict Resolution, Spanish', null, null, null),

  -- ===== Foxglove Games (45) =====
  (626, 45, 'Kai Okada', 'kai-okada', 'Seattle, WA', 'Gameplay Programmer', 'full_time', '2019-04-08', null, true,
   'C++, Unity Engine, Game Design, Git, Unit Testing', 'Pixelbarn Apps', 'Junior Programmer', 2),
  (627, 45, 'Brigid Navarro', 'brigid-navarro', 'Seattle, WA', 'Game Designer', 'full_time', '2021-03-15', null, false,
   'Game Design, Prototyping, Storytelling, User Research, Unity Engine', null, null, null),
  (628, 45, 'Felix Duarte', 'felix-duarte', 'Remote, US', '3D Artist', 'contract', '2023-02-06', null, true,
   '3D Modeling, Graphic Design, Motion Graphics, Adobe Photoshop, Prototyping', null, null, null),

  -- ===== Stonebrook Construction (46) =====
  (629, 46, 'Gus Papadakis', 'gus-papadakis', 'Charlotte, NC', 'Site Supervisor', 'full_time', '2011-05-16', null, false,
   'Site Supervision, Construction Estimating, OSHA Compliance, Blueprint Reading, Recruiting', null, null, null),
  (630, 46, 'Paloma Ortiz', 'paloma-ortiz', 'Charlotte, NC', 'Project Estimator', 'full_time', '2020-01-20', null, true,
   'Construction Estimating, AutoCAD, Blueprint Reading, Budgeting, Microsoft Excel', 'Carolina Builders', 'Estimating Assistant', 3),

  -- ===== Vantage Row Realty (47) =====
  (631, 47, 'Tamika Gordon', 'tamika-gordon', 'Atlanta, GA', 'Leasing Agent', 'full_time', '2021-07-12', null, true,
   'Leasing, Customer Service, Negotiation, Property Management, Social Media', null, null, null),
  (632, 47, 'Henrik Strand', 'henrik-strand', 'Atlanta, GA', 'Commercial Broker', 'full_time', '2015-02-23', null, false,
   'Commercial Real Estate, Negotiation, Market Analysis, Financial Modeling, Public Speaking', 'Peachtree Property Group', 'Analyst', 4),

  -- ===== Kestrel Cyber Defense (48) =====
  (633, 48, 'Ingrid Halvorsen', 'ingrid-halvorsen', 'Reston, VA', 'Security Engineer', 'full_time', '2018-09-17', null, true,
   'Cybersecurity, Python, Linux, AWS, Terraform, Bash', 'Fortgate Networks', 'Network Analyst', 3),
  (634, 48, 'Derek Chu', 'derek-chu', 'Remote, US', 'Penetration Tester', 'full_time', '2021-04-26', null, false,
   'Cybersecurity, Python, Linux, Bash, Network Engineering', null, null, null),
  (635, 48, 'Aaliyah Simmons', 'aaliyah-simmons', 'Reston, VA', 'Compliance Analyst', 'full_time', '2022-10-10', null, true,
   'Regulatory Compliance, Risk Management, Cybersecurity, Project Management, Microsoft Excel', null, null, null),

  -- ===== Helix Harbor Biosciences (49) =====
  (636, 49, 'Ximena Castillo', 'ximena-castillo', 'San Diego, CA', 'Research Scientist', 'full_time', '2019-06-03', null, false,
   'Clinical Trials, Statistics, Python, Data Analysis, Regulatory Affairs', 'Pacific Genomics Lab', 'Lab Technician', 4),
  (637, 49, 'Bryce Tanner', 'bryce-tanner', 'San Diego, CA', 'Lab Technician', 'full_time', '2023-06-12', null, true,
   'Quality Control, Data Analysis, Microsoft Excel, Hazardous Materials Handling, Statistics', null, null, null),
  (638, 49, 'Sana Mirza', 'sana-mirza', 'San Diego, CA', 'Bioinformatics Engineer', 'full_time', '2020-10-19', null, true,
   'Python, Pandas, SQL, Machine Learning, Statistics, Docker', 'Torrey Data Sciences', 'Data Analyst', 2),

  -- ===== Meridian Valley Health (50) =====
  (639, 50, 'Gloria Pacheco', 'gloria-pacheco', 'Kansas City, MO', 'Registered Nurse', 'full_time', '2016-09-12', null, true,
   'Patient Care, Medication Administration, Electronic Health Records, BLS Certification, Infection Control', 'Prairie Medical Center', 'Nurse Aide', 3),
  (640, 50, 'Winston Ayers', 'winston-ayers', 'Kansas City, MO', 'Pharmacy Technician', 'full_time', '2019-02-04', null, false,
   'Pharmacy Operations, Medication Administration, Inventory Management, HIPAA Compliance, Customer Service', null, null, null),
  (641, 50, 'Charlotte Dunn', 'charlotte-dunn', 'Kansas City, MO', 'Health Informatics Analyst', 'full_time', '2021-11-08', null, true,
   'Electronic Health Records, SQL, Data Analysis, Tableau, HIPAA Compliance', 'Midwest Care Network', 'Data Entry Specialist', 2),

  -- ===== Summit Ridge Broadband (51) =====
  (642, 51, 'Rodrigo Espinoza', 'rodrigo-espinoza', 'Billings, MT', 'Fiber Technician', 'full_time', '2018-05-07', null, false,
   'Fiber Splicing, Network Engineering, Electrical Wiring, Customer Service, OSHA Compliance', null, null, null),
  (643, 51, 'Shelby Archer', 'shelby-archer', 'Billings, MT', 'Network Operations Engineer', 'full_time', '2020-12-07', null, true,
   'Network Engineering, Linux, Python, Bash, Cybersecurity', 'Big Sky Wireless', 'NOC Technician', 3),

  -- ===== Fieldnote Analytics (52) =====
  (644, 52, 'Kiran Joshi', 'kiran-joshi', 'Raleigh, NC', 'Analytics Engineer', 'full_time', '2022-04-04', null, true,
   'SQL, dbt, Snowflake, Python, Data Modeling', null, null, null),
  (645, 52, 'Beth Sandoval', 'beth-sandoval', 'Remote, US', 'Product Designer', 'full_time', '2021-05-24', null, false,
   'Figma, UX Design, UI Design, User Research, Prototyping', 'Cedarlane Digital', 'Visual Designer', 3),

  -- ===== Driftwood Inn Collective (53) =====
  (646, 53, 'Marguerite Boudreaux', 'marguerite-boudreaux', 'Savannah, GA', 'General Manager', 'full_time', '2013-06-10', null, false,
   'Guest Services, Revenue Management, Recruiting, Budgeting, Event Planning', null, null, null),
  (647, 53, 'Colby Rhodes', 'colby-rhodes', 'Savannah, GA', 'Line Cook', 'part_time', '2023-04-17', null, true,
   'Food Safety, Kitchen Management, Catering Operations, Baking, Menu Development', null, null, null),

  -- ===== Peak Form Fitness (54) =====
  (648, 54, 'Tasha Greene', 'tasha-greene', 'Salt Lake City, UT', 'Personal Trainer', 'freelance', '2020-06-22', null, true,
   'Personal Training, Customer Service, Social Media, Nutrition Coaching, Public Speaking', null, null, null),
  (649, 54, 'Nolan Yoo', 'nolan-yoo', 'Salt Lake City, UT', 'Studio Manager', 'full_time', '2018-09-24', null, false,
   'Recruiting, Budgeting, Customer Service, Point of Sale Systems, Email Marketing', 'Summit Yoga Co-op', 'Instructor', 3);

-- ---------- 3. The job listings ----------
-- Written as short structured rows; section 8 turns each one into the markdown text the
-- app stores in `job_listings.description`:
--     <summary>
--
--     ## Requirements
--     - <each skill in `required`>
--
--     ## Nice to have
--     - <each skill in `nice`>
-- That layout is on purpose: the matcher (src/lib/match.ts) gives skills under a
-- "Requirements" heading three times the weight of skills under "Nice to have", and every
-- skill name here is also added to the `skills` table (section 7), so the matcher recognises
-- it even when it is not in the built-in list (src/lib/common-skills.ts), e.g. "Welding".
--   required / nice : comma-separated skill names, same spelling as in the people list
-- (No apostrophes in the text below, to keep the SQL quoting simple.)
drop table if exists pg_temp.seed_jobs;
create temp table seed_jobs (
  n int primary key,
  company_n int not null,
  title text not null,
  summary text not null,
  required text not null,
  nice text,
  job_id uuid generated always as (('5eed0000-0000-4000-c000-' || lpad(n::text, 12, '0'))::uuid) stored
);

insert into seed_jobs (n, company_n, title, summary, required, nice) values
  -- ===== Microsoft (5) =====
  (1, 5, 'Senior Software Engineer, Azure Networking',
   'Build and run the services that carry traffic for Azure customers. You will design APIs, review code and improve the reliability of systems that run at very large scale.',
   'C#, .NET, Distributed Systems, Azure, Unit Testing', 'Kubernetes, Golang'),
  (2, 5, 'Product Manager, Collaboration Tools',
   'Own the roadmap for a team communication product. You will work with engineers and designers, study how customers use the product and decide what to build next.',
   'Product Management, Roadmapping, User Research, Data Analysis', 'SQL, Agile'),
  (3, 5, 'Customer Success Account Manager',
   'Help large customers adopt cloud services and get value from them. You will run regular reviews, plan renewals and bring product feedback back to the engineering teams.',
   'Account Management, Customer Success, Azure, Negotiation', 'Public Speaking, Salesforce'),
  (4, 5, 'Security Engineer, Identity',
   'Protect the sign-in and identity systems that millions of people rely on. You will review designs, investigate incidents and build tools that spot abuse.',
   'Cybersecurity, Python, Azure, Distributed Systems', 'C#, Terraform'),

  -- ===== Salesforce (6) =====
  (5, 6, 'Software Engineer, Platform',
   'Build the services that let customers extend the platform with their own data and workflows. You will write backend code, join the on-call rotation and mentor newer engineers.',
   'Java, REST APIs, SQL, Microservices, Unit Testing', 'Kafka, Kubernetes'),
  (6, 6, 'Enterprise Account Executive',
   'Sell cloud software to large customers. You will find new business, run long sales cycles and work with solution engineers to show the value of the product.',
   'Salesforce, Negotiation, Account Management, Forecasting', 'Public Speaking'),
  (7, 6, 'Data Scientist, Customer Insights',
   'Use data to help customers understand and predict their own sales and service results. You will build models, explain them to non-technical colleagues and measure their effect.',
   'Python, Machine Learning, SQL, Statistics', 'Snowflake, Tableau, LLMs'),

  -- ===== Walmart (7) =====
  (8, 7, 'Store Operations Manager',
   'Lead a team of department managers in a large store. You will schedule staff, keep shelves stocked and make sure customers have a good visit.',
   'Store Operations, Customer Service, Recruiting, Budgeting', 'Loss Prevention, Merchandising'),
  (9, 7, 'Distribution Center Operations Supervisor',
   'Run a shift in a busy distribution center. You will direct associates, enforce the safety rules and make sure trucks leave on time.',
   'Warehouse Management, Forklift Operation, OSHA Compliance, Inventory Management', 'Lean Manufacturing'),
  (10, 7, 'Software Engineer, E-commerce Search',
   'Improve how shoppers find products on the website and app. You will work on ranking, query handling and the services behind them.',
   'Java, Kafka, Microservices, SQL, Elasticsearch', 'Machine Learning, Docker'),
  (11, 7, 'Supply Chain Analyst',
   'Study how goods move from suppliers to stores and find ways to cut delay and cost. You will build reports, run forecasts and present findings to planners.',
   'Supply Chain, Forecasting, SQL, Microsoft Excel, Data Analysis', 'Tableau, Python'),

  -- ===== Target (8) =====
  (12, 8, 'Merchandising Analyst',
   'Help category teams decide what to stock and how to price it. You will analyze sales data, track trends and recommend changes to the product mix.',
   'Merchandising, Data Analysis, Microsoft Excel, Forecasting', 'Tableau, SQL'),
  (13, 8, 'Data Engineer',
   'Build the data pipelines that feed reporting and planning across stores and online. You will keep jobs reliable and make data easier to trust.',
   'Python, SQL, ETL, Apache Spark, Airflow', 'BigQuery, Kafka'),
  (14, 8, 'Store Team Leader',
   'Lead a group of team members during a shift. You will coach new hires, answer customer questions and keep your area looking its best.',
   'Customer Service, Store Operations, Conflict Resolution, Visual Merchandising', 'Point of Sale Systems'),

  -- ===== Johnson & Johnson (9) =====
  (15, 9, 'Regulatory Affairs Specialist',
   'Prepare and maintain the documents that let medical products reach the market. You will work with scientists and engineers and keep submissions accurate and on schedule.',
   'Regulatory Affairs, Clinical Documentation, Project Management, Quality Control', 'Data Analysis'),
  (16, 9, 'Clinical Research Associate',
   'Monitor clinical trial sites and check that studies follow the protocol. You will travel to sites, review records and report your findings.',
   'Clinical Trials, Clinical Documentation, Regulatory Affairs, Statistics', 'Data Analysis, Public Speaking'),
  (17, 9, 'Manufacturing Engineer, Medical Devices',
   'Improve the production lines that build surgical devices. You will fix quality problems, update work instructions and lead small improvement projects.',
   'Lean Manufacturing, Six Sigma, Quality Control, AutoCAD', 'SolidWorks, Preventive Maintenance'),

  -- ===== Pfizer (10) =====
  (18, 10, 'Process Engineer, Sterile Manufacturing',
   'Support the processes that fill and package injectable medicines. You will look into deviations, run improvement studies and write procedures.',
   'Quality Control, Six Sigma, Statistics, Lean Manufacturing', 'Preventive Maintenance, Regulatory Affairs'),
  (19, 10, 'Biostatistics Programmer',
   'Write the code that turns clinical trial data into tables and figures. You will check your work carefully and document it so regulators can follow it.',
   'Python, SQL, Statistics, Clinical Trials', 'Data Modeling, Pandas'),

  -- ===== HCA Healthcare (11) =====
  (20, 11, 'Registered Nurse, Medical-Surgical Unit',
   'Care for adult patients recovering from surgery or illness. You will assess patients, give medications and work closely with doctors and families.',
   'Patient Care, Medication Administration, Electronic Health Records, BLS Certification', 'ACLS Certification, Triage'),
  (21, 11, 'Emergency Department Nurse',
   'Care for people arriving at a busy emergency department. You will sort patients by urgency, start treatment and stay calm under pressure.',
   'Triage, Patient Care, ACLS Certification, BLS Certification, Medication Administration', 'Conflict Resolution'),
  (22, 11, 'Medical Coder',
   'Turn clinical notes and test results into accurate billing codes. You will check records for gaps and work with clinicians to clear up questions.',
   'Medical Coding, Medical Billing, HIPAA Compliance, Electronic Health Records', 'Microsoft Excel'),
  (23, 11, 'Hospital Operations Analyst',
   'Use data to help hospital leaders cut waiting times and make good use of rooms. You will build dashboards and recommend changes.',
   'Data Analysis, SQL, Tableau, Project Management', 'Budgeting, Forecasting'),

  -- ===== JPMorgan Chase (12) =====
  (24, 12, 'Software Engineer, Payments Platform',
   'Build services that move money safely and quickly. You will write and test Java code, join code reviews and help keep systems reliable.',
   'Java, Spring Boot, Microservices, SQL, Unit Testing', 'Kafka, AWS'),
  (25, 12, 'Investment Banking Analyst',
   'Support deal teams with models, presentations and research. You will work long hours at times and learn quickly from senior bankers.',
   'Financial Modeling, Microsoft Excel, Accounting, Forecasting', 'Public Speaking'),
  (26, 12, 'Credit Risk Analyst',
   'Judge how likely borrowers are to repay and report on exposure across the loan book. You will build models and explain the results to business leaders.',
   'Credit Analysis, Risk Management, Statistics, SQL, Python', 'Regulatory Compliance'),

  -- ===== Visa (13) =====
  (27, 13, 'Senior Software Engineer, Payment Processing',
   'Design and run low-latency services that approve card payments around the clock. You will care about correctness, speed and clear documentation.',
   'Java, Distributed Systems, Microservices, System Design, Kafka', 'Kubernetes, Golang'),
  (28, 13, 'Fraud Data Analyst',
   'Find patterns that point to fraud and help stop it without blocking honest customers. You will write queries, build reports and suggest new rules.',
   'SQL, Data Analysis, Python, Risk Management', 'Machine Learning, Anti-Money Laundering'),

  -- ===== Caterpillar (14) =====
  (29, 14, 'Manufacturing Supervisor',
   'Lead a production team making engine and machine parts. You will keep output on target, enforce safety rules and train operators.',
   'Lean Manufacturing, Quality Control, OSHA Compliance, Recruiting', 'Six Sigma, Preventive Maintenance'),
  (30, 14, 'Mechanical Design Engineer',
   'Design components for heavy equipment from concept to release. You will model parts, run simulations and work with suppliers and factories.',
   'Mechanical Design, SolidWorks, FEA Simulation, AutoCAD', 'Systems Engineering'),

  -- ===== Boeing (15) =====
  (31, 15, 'Avionics Technician',
   'Install, test and repair electronic systems on aircraft. You will read technical drawings, follow strict procedures and record every step.',
   'Avionics, Aircraft Maintenance, Electrical Wiring, Blueprint Reading', 'Quality Control'),
  (32, 15, 'Systems Engineer',
   'Define requirements and test plans for flight-critical systems. You will trace each requirement to a test and review changes with other teams.',
   'Systems Engineering, Embedded Systems, Test Automation, C++', 'Python, MATLAB'),
  (33, 15, 'Program Manager, Defense Programs',
   'Keep a large program on schedule and on budget. You will manage risks, report to customers and bring many teams together.',
   'Program Management, Project Management, Budgeting, Negotiation', 'Agile'),

  -- ===== Ford Motor Company (16) =====
  (34, 16, 'Embedded Software Engineer, Vehicle Controls',
   'Write real-time software for the computers inside vehicles. You will test on benches and in cars and fix defects found by drivers and testers.',
   'C++, Embedded Systems, Linux, Unit Testing', 'Python, Git'),
  (35, 16, 'Battery Systems Engineer',
   'Help design and test battery packs for electric vehicles. You will analyze test data and work with suppliers to meet cost and safety targets.',
   'Battery Systems, Systems Engineering, MATLAB, Test Automation', 'Python'),
  (36, 16, 'Production Team Lead',
   'Guide an assembly team through each shift. You will coach operators, solve quality problems and keep the line running.',
   'Lean Manufacturing, Quality Control, OSHA Compliance, Preventive Maintenance', 'Recruiting'),

  -- ===== Tesla (17) =====
  (37, 17, 'Manufacturing Technician',
   'Keep production equipment running. You will troubleshoot machines, do scheduled maintenance and write down what you fix.',
   'Preventive Maintenance, PLC Programming, Electrical Wiring, OSHA Compliance', 'Quality Control'),
  (38, 17, 'Firmware Engineer',
   'Write the low-level code that runs on charging and power electronics. You will test on real hardware and work closely with electrical engineers.',
   'C++, Embedded Systems, Linux, Unit Testing', 'Python, Battery Systems'),
  (39, 17, 'Machine Learning Engineer, Vision',
   'Train and ship models that help vehicles see their surroundings. You will prepare data, run experiments and measure results on real roads.',
   'Python, PyTorch, Computer Vision, Machine Learning', 'C++, Deep Learning'),

  -- ===== ExxonMobil (18) =====
  (40, 18, 'Process Engineer, Refining',
   'Monitor and improve refinery units. You will analyze plant data, recommend changes and support safe start-ups and shutdowns.',
   'Data Analysis, Hazardous Materials Handling, Statistics, Environmental Compliance', 'Python, Preventive Maintenance'),
  (41, 18, 'Maintenance Technician',
   'Inspect and repair pumps, valves and piping at a large plant. You will follow permit rules and keep careful records.',
   'Preventive Maintenance, Pipeline Integrity, Hazardous Materials Handling, OSHA Compliance', 'Electrical Wiring'),

  -- ===== NextEra Energy (19) =====
  (42, 19, 'Grid Operations Analyst',
   'Watch the flow of power from wind and solar sites to the grid and flag problems early. You will build reports and help dispatchers plan.',
   'Grid Operations, Data Analysis, SQL, Forecasting', 'Python'),
  (43, 19, 'Wind Turbine Technician',
   'Climb, inspect and repair turbines at a wind farm. You will follow strict safety rules and work outdoors in all weather.',
   'Preventive Maintenance, Electrical Wiring, OSHA Compliance, PLC Programming', 'Blueprint Reading'),

  -- ===== Procter & Gamble (20) =====
  (44, 20, 'Associate Brand Manager',
   'Help run a household brand. You will study shoppers, plan product launches and work with agencies and sales teams.',
   'Brand Strategy, Content Marketing, Forecasting, Google Analytics', 'Public Speaking'),
  (45, 20, 'Supply Chain Planner',
   'Plan production and shipping so shelves stay full without extra stock. You will balance demand, factory capacity and delivery times.',
   'Supply Chain, Forecasting, Inventory Management, Microsoft Excel', 'SQL, Negotiation'),

  -- ===== Nike (21) =====
  (46, 21, 'Footwear Designer',
   'Turn trends and athlete feedback into new shoe designs. You will draw concepts, build prototypes and present ideas to product teams.',
   '3D Modeling, Prototyping, Graphic Design, Adobe Illustrator', 'Brand Strategy'),
  (47, 21, 'E-commerce Data Analyst',
   'Measure how shoppers behave on the website and app. You will build dashboards, run tests and share what you find.',
   'Google Analytics, SQL, Data Analysis, Tableau', 'SEO, Python'),

  -- ===== Starbucks (22) =====
  (48, 22, 'Store Manager',
   'Run a busy store. You will hire and coach partners, manage costs and make sure every customer gets a warm welcome.',
   'Store Operations, Recruiting, Food Safety, Budgeting, Customer Service', 'Conflict Resolution'),
  (49, 22, 'Barista Trainer',
   'Teach new baristas how to make drinks and serve customers. You will also help keep the store clean and safe.',
   'Barista Training, Customer Service, Food Safety', 'Point of Sale Systems'),
  (50, 22, 'Mobile Software Engineer',
   'Build features for the ordering app used by millions of customers. You will write code for phones and test it on real devices.',
   'React Native, TypeScript, REST APIs, Unit Testing', 'Kotlin, GraphQL'),

  -- ===== Marriott International (23) =====
  (51, 23, 'Revenue Manager',
   'Set room prices and manage availability for a group of hotels. You will study demand, forecast and report to property leaders.',
   'Revenue Management, Forecasting, Microsoft Excel, Data Analysis', 'Negotiation'),
  (52, 23, 'Event Sales Manager',
   'Sell meetings, weddings and conferences. You will give tours, write proposals and keep clients happy through the event.',
   'Event Planning, Negotiation, Account Management, Catering Operations', 'Public Speaking'),

  -- ===== UPS (24) =====
  (53, 24, 'Package Operations Supervisor',
   'Lead a loading and sorting team at a hub. You will enforce the safety rules, track volume and help the team meet delivery windows.',
   'Warehouse Management, OSHA Compliance, Forklift Operation, Recruiting', 'Lean Manufacturing'),
  (54, 24, 'Operations Research Analyst',
   'Use math to plan routes and staffing for a delivery network. You will build models, test ideas and show leaders what they mean.',
   'Route Planning, Python, SQL, Statistics, Forecasting', 'Data Modeling'),
  (55, 24, 'Delivery Driver',
   'Deliver packages to homes and businesses on a set route. You will drive safely, handle packages with care and greet customers politely.',
   'Commercial Driving, Route Planning, Customer Service', 'OSHA Compliance'),

  -- ===== The Walt Disney Company (25) =====
  (56, 25, 'Video Editor',
   'Cut trailers and short features for streaming and online channels. You will work with producers to tell a clear story under tight deadlines.',
   'Video Editing, Storytelling, Motion Graphics', 'Photography, Project Management'),
  (57, 25, 'Backend Engineer, Streaming',
   'Build services that deliver video to viewers worldwide. You will care about reliability, speed and keeping costs under control.',
   'Golang, Kubernetes, Distributed Systems, AWS', 'Kafka, Site Reliability'),

  -- ===== Coursera (26) =====
  (58, 26, 'Instructional Designer',
   'Work with universities and companies to turn their expertise into online courses. You will plan lessons, write activities and test them with learners.',
   'Instructional Design, Curriculum Design, Learning Management Systems, Project Management', 'Storytelling'),
  (59, 26, 'Frontend Engineer',
   'Build the pages learners use to watch lessons and take quizzes. You will focus on speed, accessibility and clean code.',
   'React, TypeScript, JavaScript, GraphQL', 'Unit Testing, Cypress'),

  -- ===== CBRE (27) =====
  (60, 27, 'Property Manager',
   'Look after the daily operation of an office building. You will manage vendors and budgets and keep tenants satisfied.',
   'Property Management, Budgeting, Negotiation, Leasing', 'Conflict Resolution'),

  -- ===== Deere & Company (28) =====
  (61, 28, 'Precision Agriculture Specialist',
   'Help farmers use data and machine guidance to grow more with less. You will visit farms, train customers and report on results.',
   'Precision Agriculture, Agronomy, Data Analysis, Customer Success', 'Python'),
  (62, 28, 'Embedded Software Engineer, Machine Controls',
   'Write software that runs on tractors and harvesters. You will test in the field and fix problems reported by customers.',
   'C++, Embedded Systems, Linux, Test Automation', 'Python'),

  -- ===== Brightwell Dental Group (29) =====
  (63, 29, 'Dental Hygienist',
   'Clean teeth, take x-rays and teach patients how to care for their mouths. You will work in a friendly team across several offices.',
   'Dental Hygiene, Patient Care, Infection Control, Electronic Health Records', 'Customer Service'),
  (64, 29, 'Dental Office Manager',
   'Run the front desk and the business side of a dental office. You will schedule staff, manage billing and keep patients happy.',
   'Medical Billing, Recruiting, HIPAA Compliance, Customer Service', 'Budgeting'),

  -- ===== Cedar & Sage Kitchens (30) =====
  (65, 30, 'Sous Chef',
   'Run the kitchen line on busy nights and help plan seasonal menus. You will train cooks and keep food safe.',
   'Kitchen Management, Menu Development, Food Safety', 'Catering Operations, Recruiting'),

  -- ===== Pinecrest Pediatrics (31) =====
  (66, 31, 'Pediatric Nurse',
   'Care for children from newborns to teenagers. You will give vaccines, check growth and talk with worried parents.',
   'Patient Care, Medication Administration, BLS Certification, Electronic Health Records', 'Triage'),
  (67, 31, 'Medical Assistant',
   'Prepare patients for their visits and support the clinic team. You will take vital signs, draw blood and update records.',
   'Phlebotomy, Patient Care, Electronic Health Records, BLS Certification', 'Customer Service'),

  -- ===== Ironbridge Fabrication (32) =====
  (68, 32, 'Certified Welder',
   'Weld steel parts for bridges and buildings to a drawing. You will inspect your own work and follow safety rules.',
   'Welding, Blueprint Reading, Quality Control, OSHA Compliance', 'Preventive Maintenance'),
  (69, 32, 'CNC Machinist',
   'Set up and run CNC machines to make precise parts. You will check finished parts against drawings.',
   'CNC Machining, Blueprint Reading, Quality Control', 'CAD Drafting, SolidWorks'),

  -- ===== Tidewater Freight Lines (33) =====
  (70, 33, 'Freight Dispatcher',
   'Assign loads to drivers and keep trucks moving. You will talk with customers and drivers all day and solve problems fast.',
   'Dispatching, Route Planning, Fleet Management, Customer Service', 'Freight Brokerage'),
  (71, 33, 'Logistics Coordinator',
   'Book freight and track shipments from pickup to delivery. You will keep customers informed and the paperwork correct.',
   'Freight Brokerage, Supply Chain, Customs Compliance, Microsoft Excel', 'Negotiation'),

  -- ===== Lumen Classroom Labs (34) =====
  (72, 34, 'Full Stack Developer',
   'Build the tools teachers use to run lab lessons. You will work in a very small team and ship changes every week.',
   'JavaScript, React, Node.js, PostgreSQL, REST APIs', 'TypeScript, Git'),

  -- ===== Paperkite Studio (35) =====
  (73, 35, 'Senior Brand Designer',
   'Design logos, packaging and campaigns for small business clients. You will lead projects from the first drawing to the final files.',
   'Brand Strategy, Graphic Design, Adobe Illustrator, Adobe Photoshop', 'Motion Graphics, Figma'),

  -- ===== Quillfeather Press (36) =====
  (74, 36, 'Copy Editor',
   'Edit books and articles for clarity, style and accuracy. You will keep to schedules and work with authors.',
   'Editing and Proofreading, Copywriting, Project Management', 'Content Marketing'),

  -- ===== Sunmeadow Farms Cooperative (37) =====
  (75, 37, 'Agronomist',
   'Advise growers on soil, seed and water. You will walk fields, collect samples and write simple plans.',
   'Agronomy, Crop Planning, Environmental Compliance, Data Analysis', 'Precision Agriculture'),
  (76, 37, 'Food Safety Coordinator',
   'Make sure packing sheds follow food safety rules. You will run audits, train staff and handle inspector visits.',
   'Food Safety, Quality Control, Regulatory Affairs, Microsoft Excel', 'Environmental Compliance'),

  -- ===== Gridline Solar (38) =====
  (77, 38, 'Solar Installer',
   'Install rooftop and ground-mounted solar systems. You will wire panels, follow electrical codes and work with a crew outdoors.',
   'Solar Installation, Electrical Wiring, OSHA Compliance, Blueprint Reading', 'Customer Service'),

  -- ===== Copperline Credit Union (39) =====
  (78, 39, 'Mortgage Loan Officer',
   'Help members buy and refinance homes. You will explain options, review applications and guide members to closing.',
   'Loan Underwriting, Credit Analysis, Customer Service, Regulatory Compliance', 'Negotiation, Financial Planning'),

  -- ===== Marlowe & Finch LLP (40) =====
  (79, 40, 'Litigation Paralegal',
   'Support attorneys on court cases. You will gather documents, draft filings and manage deadlines.',
   'Legal Research, Litigation Support, Contract Drafting', 'Microsoft Excel, Regulatory Compliance'),

  -- ===== Anchorpoint Insurance (41) =====
  (80, 41, 'Claims Adjuster',
   'Investigate property and auto claims and decide fair payments. You will visit sites, talk with customers and write clear reports.',
   'Claims Adjusting, Negotiation, Customer Service, Risk Management', 'Regulatory Compliance'),
  (81, 41, 'Actuarial Analyst',
   'Estimate future claims and set prices for policies. You will build models and explain your assumptions to managers.',
   'Statistics, Python, SQL, Risk Management, Forecasting', 'Microsoft Excel'),

  -- ===== Skyfold Aviation Services (42) =====
  (82, 42, 'Aircraft Mechanic',
   'Inspect and repair small and regional aircraft. You will follow maintenance manuals and sign off completed work.',
   'Aircraft Maintenance, Blueprint Reading, Quality Control, Preventive Maintenance', 'Avionics'),
  (83, 42, 'Avionics Technician',
   'Test and repair cockpit electronics. You will troubleshoot wiring and keep detailed records.',
   'Avionics, Electrical Wiring, Aircraft Maintenance', 'Embedded Systems'),

  -- ===== Nimbus Bakery Collective (43) =====
  (84, 43, 'Production Planner',
   'Schedule bakery lines and order ingredients so orders ship on time. You will track stock and talk with the floor team daily.',
   'Supply Chain, Inventory Management, Forecasting, Lean Manufacturing', 'Microsoft Excel'),

  -- ===== Open Door Community Fund (44) =====
  (85, 44, 'Grant Writer',
   'Write proposals that fund housing and food programs. You will research funders, track deadlines and report results.',
   'Grant Writing, Fundraising, Editing and Proofreading, Budgeting', 'Community Outreach'),
  (86, 44, 'Case Manager',
   'Help families find housing, food and work. You will meet clients, make plans and connect them to partner organizations.',
   'Case Management, Community Outreach, Conflict Resolution', 'Spanish, Volunteer Coordination'),

  -- ===== Foxglove Games (45) =====
  (87, 45, 'Gameplay Programmer',
   'Build the rules and controls of our next game. You will prototype ideas quickly and fix bugs found in playtests.',
   'C++, Unity Engine, Game Design, Git', 'Unit Testing'),
  (88, 45, '3D Environment Artist',
   'Model and texture the places players explore. You will work with designers to match the look and keep scenes fast.',
   '3D Modeling, Graphic Design, Prototyping', 'Adobe Photoshop, Motion Graphics'),

  -- ===== Stonebrook Construction (46) =====
  (89, 46, 'Project Estimator',
   'Price commercial building projects. You will read plans, ask suppliers for quotes and write bids.',
   'Construction Estimating, Blueprint Reading, AutoCAD, Microsoft Excel', 'Budgeting'),

  -- ===== Vantage Row Realty (47) =====
  (90, 47, 'Leasing Agent',
   'Show apartments, answer questions and sign new residents. You will also post listings and follow up on leads.',
   'Leasing, Customer Service, Property Management, Social Media', 'Negotiation'),

  -- ===== Kestrel Cyber Defense (48) =====
  (91, 48, 'Security Engineer',
   'Find and fix weaknesses in customer cloud systems. You will write tools, run reviews and explain risks in plain language.',
   'Cybersecurity, Python, Linux, AWS', 'Terraform, Bash'),
  (92, 48, 'Compliance Analyst',
   'Help customers meet security standards. You will gather evidence, write reports and track fixes.',
   'Regulatory Compliance, Risk Management, Cybersecurity, Project Management', 'Microsoft Excel'),

  -- ===== Helix Harbor Biosciences (49) =====
  (93, 49, 'Research Scientist',
   'Design and run experiments that move new treatments toward trials. You will analyze data and present at team meetings.',
   'Statistics, Python, Data Analysis, Clinical Trials', 'Regulatory Affairs'),
  (94, 49, 'Bioinformatics Engineer',
   'Build pipelines that process lab sequencing data. You will keep them reproducible and easy for scientists to use.',
   'Python, Pandas, SQL, Docker, Statistics', 'Machine Learning'),

  -- ===== Meridian Valley Health (50) =====
  (95, 50, 'Pharmacy Technician',
   'Fill prescriptions under a pharmacist and help patients with questions. You will manage stock and protect patient privacy.',
   'Pharmacy Operations, Medication Administration, Inventory Management, HIPAA Compliance', 'Customer Service'),
  (96, 50, 'Registered Nurse, Telemetry',
   'Care for patients with heart conditions who need constant monitoring. You will read monitors, give medications and teach patients about their care.',
   'Patient Care, Medication Administration, ACLS Certification, Electronic Health Records', 'BLS Certification, Triage'),

  -- ===== Summit Ridge Broadband (51) =====
  (97, 51, 'Fiber Technician',
   'Install and repair fiber lines to homes and farms. You will splice cable, test signals and talk with customers on site.',
   'Fiber Splicing, Network Engineering, Electrical Wiring, Customer Service', 'OSHA Compliance'),

  -- ===== Fieldnote Analytics (52) =====
  (98, 52, 'Analytics Engineer',
   'Turn raw customer data into tidy tables analysts can trust. You will write SQL models and set up tests.',
   'SQL, dbt, Snowflake, Data Modeling', 'Python, Airflow'),

  -- ===== Driftwood Inn Collective (53) =====
  (99, 53, 'Front Desk Supervisor',
   'Lead the front desk team at a historic inn. You will welcome guests, handle problems and manage the schedule.',
   'Guest Services, Conflict Resolution, Point of Sale Systems, Recruiting', 'Event Planning, Revenue Management'),

  -- ===== Peak Form Fitness (54) =====
  (100, 54, 'Personal Trainer',
   'Coach members one-on-one and in small groups. You will write workout plans and help people reach their goals.',
   'Personal Training, Nutrition Coaching, Customer Service', 'Social Media');

-- ---------- Safety net: every person and job must point at a company from section 1 ----------
-- A typo in `company_n` would make the joins below silently skip that row. This block turns
-- that into a loud error instead (it raises an exception, which stops the whole seed).
do $$
declare
  orphans int;
begin
  select count(*) into orphans
  from (
    select company_n from seed_people
    union all
    select company_n from seed_jobs
  ) refs
  where not exists (select 1 from seed_companies c where c.n = refs.company_n);
  if orphans > 0 then
    raise exception 'seed-more.sql: % person/job row(s) refer to a company number that does not exist', orphans;
  end if;
end $$;

-- ---------- 4. Auth users: the trigger creates the accounts + companies / people rows ----------
-- Same pattern as seed.sql. `on conflict (id) do nothing` skips users that already exist.
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  -- Supabase Auth expects these to be '' rather than NULL; NULLs can break listing users.
  confirmation_token, recovery_token, email_change_token_new, email_change
)
select
  '00000000-0000-0000-0000-000000000000', c.company_id, 'authenticated', 'authenticated',
  c.handle || '@seed.notlinkedin.test', '',
  '{"provider": "email", "providers": ["email"]}'::jsonb,
  -- The same metadata the sign-up form sends (see signUp in src/app/actions.ts).
  jsonb_build_object('account_type', 'company', 'handle', c.handle, 'display_name', c.name),
  now(), now(),
  '', '', '', ''
from seed_companies c
on conflict (id) do nothing;

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change_token_new, email_change
)
select
  '00000000-0000-0000-0000-000000000000', p.person_id, 'authenticated', 'authenticated',
  p.handle || '@seed.notlinkedin.test', '',
  '{"provider": "email", "providers": ["email"]}'::jsonb,
  jsonb_build_object('account_type', 'person', 'handle', p.handle, 'display_name', p.name),
  now(), now(),
  '', '', '', ''
from seed_people p
on conflict (id) do nothing;

-- ---------- 5. Profile details ----------
-- The trigger only creates empty `companies` / `people` rows, so fill them in. These are
-- UPDATEs (not part of the insert) so a re-run also refreshes rows seeded earlier.
update companies co
set industry = c.industry,
    size_range = c.size_range,
    website = c.website,
    location = c.location,
    description = c.description,
    stock_ticker = c.stock_ticker
from seed_companies c
where co.account_id = c.company_id;

-- The headline is "<title> at <company>", with "Former" in front when the job has ended
-- (the same wording seed.sql uses). `open_to_matches` has no column grant for users (see
-- migration 0006), but this file runs with database-owner rights, so it can set it.
update people pe
set headline = case when p.end_date is null then p.title || ' at ' || c.name
                    else 'Former ' || p.title || ' at ' || c.name end,
    location = p.location,
    open_to_matches = p.open_to_matches
from seed_people p
join seed_companies c on c.n = p.company_n
where pe.account_id = p.person_id;

-- ---------- 6. Work experiences ----------
-- The main job at the seeded company. `company_name` is copied from the company row, so it
-- matches the company's name (a work experience has no company_id since migration 0013).
insert into work_experiences
  (id, person_id, company_name, title, employment_type, start_date, end_date)
select
  p.experience_id, p.person_id, c.name, p.title, p.employment_type, p.start_date, p.end_date
from seed_people p
join seed_companies c on c.n = p.company_n
on conflict (id) do update
  set company_name = excluded.company_name,
      title = excluded.title,
      employment_type = excluded.employment_type,
      start_date = excluded.start_date,
      end_date = excluded.end_date;

-- The earlier job (where there is one): it ended the day before the main job started and
-- lasted `prev_years` years. `date - integer` subtracts days; `interval` maths gives the start.
insert into work_experiences
  (id, person_id, company_name, title, employment_type, start_date, end_date)
select
  p.prev_experience_id, p.person_id, p.prev_company, p.prev_title, 'full_time',
  (p.start_date - make_interval(years => p.prev_years))::date,
  p.start_date - 1
from seed_people p
where p.prev_company is not null
on conflict (id) do update
  set company_name = excluded.company_name,
      title = excluded.title,
      start_date = excluded.start_date,
      end_date = excluded.end_date;

-- ---------- 6b. Extra former jobs (so every company has enough people who can review it) ----------
-- Reviews (section 9) are written by people who worked at the company, and a company needs 3 of
-- them to show a score on the front-page scoreboard. 18 of the companies above have only two
-- employees in `seed_people`, so each of them gets one more reviewer: an EXISTING person (never
-- a new one: the integration tests count exactly 150 + 40 seeded people) who used to work there
-- before their earlier jobs. Everything is derived from `seed_people`, so the dates always fit:
--   - the stint ENDS the day before the person's earlier job began (or, with no earlier job,
--     the day before their main job began), so no two jobs of one person overlap;
--   - it lasted `years` years.
-- The roles are chosen to be believable for the person's career and for the company's trade.
drop table if exists pg_temp.seed_extra_jobs;
create temp table seed_extra_jobs (
  person_n int primary key,       -- the existing person (a seed_people.n)
  company_n int not null,         -- the company they used to work for (a seed_companies.n)
  title text not null,
  years int not null,
  experience_id uuid generated always as (('5eed0000-0000-4000-a200-' || lpad(person_n::text, 12, '0'))::uuid) stored
);

insert into seed_extra_jobs (person_n, company_n, title, years) values
  (632, 27, 'Associate Broker', 3),                 -- CBRE            <- a commercial broker
  (647, 30, 'Line Cook', 2),                        -- Cedar & Sage    <- a line cook
  (541, 32, 'Fabrication Technician', 3),           -- Ironbridge      <- a manufacturing supervisor
  (577, 33, 'Truck Driver', 3),                     -- Tidewater       <- a delivery driver
  (582, 34, 'Instructional Designer', 2),           -- Lumen Labs      <- an instructional designer
  (579, 35, 'Motion Graphics Artist', 2),           -- Paperkite       <- a video editor
  (562, 36, 'Marketing Associate', 2),              -- Quillfeather    <- a brand manager
  (559, 38, 'Solar Analyst', 2),                    -- Gridline Solar  <- a grid operations analyst
  (535, 39, 'Credit Analyst', 3),                   -- Copperline CU   <- a risk analyst
  (635, 40, 'Legal Assistant', 2),                  -- Marlowe & Finch <- a compliance analyst
  (609, 43, 'Quality Assurance Technician', 2),     -- Nimbus Bakery   <- a food safety coordinator
  (584, 44, 'Program Coordinator', 3),              -- Open Door       <- a partnerships manager
  (561, 46, 'Assistant Project Manager', 3),        -- Stonebrook      <- a project manager
  (585, 47, 'Leasing Consultant', 2),               -- Vantage Row     <- a property manager
  (537, 51, 'Network Analyst', 2),                  -- Summit Ridge    <- a cybersecurity analyst
  (518, 52, 'Data Analyst', 2),                     -- Fieldnote       <- a data engineer
  (573, 53, 'Front Desk Agent', 2),                 -- Driftwood Inn   <- a hotel front office manager
  (639, 54, 'Wellness Coach', 2);                   -- Peak Form       <- a nurse

-- The same company can't be both their main job and a former one (the review rule is "one review
-- per person per company"), and every id must exist. Fail loudly instead of seeding nonsense.
do $$
begin
  if exists (
    select 1 from seed_extra_jobs x
    left join seed_people p on p.n = x.person_n
    left join seed_companies c on c.n = x.company_n
    where p.n is null or c.n is null or p.company_n = x.company_n
  ) then
    raise exception 'seed_extra_jobs points at a missing person/company, or at the person''s own company';
  end if;
end $$;

insert into work_experiences
  (id, person_id, company_name, title, employment_type, start_date, end_date)
select
  x.experience_id, p.person_id, c.name, x.title, 'full_time',
  -- end = the day before the earlier job started (main start minus prev_years, minus one day);
  -- start = `years` before that end. `date - integer` subtracts days; make_interval does years.
  (((p.start_date - make_interval(years => coalesce(p.prev_years, 0)))::date - 1) - make_interval(years => x.years))::date,
  ((p.start_date - make_interval(years => coalesce(p.prev_years, 0)))::date - 1)::date
from seed_extra_jobs x
join seed_people p on p.n = x.person_n
join seed_companies c on c.n = x.company_n
on conflict (id) do update
  set company_name = excluded.company_name,
      title = excluded.title,
      start_date = excluded.start_date,
      end_date = excluded.end_date;

-- ---------- 7. Skills ----------
-- Every skill named by a person or a job goes into the shared `skills` table (a name that
-- already exists is skipped). The matcher reads this table as its vocabulary, so a skill
-- has to be here for a job posting to be recognised as asking for it.
insert into skills (name)
select distinct trim(s.name)
from (
  select unnest(string_to_array(skills, ',')) as name from seed_people
  union
  select unnest(string_to_array(required, ',')) from seed_jobs
  union
  select unnest(string_to_array(nice, ',')) from seed_jobs
) s
where trim(s.name) <> ''
on conflict (name) do nothing;

-- Link each person to their skills. `distinct` + `on conflict do nothing` keep a re-run (or a
-- skill listed twice) from failing on the (person_id, skill_id) primary key.
insert into person_skills (person_id, skill_id)
select distinct p.person_id, sk.id
from seed_people p
cross join lateral unnest(string_to_array(p.skills, ',')) as t(name)
join skills sk on sk.name = trim(t.name)
on conflict do nothing;

-- ---------- 8. Job listings ----------
-- Build the markdown description from the summary + the two skill lists (see section 3).
-- `with ordinality` numbers the skills so `string_agg ... order by` keeps them in the order
-- they were written. `created_at` is fixed (not now()) so the listings are spread over the
-- last six weeks and a re-run does not reshuffle them: n * 7 mod 45 is 1 to 44 days before
-- 9 December 2026.
-- Pay (migration 0067: required on every new posting) is fictional and deterministic too: every third job is
-- hourly ($18-$37, a $5 range), the rest yearly ($45,000-$134,000, a $15,000 range), all derived from j.n.
insert into job_listings (id, company_id, title, description, created_at, pay_min, pay_max, pay_period)
select
  j.job_id,
  c.company_id,
  j.title,
  j.summary
    || E'\n\n## Requirements\n'
    || (select string_agg('- ' || trim(r.skill), E'\n' order by r.i)
        from unnest(string_to_array(j.required, ',')) with ordinality as r(skill, i))
    || case
         when j.nice is null or trim(j.nice) = '' then ''
         else E'\n\n## Nice to have\n'
              || (select string_agg('- ' || trim(r.skill), E'\n' order by r.i)
                  from unnest(string_to_array(j.nice, ',')) with ordinality as r(skill, i))
       end,
  timestamptz '2026-12-09 12:00:00+00' - make_interval(days => (j.n * 7) % 45),
  case when j.n % 3 = 0 then 18 + (j.n * 7) % 20 else 45000 + ((j.n * 17) % 90) * 1000 end,
  case when j.n % 3 = 0 then 23 + (j.n * 7) % 20 else 60000 + ((j.n * 17) % 90) * 1000 end,
  case when j.n % 3 = 0 then 'hour' else 'year' end
from seed_jobs j
join seed_companies c on c.n = j.company_n
on conflict (id) do update
  set company_id = excluded.company_id,
      title = excluded.title,
      description = excluded.description,
      created_at = excluded.created_at,
      pay_min = excluded.pay_min,
      pay_max = excluded.pay_max,
      pay_period = excluded.pay_period;

-- ---------- 9. Company reviews (3 to 6 per company, so every company gets a score) ----------
-- Every company needs at least 3 reviews to appear on the front-page scoreboard (migration 0024),
-- and the score card on its profile needs reviews to show anything. The 4 companies in seed.sql
-- have 10 hand-written reviews each; for these 50 the reviews are GENERATED from small pools of
-- phrases, deterministically (no random(): a re-run, or a teammate's database, gets identical
-- rows). The recipe:
--   1. Each company has a "mood" from 1 (grim) to 5 (glowing), spread across the whole range.
--      The REAL companies never get mood 1: all of this is invented, and we don't put the harshest
--      invented reviews on real names.
--   2. Each reviewer's own tier is the company's mood, nudged up or down one step for about a
--      third of them (a glowing company can have a lukewarm review, a rough one a happy review).
--   3. The six ratings are the tier's base rating plus a little jitter taken from a hash of
--      (company, person, category), then clamped to 1-5.
--   4. Headline, pros and cons are picked from the tier's phrase pool by the same kind of hash.
--      `{company}` and `{role}` in a phrase are replaced by the company's name and the reviewer's job title.
--   5. Reviewers are the people who worked there: the main-job people of section 2 plus the former
--      employees of section 6b. A company with more than 3 of them keeps each extra one only when
--      its hash says so, and never more than 6, so companies end up with 3-6 reviews (the ones that
--      started with exactly 3 sit right on the scoreboard's boundary).
-- Like seed.sql, this file runs with database-owner rights, so it inserts straight into
-- `company_reviews` instead of going through create_my_company_review(); the work experience is
-- there for realism (that function requires one whose company name matches).

-- A stable "random" number from any text: the first 8 hex digits of its md5, as a number. It lives
-- in the session's private pg_temp schema and disappears with it (so it must be called as
-- pg_temp.seed_hash(...)).
create or replace function pg_temp.seed_hash(text) returns bigint
language sql immutable as $$ select ('x' || substr(md5($1), 1, 8))::bit(32)::bigint $$;

drop table if exists pg_temp.seed_company_mood;
create temp table seed_company_mood (
  company_n int primary key,
  mood int not null check (mood between 1 and 5)   -- 1 grim, 2 rough, 3 mixed, 4 good, 5 glowing
);
insert into seed_company_mood (company_n, mood) values
  -- the real companies (5-28): no mood 1
  (5, 4), (6, 4), (7, 3), (8, 3), (9, 5), (10, 3), (11, 2), (12, 3), (13, 5), (14, 4), (15, 2), (16, 3),
  (17, 2), (18, 2), (19, 4), (20, 4), (21, 3), (22, 4), (23, 3), (24, 2), (25, 4), (26, 5), (27, 3), (28, 4),
  -- the fictional ones (29-54): the full range
  (29, 5), (30, 4), (31, 5), (32, 3), (33, 1), (34, 4), (35, 5), (36, 2), (37, 4), (38, 5), (39, 4), (40, 2),
  (41, 3), (42, 4), (43, 5), (44, 3), (45, 1), (46, 2), (47, 1), (48, 5), (49, 4), (50, 3), (51, 2), (52, 4),
  (53, 1), (54, 3);

-- The phrase pools: tier x kind x seven phrases (idx 0-6). Headlines stay under 120 characters.
drop table if exists pg_temp.seed_review_phrases;
create temp table seed_review_phrases (
  tier int not null,
  kind text not null check (kind in ('headline', 'pros', 'cons')),
  idx int not null,
  body text not null,
  primary key (tier, kind, idx)
);
insert into seed_review_phrases (tier, kind, idx, body) values
  -- ===== tier 5: glowing =====
  (5, 'headline', 0, 'Genuinely the best job I''ve had'),
  (5, 'headline', 1, '{company} treats people like adults'),
  (5, 'headline', 2, 'I''d recommend {company} to anyone'),
  (5, 'headline', 3, 'Great people, real growth, fair pay'),
  (5, 'headline', 4, 'A team that actually has your back'),
  (5, 'headline', 5, 'Proud to work here'),
  (5, 'headline', 6, 'Wish I''d joined {company} years earlier'),
  (5, 'pros', 0, 'My manager invests in my growth and gives honest, kind feedback.'),
  (5, 'pros', 1, 'Pay and benefits are clearly above what I was offered elsewhere.'),
  (5, 'pros', 2, 'Colleagues share credit and help each other without being asked.'),
  (5, 'pros', 3, 'Flexible schedule that people really respect, including after hours.'),
  (5, 'pros', 4, 'As a {role} I learn something new every month and am trusted with real responsibility.'),
  (5, 'pros', 5, 'Leadership explains decisions and answers hard questions in the open.'),
  (5, 'pros', 6, 'Promotions are based on the work, and I have seen it happen.'),
  (5, 'cons', 0, 'Busy periods can run long, though the team always makes up the time.'),
  (5, 'cons', 1, 'Growth is fast, so processes sometimes lag behind.'),
  (5, 'cons', 2, 'Some internal tools could be better.'),
  (5, 'cons', 3, 'Popular teams are competitive to join.'),
  (5, 'cons', 4, 'The office gets noisy on busy days.'),
  (5, 'cons', 5, 'I wish there were even more chances to learn from other teams.'),
  (5, 'cons', 6, 'The occasional meeting that could have been an email.'),
  -- ===== tier 4: good =====
  (4, 'headline', 0, 'A solid place to build a career'),
  (4, 'headline', 1, 'Good people and good work, with small gripes'),
  (4, 'headline', 2, 'Mostly great, seen from the {role} seat'),
  (4, 'headline', 3, 'Fair, steady and supportive'),
  (4, 'headline', 4, 'I''m glad I joined {company}'),
  (4, 'headline', 5, 'Better than most places I''ve worked'),
  (4, 'headline', 6, 'Happy here, with room to improve'),
  (4, 'pros', 0, 'Supportive team and a manager who gives useful feedback.'),
  (4, 'pros', 1, 'Competitive pay, good benefits and sensible working hours.'),
  (4, 'pros', 2, 'Interesting work with plenty of room to take initiative.'),
  (4, 'pros', 3, 'The training budget is real and people are encouraged to use it.'),
  (4, 'pros', 4, 'Friendly culture where people collaborate across teams.'),
  (4, 'pros', 5, 'Time off is easy to take and nobody makes it awkward.'),
  (4, 'pros', 6, 'Clear expectations and fair reviews.'),
  (4, 'cons', 0, 'Crunch periods happen a couple of times a year.'),
  (4, 'cons', 1, 'Some decisions take longer than they should.'),
  (4, 'cons', 2, 'Pay rises are fair but not generous.'),
  (4, 'cons', 3, 'Communication between teams could be clearer.'),
  (4, 'cons', 4, 'Career paths past mid-level are less defined.'),
  (4, 'cons', 5, 'Tools and systems are a little dated in places.'),
  (4, 'cons', 6, 'The workload is uneven between teams.'),
  -- ===== tier 3: mixed =====
  (3, 'headline', 0, 'It''s a job: some good, some not'),
  (3, 'headline', 1, 'Depends heavily on your team'),
  (3, 'headline', 2, 'Okay pay, okay hours, okay culture'),
  (3, 'headline', 3, 'Decent, but not what I expected'),
  (3, 'headline', 4, 'Mixed feelings after my time as a {role}'),
  (3, 'headline', 5, 'Fine for a stepping stone'),
  (3, 'headline', 6, 'Good colleagues, slow decisions'),
  (3, 'pros', 0, 'My direct teammates are great to work with.'),
  (3, 'pros', 1, 'Pay is about average for the area and the benefits are fine.'),
  (3, 'pros', 2, 'Stable work and predictable hours most weeks.'),
  (3, 'pros', 3, 'Some interesting projects if you are willing to look for them.'),
  (3, 'pros', 4, 'Reasonable flexibility for appointments and family needs.'),
  (3, 'pros', 5, 'A recognisable name that looks good on a resume.'),
  (3, 'pros', 6, 'Colleagues are friendly even when the process is slow.'),
  (3, 'cons', 0, 'Raises are small and promotions feel slow.'),
  (3, 'cons', 1, 'Priorities change often, so projects get dropped.'),
  (3, 'cons', 2, 'Too many layers of approval for simple decisions.'),
  (3, 'cons', 3, 'Your experience depends heavily on which manager you land with.'),
  (3, 'cons', 4, 'Workload swings between very quiet and overwhelming.'),
  (3, 'cons', 5, 'Limited training budget and little mentoring.'),
  (3, 'cons', 6, 'Communication from leadership is patchy.'),
  -- ===== tier 2: rough =====
  (2, 'headline', 0, 'Tiring and underappreciated'),
  (2, 'headline', 1, 'Promising on paper, frustrating in practice'),
  (2, 'headline', 2, 'Too much work for too few people'),
  (2, 'headline', 3, 'Leadership isn''t listening'),
  (2, 'headline', 4, 'I stayed for my team, not for {company}'),
  (2, 'headline', 5, 'Not what was promised in the interview'),
  (2, 'headline', 6, 'Hard to recommend right now'),
  (2, 'pros', 0, 'A few genuinely good colleagues who make the days bearable.'),
  (2, 'pros', 1, 'The pay arrives on time and the basic benefits are there.'),
  (2, 'pros', 2, 'You can learn a lot about the industry if you stay curious.'),
  (2, 'pros', 3, 'The location and the commute are convenient.'),
  (2, 'pros', 4, 'Some flexibility on hours when things are quiet.'),
  (2, 'pros', 5, 'Plenty of work, so you are never bored.'),
  (2, 'pros', 6, 'A brand name that opens doors afterwards.'),
  (2, 'cons', 0, 'Understaffing means a lot of overtime and little recognition.'),
  (2, 'cons', 1, 'Pay has not kept up with the cost of living.'),
  (2, 'cons', 2, 'Managers are stretched thin and rarely give feedback.'),
  (2, 'cons', 3, 'Reorganisations every year leave everyone unsure of their role.'),
  (2, 'cons', 4, 'Promises about promotions and raises are quietly forgotten.'),
  (2, 'cons', 5, 'Little investment in training or tools.'),
  (2, 'cons', 6, 'Leadership is hard to reach and slow to react to problems.'),
  -- ===== tier 1: grim =====
  (1, 'headline', 0, 'I wouldn''t go back'),
  (1, 'headline', 1, 'Burnout is the business model'),
  (1, 'headline', 2, 'Constant turnover, constant chaos'),
  (1, 'headline', 3, 'Great on the website, grim on the floor'),
  (1, 'headline', 4, 'Do your research before accepting a {role} job here'),
  (1, 'headline', 5, 'Left as soon as I could'),
  (1, 'headline', 6, 'Underpaid, overworked and ignored'),
  (1, 'pros', 0, 'A handful of kind coworkers.'),
  (1, 'pros', 1, 'The paycheck is reliable.'),
  (1, 'pros', 2, 'You learn very quickly what you do not want in a workplace.'),
  (1, 'pros', 3, 'Not much else to say in its favour.'),
  (1, 'pros', 4, 'Some of the equipment is decent.'),
  (1, 'pros', 5, 'Parking is free and the building is close to transit.'),
  (1, 'pros', 6, 'It looks fine on a resume for about a month.'),
  (1, 'cons', 0, 'Chronic understaffing and constant overtime with no extra pay.'),
  (1, 'cons', 1, 'Management blames staff first and listens last.'),
  (1, 'cons', 2, 'Pay is below market and raises are rare.'),
  (1, 'cons', 3, 'High turnover means you keep training people who then leave.'),
  (1, 'cons', 4, 'Schedules change at short notice and time off is discouraged.'),
  (1, 'cons', 5, 'Feedback is ignored and problems are never fixed.'),
  (1, 'cons', 6, 'Morale is very low and good people leave quickly.');

-- Everyone who can review a company: the people whose MAIN job is there (section 2) and the former
-- employees of section 6b. `key` is the text every hash below is taken from, so one reviewer's
-- numbers never depend on anyone else's.
drop table if exists pg_temp.seed_reviews;
create temp table seed_reviews as
with candidates as (
  select p.n as person_n, p.person_id, p.company_n, p.experience_id, p.title, p.start_date, p.end_date
  from seed_people p
  union all
  select x.person_n, p.person_id, x.company_n, x.experience_id, x.title,
         (((p.start_date - make_interval(years => coalesce(p.prev_years, 0)))::date - 1) - make_interval(years => x.years))::date,
         ((p.start_date - make_interval(years => coalesce(p.prev_years, 0)))::date - 1)::date
  from seed_extra_jobs x
  join seed_people p on p.n = x.person_n
),
ranked as (
  select c.*,
         c.company_n || '-' || c.person_n as key,
         -- 1, 2, 3... within each company, in a stable but scrambled order
         row_number() over (partition by c.company_n order by pg_temp.seed_hash(c.company_n || '-' || c.person_n || '-order')) as rn
  from candidates c
),
kept as (
  -- The first 3 always review; the rest only when their hash says so (about 3 in 4), up to 6 in all.
  select * from ranked
  where rn <= 3 or (rn <= 6 and pg_temp.seed_hash(key || '-keep') % 4 <> 0)
),
tiered as (
  select k.*, m.mood,
         -- The reviewer's tier: the company's mood, nudged one step for about a third of them,
         -- never below 2 for a real company (companies 5-28) and always within 1-5.
         greatest(
           case when k.company_n <= 28 then 2 else 1 end,
           least(5, m.mood + case pg_temp.seed_hash(k.key || '-shift') % 6 when 0 then -1 when 1 then 1 else 0 end)
         ) as tier
  from kept k
  join seed_company_mood m on m.company_n = k.company_n
)
select
  ('5eed0000-0000-4000-b000-' || lpad(t.company_n::text, 4, '0') || lpad(t.person_n::text, 8, '0'))::uuid as review_id,
  c.company_id,
  t.person_id,
  t.experience_id,
  t.end_date is null as is_current,
  -- Rating = tier base (1.5 / 2.3 / 3.1 / 3.9 / 4.6) + jitter of -0.9 to +0.9 in steps of 0.45, rounded, clamped 1-5.
  -- One expression per category, each with its own hash so the six ratings differ from each other.
  greatest(1, least(5, round((array[1.5, 2.3, 3.1, 3.9, 4.6])[t.tier] + ((pg_temp.seed_hash(t.key || '-overall') % 5) - 2) * 0.45)::int)) as overall,
  greatest(1, least(5, round((array[1.5, 2.3, 3.1, 3.9, 4.6])[t.tier] + ((pg_temp.seed_hash(t.key || '-culture') % 5) - 2) * 0.45)::int)) as culture,
  greatest(1, least(5, round((array[1.5, 2.3, 3.1, 3.9, 4.6])[t.tier] + ((pg_temp.seed_hash(t.key || '-comp') % 5) - 2) * 0.45)::int)) as compensation,
  greatest(1, least(5, round((array[1.5, 2.3, 3.1, 3.9, 4.6])[t.tier] + ((pg_temp.seed_hash(t.key || '-wlb') % 5) - 2) * 0.45)::int)) as work_life_balance,
  greatest(1, least(5, round((array[1.5, 2.3, 3.1, 3.9, 4.6])[t.tier] + ((pg_temp.seed_hash(t.key || '-mgmt') % 5) - 2) * 0.45)::int)) as management,
  greatest(1, least(5, round((array[1.5, 2.3, 3.1, 3.9, 4.6])[t.tier] + ((pg_temp.seed_hash(t.key || '-growth') % 5) - 2) * 0.45)::int)) as career_growth,
  -- Text: one headline; pros and cons are one phrase, plus (for about two in three) a second,
  -- different phrase from the same pool. `{company}` / `{role}` are filled in last.
  replace(replace(
    (select body from seed_review_phrases where tier = t.tier and kind = 'headline' and idx = pg_temp.seed_hash(t.key || '-hl') % 7),
    '{company}', c.company_name), '{role}', lower(t.title)) as headline,
  replace(replace(
    (select body from seed_review_phrases where tier = t.tier and kind = 'pros' and idx = pg_temp.seed_hash(t.key || '-pro') % 7)
    || case when pg_temp.seed_hash(t.key || '-pro2') % 3 <> 0 then ' ' ||
         (select body from seed_review_phrases where tier = t.tier and kind = 'pros'
            and idx = (pg_temp.seed_hash(t.key || '-pro') % 7 + 1 + pg_temp.seed_hash(t.key || '-pro3') % 6) % 7)
       else '' end,
    '{company}', c.company_name), '{role}', lower(t.title)) as pros,
  replace(replace(
    (select body from seed_review_phrases where tier = t.tier and kind = 'cons' and idx = pg_temp.seed_hash(t.key || '-con') % 7)
    || case when pg_temp.seed_hash(t.key || '-con2') % 3 <> 0 then ' ' ||
         (select body from seed_review_phrases where tier = t.tier and kind = 'cons'
            and idx = (pg_temp.seed_hash(t.key || '-con') % 7 + 1 + pg_temp.seed_hash(t.key || '-con3') % 6) % 7)
       else '' end,
    '{company}', c.company_name), '{role}', lower(t.title)) as cons,
  -- Written 60 days to ~10 months before 1 December 2026, but never earlier than 60 days after the
  -- job started. The same instant is used for updated_at, so no review looks edited.
  greatest(
    timestamptz '2026-12-01 12:00:00+00' - make_interval(days => (pg_temp.seed_hash(t.key || '-when') % 300)::int),
    (t.start_date + 60)::timestamptz
  ) as reviewed_at
from tiered t
join (select a.id as company_id, co.name as company_name, sc.n as company_n
      from seed_companies sc
      join accounts a on a.id = sc.company_id
      join companies co on co.account_id = a.id) c on c.company_n = t.company_n;

insert into company_reviews
  (id, company_id, reviewer_id, work_experience_id, is_current_employee,
   overall_rating, culture_rating, compensation_rating,
   work_life_balance_rating, management_rating, career_growth_rating,
   headline, pros, cons, created_at, updated_at)
select
  r.review_id, r.company_id, r.person_id, r.experience_id, r.is_current,
  r.overall, r.culture, r.compensation, r.work_life_balance, r.management, r.career_growth,
  r.headline, r.pros, r.cons, r.reviewed_at, r.reviewed_at
from seed_reviews r
on conflict (id) do update
  set is_current_employee = excluded.is_current_employee,
      overall_rating = excluded.overall_rating,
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

-- ---------- 10. Clean up ----------
drop table seed_reviews;
drop table seed_review_phrases;
drop table seed_company_mood;
drop table seed_extra_jobs;
drop function pg_temp.seed_hash(text);
drop table seed_jobs;
drop table seed_people;
drop table seed_companies;
