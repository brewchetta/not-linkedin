-- seed-perks.sql: fictional benefits and perks for 27 of the seeded companies (migration 0040, the "Benefits &
-- perks" section on a company profile). Loaded by `supabase db reset` / `npm run db:start` after seed.sql and
-- seed-more.sql (listed in `sql_paths` of supabase/config.jsonc). SAFE TO RE-RUN: a row is only inserted when the
-- company has no perk with the same category and detail yet (and the table's own unique index refuses a second
-- row for the same category).
--
-- Everything here is INVENTED (the real companies have not told us any of this): never put it on a public site.
-- Companies are found by their handle, so no ids are written here. It needs migration 0040 and the seeded
-- companies from seed.sql / seed-more.sql. A company that isn't there is simply skipped.

with v (handle, category, detail) as (
  values
  -- Big tech and software
  ('adobe', 'health_insurance', 'Medical, dental and vision, employer pays most of the premium'),
  ('adobe', 'retirement_match', 'Match on the first 6% you save'),
  ('adobe', 'equity', 'Stock grants for most roles'),
  ('adobe', 'paid_time_off', 'Plus two company-wide recharge weeks a year'),
  ('adobe', 'learning_budget', 'Yearly budget for courses and conferences'),
  ('adobe', 'flexible_hours', NULL),
  ('nvidia', 'health_insurance', NULL),
  ('nvidia', 'equity', 'Stock purchase plan with a discount'),
  ('nvidia', 'bonus', 'Annual bonus tied to company results'),
  ('nvidia', 'retirement_match', NULL),
  ('nvidia', 'free_meals', 'Snacks and coffee at every site'),
  ('microsoft', 'health_insurance', NULL),
  ('microsoft', 'retirement_match', 'Match of up to 50% of what you save, to a limit'),
  ('microsoft', 'parental_leave', 'Paid leave for all new parents'),
  ('microsoft', 'remote_work', 'Hybrid by default; ask your manager about full remote'),
  ('microsoft', 'learning_budget', NULL),
  ('salesforce', 'paid_time_off', 'Plus paid days off to volunteer'),
  ('salesforce', 'wellness', 'Monthly wellness reimbursement'),
  ('salesforce', 'mental_health', 'Free counselling sessions through a partner'),
  ('salesforce', 'remote_work', NULL),
  ('fieldnote-analytics', 'remote_work', 'Fully remote, with two team weeks a year'),
  ('fieldnote-analytics', 'flexible_hours', 'Core hours 11 to 3, the rest is yours'),
  ('fieldnote-analytics', 'home_office', 'Desk, chair and monitor budget when you join'),
  ('fieldnote-analytics', 'learning_budget', 'A learning day every month'),
  ('kestrel-cyber-defense', 'health_insurance', NULL),
  ('kestrel-cyber-defense', 'learning_budget', 'Certification exams paid for'),
  ('kestrel-cyber-defense', 'bonus', 'Bonus for finding and fixing a serious issue'),
  ('foxglove-games', 'flexible_hours', 'No meetings on Fridays'),
  ('foxglove-games', 'free_meals', 'Team lunch twice a week'),
  ('foxglove-games', 'other', 'Game library: every game the studio ships, free'),
  -- Retail, food and hospitality
  ('walmart', 'health_insurance', NULL),
  ('walmart', 'tuition', 'Tuition paid for approved degrees'),
  ('walmart', 'retirement_match', NULL),
  ('target', 'health_insurance', NULL),
  ('target', 'other', 'Store discount for you and your household'),
  ('target', 'tuition', NULL),
  ('starbucks', 'health_insurance', 'Available to part-time workers who meet the hours'),
  ('starbucks', 'tuition', 'First degree covered through an online partner'),
  ('starbucks', 'free_meals', 'Free drink during every shift and a free bag of coffee each week'),
  ('cedar-and-sage', 'free_meals', 'Family meal before every dinner service'),
  ('cedar-and-sage', 'paid_time_off', NULL),
  ('cedar-and-sage', 'other', 'Cooking classes with the head chef'),
  ('marriott-international', 'other', 'Room discounts for you and your family worldwide'),
  ('marriott-international', 'health_insurance', NULL),
  ('marriott-international', 'relocation', 'Help moving for transfers between hotels'),
  ('driftwood-inn-collective', 'other', 'Free stays at sister inns once a year'),
  ('driftwood-inn-collective', 'flexible_hours', 'Shift swaps by text, no questions asked'),
  -- Health, education and community
  ('hca-healthcare', 'health_insurance', NULL),
  ('hca-healthcare', 'tuition', 'Nursing and technician degrees partly paid'),
  ('hca-healthcare', 'childcare', 'Discounted childcare near the larger hospitals'),
  ('hca-healthcare', 'mental_health', NULL),
  ('meridian-valley-health', 'paid_time_off', NULL),
  ('meridian-valley-health', 'tuition', NULL),
  ('meridian-valley-health', 'retirement_match', 'Match up to 4%'),
  ('coursera', 'learning_budget', 'Every course on the platform, free for you'),
  ('coursera', 'remote_work', NULL),
  ('coursera', 'parental_leave', '16 weeks, fully paid'),
  ('lumen-classroom-labs', 'learning_budget', 'Books and workshops reimbursed'),
  ('lumen-classroom-labs', 'flexible_hours', 'Summers with shorter weeks'),
  ('lumen-classroom-labs', 'paid_time_off', NULL),
  ('open-door-community-fund', 'paid_time_off', 'Plus a paid volunteer week'),
  ('open-door-community-fund', 'flexible_hours', NULL),
  ('open-door-community-fund', 'mental_health', 'Quarterly wellbeing day for the whole team'),
  -- Making, building and moving things
  ('caterpillar', 'health_insurance', NULL),
  ('caterpillar', 'retirement_match', 'Match plus a pension for long-service workers'),
  ('caterpillar', 'tuition', NULL),
  ('ironbridge-fabrication', 'health_insurance', NULL),
  ('ironbridge-fabrication', 'learning_budget', 'Paid welding certification and apprenticeship'),
  ('ironbridge-fabrication', 'bonus', 'Safety bonus every quarter with no incidents'),
  ('ironbridge-fabrication', 'other', 'Steel-toe boots and gloves paid for, replaced when worn'),
  ('stonebrook-construction', 'learning_budget', 'Paid apprenticeship and licence exams'),
  ('stonebrook-construction', 'bonus', NULL),
  ('stonebrook-construction', 'other', 'Tool allowance every year'),
  ('ups', 'health_insurance', NULL),
  ('ups', 'tuition', 'Up to a set amount a year for classes'),
  ('ups', 'retirement_match', NULL),
  ('tidewater-freight', 'bonus', 'Mileage and on-time bonuses'),
  ('tidewater-freight', 'health_insurance', NULL),
  ('tidewater-freight', 'other', 'Home every weekend on regional routes'),
  ('gridline-solar', 'learning_budget', 'Paid solar installer training'),
  ('gridline-solar', 'health_insurance', NULL),
  ('gridline-solar', 'equity', 'Employee ownership after two years'),
  ('gridline-solar', 'commuter', 'Fuel card for crew vehicles used on the job'),
  -- Finance, law and design
  ('jpmorgan-chase', 'health_insurance', NULL),
  ('jpmorgan-chase', 'retirement_match', 'Match on your contribution'),
  ('jpmorgan-chase', 'bonus', NULL),
  ('jpmorgan-chase', 'parental_leave', NULL),
  ('marlowe-and-finch', 'paid_time_off', NULL),
  ('marlowe-and-finch', 'tuition', 'Bar exam fees and prep covered'),
  ('marlowe-and-finch', 'commuter', 'Pre-tax transit pass'),
  ('paperkite-studio', 'remote_work', 'Work from home three days a week'),
  ('paperkite-studio', 'learning_budget', 'Yearly budget for courses and design books'),
  ('paperkite-studio', 'free_meals', 'Snacks, fruit and good coffee'),
  ('paperkite-studio', 'other', 'Friday afternoons kept free for side projects')
)
insert into company_perks (company_id, category, detail)
select a.id, v.category, v.detail
from v
join accounts a on a.handle = v.handle and a.account_type = 'company'
where not exists (
  select 1 from company_perks p
  where p.company_id = a.id and p.category = v.category and p.detail is not distinct from v.detail
)
on conflict (company_id, category) where category <> 'other' do nothing;
