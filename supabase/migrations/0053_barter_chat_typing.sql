-- Barter / Trade match chat: a "typing" indicator (the little pirate ship in the chat drawer).
--
-- HOW IT WORKS (and why it is built this way)
--   * The chat of migration 0052 is a PRIVATE Realtime channel that browsers may only LISTEN to: there is
--     no insert policy, so a browser cannot broadcast. Every message goes through `send_barter_message`
--     (match check, rate limit, ban check, language screen). That promise is kept: nothing here lets a
--     browser broadcast.
--   * "Is the other person typing?" has to come from the other person's browser, so it travels as
--     Realtime PRESENCE, not as a broadcast. Realtime checks presence separately from broadcast, through
--     rows of `realtime.messages` whose `extension` is 'presence'. The two policies below let the two
--     people of a match (and nobody else) SHARE presence on their channel (insert) and SEE it (select).
--   * What a browser shares: the drawer calls `track({ typing: true })` while its person is typing and
--     `untrack()` once they stop, send, or close the drawer. So presence on this channel means "typing
--     right now", not "online". Its presence key is a random id made fresh each time the drawer opens
--     (never an account id or handle).
--   * Presence carries a small JSON object that Postgres never sees, so a member COULD put text in it.
--     That is why the drawer reads exactly one thing from it: `typing === true`
--     (`isOtherTyping` in src/lib/barter-chat.ts). It never prints anything from presence, so no
--     member-visible text bypasses the language screen.
--   * Both policies reuse `barter_may_listen` (0052): a yes/no "is the caller one of the two people of
--     the match whose channel this is?", computed inside Postgres as the caller.
--
-- Skipped when the `realtime` schema is not there yet (the same guard as 0052).
do $$
begin
  if to_regclass('realtime.messages') is not null then
    -- SEE the other person's presence (that is, whether they are typing).
    execute $p$
      create policy "matches see typing in their barter chat" on realtime.messages
        for select to authenticated
        using (
          realtime.messages.extension = 'presence'
          and public.barter_may_listen((select realtime.topic()))
        )
    $p$;
    -- SHARE your own presence. Limited to 'presence': broadcast stays closed, so a browser still cannot
    -- send (or forge) a chat message.
    execute $p$
      create policy "matches share typing in their barter chat" on realtime.messages
        for insert to authenticated
        with check (
          realtime.messages.extension = 'presence'
          and public.barter_may_listen((select realtime.topic()))
        )
    $p$;
  end if;
end
$$;
