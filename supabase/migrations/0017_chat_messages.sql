-- Site chatbot (the pirate assistant in the floating widget): stored chat messages.
--
-- THE FLOW
--   A signed-in user opens the chat bubble and talks to the assistant. Each question and each
--   answer is saved here so the conversation is still there after a page reload. There is ONE
--   rolling conversation per account (no separate "conversations" table): "Clear chat" simply
--   deletes the user's rows.
--
-- WHO MAY DO WHAT (the privacy design, same idea as migration 0016)
--   - Nobody can INSERT or UPDATE messages through the public API. Our server writes them with
--     the service-role key AFTER checking who the caller is. Otherwise a user could plant fake
--     "assistant" messages in their own history, and those would be fed back to the AI as if it
--     had said them (a known way to talk an AI out of its rules).
--   - A user can READ and DELETE only their OWN messages (row level security). Nobody else, not
--     even a company or another person, can ever read someone's chat.
--   - Only the final text of each turn is stored. The look-ups the assistant did on the way
--     (companies, job listings) are NOT stored.
--   - The assistant is never given this table's rows of OTHER users: the server reads the
--     history for the signed-in user only.
--
-- The app keeps only the newest 200 messages per user (it deletes older ones after each reply),
-- so the table cannot grow without bound for one account.

create table chat_messages (
  id bigint generated always as identity primary key,
  -- Whose conversation this is. If the account is deleted, the chat goes with it.
  account_id uuid not null references accounts (id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  -- A length limit in the database too, so a bug in the app can't store megabytes.
  -- 4000 is the same number as `MAX_STORED_MESSAGE_LENGTH` in src/lib/chatbot.ts
  -- (a test reads this file to check that the two agree).
  content text not null check (char_length(content) between 1 and 4000),
  created_at timestamptz not null default now()
);
-- "Give me this user's messages in order" is the only query we run.
create index chat_messages_account on chat_messages (account_id, id);

-- ---------- Privileges ----------
-- Supabase gives new tables broad default privileges; start from NOTHING and add only what is
-- needed. (Row Level Security below then narrows each privilege to the right rows.)
revoke all on chat_messages from anon, authenticated;
-- Read your own history, and delete it ("Clear chat"). No insert, no update: see above.
grant select, delete on chat_messages to authenticated;

alter table chat_messages enable row level security;

-- ---------- Row Level Security ----------
create policy "read own chat messages" on chat_messages for select to authenticated
  using (account_id = auth.uid());
create policy "delete own chat messages" on chat_messages for delete to authenticated
  using (account_id = auth.uid());
