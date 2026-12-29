-- Sample Happy Hour threads and posts (fictional), so "Trending topics" (migration 0069) has something to rank.
--
-- Run by `supabase db reset` (listed after seed-more.sql in supabase/config.jsonc, because it needs those
-- accounts) and can be pasted into the SQL editor. Never run it on a public site: everything here is invented.
--
-- WHAT IT MAKES: 14 threads in 8 categories, about 125 posts, written by the fictional seed accounts
-- (people 5eed0000-0000-4000-9000-..., one company 5eed0000-0000-4000-8000-...).
--   * Threads 1-12 are active THIS WEEK with clearly different activity (15 posts down to 2), so the
--     ranking is easy to check and threads 11 and 12 fall just outside the top 10.
--   * Thread 13 is long (13 posts) but only 3 of them are from this week: it shows that the list ranks
--     RECENT activity, not all-time size (it lands outside the top 10).
--   * Thread 14 is busy but every post is 10-30 days old: it shows the 7-day window (it never trends).
--   Some posts are under a generated alias (people only; companies always post under their own name),
--   exactly like real anonymous posts: the alias comes from get_or_create_board_alias (migration 0027).
--
-- TIMES ARE RELATIVE TO now(), because "trending" is about the past week. The list goes stale after a
-- week; RE-RUN the file to bring the times up to date. That is safe: fixed ids (threads
-- 5eed0000-0000-4000-e000-..., posts ...-e100-...) plus `on conflict` update the same rows (title,
-- body, time) instead of adding new ones, and a real reply someone added to a seeded thread is kept.
--
-- Every title and post goes through the database language screen (screen_text, migration 0029) first,
-- the same check members' posts get; a blocked text stops the whole seed with an error.
do $$
declare
  v_people uuid[];
  v_companies uuid[];
  r record;
  k int;
  v_total int;
  v_old int;
  v_thread uuid;
  v_author uuid;
  v_anon boolean;
  v_alias text;
  v_at timestamptz;
begin
  select array_agg(id order by id) into v_people from accounts where id::text like '5eed0000-0000-4000-9000-%';
  select array_agg(id order by id) into v_companies from accounts where id::text like '5eed0000-0000-4000-8000-%';
  if v_people is null or v_companies is null then
    raise notice 'seed-board.sql: no seed accounts found; run seed-more.sql first';
    return;
  end if;

  -- One row per thread:
  --   n            thread number (its fixed id ends in n)
  --   slug         the category
  --   opener       'p' = a seed person, 'c' = a seed company (companies can't be anonymous)
  --   anon_every   0 = nobody uses an alias; 2 = posts 1, 3, 5... are under an alias; 3 = posts 1, 4, 7...
  --   recent       how many of the LAST posts fall in the past week (the rest go 30 to 10 days back)
  --   from_h/to_h  the recent posts are spread evenly from `from_h` hours ago to `to_h` hours ago
  --   posts        the opening post first, then the replies, oldest first
  for r in
    select * from (values
  (1, 'office-hours', 'How do you explain a career gap in an interview?', 'p', 3, 15, 140, 1, array[
    'I took eighteen months off to care for a parent and I am back on the job market. Every interviewer asks about the gap and I freeze. How do you all answer it?',
    'Keep it short and honest: "I was caring for a family member, that is resolved, and I am ready to commit full time." Then move on to what you did to stay sharp.',
    'Agree with keeping it short. The longer the explanation, the more it sounds like something to worry about.',
    'Did you do anything during the gap? Courses, volunteering, helping a friend with their business? Those count.',
    'I did a bookkeeping course online and helped my cousin set up invoicing for her bakery.',
    'That is great material. Lead with the bakery work. It is real experience with a real result.',
    'As a hiring manager: I care far less about the gap than people think. I care whether you can do the job now.',
    'Practice the answer out loud ten times. It stops feeling like a confession and starts feeling like a fact.',
    'You can also put the gap on your resume as a line item, "Family caregiver, 2025-2026". It removes the surprise.',
    'I did exactly that last year and nobody asked about it twice.',
    'One more tip: do not apologize. You did something important.',
    'Thank you all. I tried the short version in a phone screen today and it went fine.',
    'Nice! Let us know how the next round goes.',
    'Second interview booked for Thursday.',
    'Good luck Thursday. You have got this.'
  ]),
  (2, 'venting', 'Return-to-office mandate with two weeks'' notice', 'p', 2, 14, 100, 2, array[
    'Our company just announced five days a week in the office, starting in two weeks. I moved an hour away during remote work, with their blessing.',
    'Two weeks is not enough time to sort out childcare, let alone a commute.',
    'Same thing happened to us in the spring. Half the team quietly started job hunting the same day.',
    'Ask HR in writing whether exceptions exist. Sometimes there is a process nobody advertises.',
    'I asked. The answer was "speak to your manager", and my manager said "speak to HR".',
    'Classic. Keep a written record of every answer.',
    'Is there any data behind it, or is it just a feeling from the leadership team?',
    'Apparently "collaboration". We collaborate on video calls with people in other offices anyway.',
    'If it helps, the companies on the scoreboard with the best scores here are mostly hybrid.',
    'Two weeks of notice for a change that big says a lot about how they see staff.',
    'I am going to ask for a three-month transition. Worst case they say no.',
    'Good plan. Frame it as keeping projects on schedule.',
    'Update: they agreed to three days a week for people who moved during remote work. Not perfect, but better.',
    'That is a real win. Asking worked.'
  ]),
  (3, 'coworking', 'Who is coworking at the downtown library this week?', 'p', 0, 12, 150, 3, array[
    'I will be at the downtown library, second floor, Tuesday to Thursday from 9 to 3. Anyone want to join for some focused work?',
    'I can do Wednesday morning. Big table by the windows?',
    'Count me in for Tuesday. I am writing a grant application and need peer pressure.',
    'Is there decent Wi-Fi up there? Last time it kept dropping.',
    'It got better after they replaced the routers in the autumn. Bring a hotspot just in case.',
    'Thursday works for me. I will bring the good coffee.',
    'Shall we do 50 minutes on, 10 minutes off? It worked well last month.',
    'Yes to the 50/10 rhythm.',
    'Tuesday crew: four of us showed up. Got a whole draft done.',
    'Wednesday was great. The window table is ours now.',
    'Can we make this a weekly thing?',
    'Weekly works. I will start a new thread each Monday.'
  ]),
  (4, 'career-opportunities', 'We are hiring two apprentice electricians: ask us anything', 'c', 0, 10, 120, 5, array[
    'We have two paid apprenticeship places starting in February. No experience needed; we train you and pay for your certification classes. Ask us anything here.',
    'What is the starting hourly pay, and does it go up during the apprenticeship?',
    'It starts at the apprentice rate for our area and goes up every six months as you pass each stage. The exact numbers are on the job listing.',
    'Do you need a driving licence? I do not have one yet.',
    'A licence helps because we travel to sites, but you can start without one if you are working towards it.',
    'Is this a good path for someone switching careers at 35?',
    'Absolutely. Our last two apprentices were 31 and 42.',
    'How long until you are fully qualified?',
    'Usually four years of classes and site hours, depending on the state.',
    'Applied this morning. Thanks for answering questions in public, it helps.'
  ]),
  (5, 'workshops', 'Best free resources for learning SQL?', 'p', 0, 9, 160, 8, array[
    'I want to move from spreadsheets to SQL this winter. What free courses or practice sites actually helped you?',
    'Start with your local library: many give free access to online course platforms with a library card.',
    'The practice sites with small puzzles every day worked better for me than long video courses.',
    'Download a free database and load a spreadsheet you already know. Asking questions of your own data sticks.',
    'Joins were the hard part for me. Draw the tables on paper first.',
    'There was a "SQL for Analysts" session on the community calendar last month. Maybe they will run it again.',
    'Do not skip GROUP BY. Most real reports are GROUP BY with a few joins.',
    'Thanks everyone. I loaded my budget spreadsheet into a database tonight and wrote my first query.',
    'That is the best way to start. Welcome to SQL.'
  ]),
  (6, 'barter-swap', 'Trade: logo design for a month of Spanish lessons', 'p', 0, 8, 90, 2, array[
    'I am a graphic designer and I would love to learn conversational Spanish. I can design a logo and simple brand colours in exchange for four one-hour lessons.',
    'I teach Spanish and I need a logo for my tutoring business. This sounds perfect.',
    'Would you do it over video? I am not in the same city.',
    'Video is fine for both. Shall we agree the details here so it is all written down?',
    'Yes: four lessons, one a week, and a logo with two rounds of changes.',
    'Deal. I will message you a time for the first lesson.',
    'Lovely to see a swap like this work out.',
    'First lesson done. Mi español es terrible, pero mejor que ayer.'
  ]),
  (7, 'volunteering', 'Winter coat drive needs drivers this Saturday', 'p', 0, 7, 70, 4, array[
    'The winter coat drive collected more than we expected and we need four drivers with cars on Saturday morning to take boxes to two shelters.',
    'I have a hatchback and I am free from 9 to noon.',
    'Count me in. I can take two trips.',
    'Do you need people to help sort before the drive?',
    'Yes please, sorting starts at 8 at the community center.',
    'I will be there at 8 for sorting.',
    'All four drivers found. Thank you all!'
  ]),
  (8, 'current-events', 'AI screening tools in hiring: has anyone been rejected by a bot?', 'p', 2, 6, 130, 10, array[
    'I applied to thirty jobs last month and got automatic rejections within minutes for most of them. Is anyone else seeing this?',
    'Yes. One rejection arrived at 3 in the morning, four minutes after I applied.',
    'Some states now require employers to say when an automated tool is used. Worth checking your state.',
    'Matching the wording of the job description helped me get past the first filter.',
    'It is frustrating that skills matter less than keywords.',
    'That is exactly why skill-based matching appeals to me.'
  ]),
  (9, 'office-hours', 'Freelancers: how do you set your first rate?', 'p', 0, 5, 60, 6, array[
    'I am starting out as a freelance copywriter. How did you pick your first hourly or project rate?',
    'Work out what you need per month, add a third for taxes and quiet months, and divide by realistic billable hours.',
    'Quote per project, not per hour, as soon as you can. You get rewarded for getting faster.',
    'Whatever you pick, raise it for every new client until someone says no.',
    'This is really helpful. I had been about to charge half of what I need.'
  ]),
  (10, 'venting', 'Recruiter went silent after my fourth interview', 'p', 2, 4, 50, 12, array[
    'Four rounds, a take-home task, and now nothing for three weeks. Not even a no.',
    'This happened to me too. A one-line rejection would be so much kinder.',
    'Send one polite follow-up, then put your energy somewhere that values it.',
    'Sent the follow-up. Moving on either way.'
  ]),
  (11, 'coworking', 'Quiet cafés with good Wi-Fi on the east side?', 'p', 0, 3, 40, 20, array[
    'Looking for a café on the east side where nobody minds a laptop for a few hours. Suggestions?',
    'The bakery on Elm Street has a back room that is always quiet after 10.',
    'Second the bakery. Buy a second coffee around noon and they love you.'
  ]),
  (12, 'workshops', 'Anyone running a resume workshop in January?', 'p', 0, 2, 30, 25, array[
    'New year, new job search. Is anyone planning a resume workshop in January? I would gladly attend or help organize.',
    'I could host one online if a few people are interested. I will put it on the community calendar.'
  ]),
  (13, 'career-opportunities', 'Share your salary negotiation wins', 'p', 0, 3, 72, 9, array[
    'Let us collect stories of negotiating pay. What did you ask for, and what happened?',
    'I asked for ten percent more than the offer and got seven. I would never have asked before.',
    'Negotiated an extra week of holiday instead of salary. Worth it.',
    'I said "is there flexibility on the base?" and they added a signing bonus.',
    'Having another offer in hand made all the difference for me.',
    'Remember to negotiate the start date too if you need a break between jobs.',
    'I asked for remote Fridays instead of more money. They agreed straight away.',
    'Got the job title changed to senior, which mattered more for my next move.',
    'Practising with a friend first helped me not to cave at the first "no".',
    'Just got a raise after showing my manager what similar roles pay. Bring numbers.',
    'Congratulations! Numbers really do help.',
    'Adding mine: asked for a training budget and got it, first time I ever asked for anything.',
    'This thread is the best thing on the board.'
  ]),
  (14, 'venting', 'Holiday party stories from this year', 'p', 2, 0, 0, 0, array[
    'Our holiday party was a pizza lunch in the break room at our desks. Please share yours, I need to feel less alone.',
    'Ours was "optional" on a Saturday, two hours away.',
    'We got a gift card for the company cafeteria.',
    'Secret gift exchange where the limit was ten dollars and the CEO gave a book he wrote.',
    'Honestly a pizza lunch during work hours sounds nice to me.',
    'Our team did a potluck and it was genuinely lovely.',
    'Same, the small team events are always better than the big parties.',
    'We had a quiz and the prize was a day off. Best party yet.',
    'That quiz idea is great, I am stealing it for next year.',
    'Happy holidays everyone.',
    'Happy holidays!'
  ])
    ) as t(n, slug, title, opener, anon_every, recent, from_h, to_h, posts)
  loop
    -- The language screen, on the title first and then on every post.
    if screen_text(r.title) is not null then
      raise exception 'seed-board.sql: the language screen blocked the title of thread %', r.n;
    end if;

    v_thread := ('5eed0000-0000-4000-e000-' || lpad(r.n::text, 12, '0'))::uuid;
    -- The times are fixed just below, once the posts are in.
    insert into board_threads (id, category_id, title)
    select v_thread, c.id, r.title from board_categories c where c.slug = r.slug
    on conflict (id) do update set title = excluded.title, category_id = excluded.category_id;

    v_total := array_length(r.posts, 1);
    v_old := v_total - r.recent; -- posts 1..v_old are the older ones
    for k in 1..v_total loop
      if screen_text(r.posts[k]) is not null then
        raise exception 'seed-board.sql: the language screen blocked post % of thread %', k, r.n;
      end if;

      -- Who writes it: the opener is the thread's chosen kind; replies are people, picked by a fixed
      -- formula so a re-run picks the same person and posts don't all come from one account.
      if k = 1 and r.opener = 'c' then
        v_author := v_companies[1 + (r.n % array_length(v_companies, 1))];
        v_anon := false;
      else
        v_author := v_people[1 + ((r.n * 17 + k * 7) % array_length(v_people, 1))];
        v_anon := r.anon_every > 0 and k % r.anon_every = 1;
      end if;

      -- When: older posts are spread from 30 to 10 days ago, this week's from `from_h` to `to_h` hours ago.
      if k <= v_old then
        v_at := now() - interval '30 days' + interval '20 days' * (k - 1) / greatest(v_old - 1, 1);
      else
        v_at := now() - interval '1 hour' * r.from_h
                + interval '1 hour' * (r.from_h - r.to_h) * (k - v_old - 1) / greatest(r.recent - 1, 1);
      end if;

      -- The alias is generated by the database, like a real anonymous post (one per person per thread).
      v_alias := case when v_anon then get_or_create_board_alias(v_thread, v_author) end;
      insert into board_posts (id, thread_id, author_id, is_anonymous, alias, body, is_opening, created_at)
      values (('5eed0000-0000-4000-e100-' || lpad((r.n * 100 + k)::text, 12, '0'))::uuid,
              v_thread, v_author, v_anon, v_alias, r.posts[k], k = 1, v_at)
      on conflict (id) do update set body = excluded.body, created_at = excluded.created_at;
    end loop;

    -- The thread's own times follow its posts: created with the opening post, last active at the newest
    -- post (a real reply added to a seeded thread is newer, and is kept).
    update board_threads t set
      created_at = (select p.created_at from board_posts p where p.thread_id = t.id and p.is_opening),
      last_post_at = (select max(p.created_at) from board_posts p where p.thread_id = t.id)
    where t.id = v_thread;
  end loop;
end
$$;
