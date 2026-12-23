-- Migration 0062: a change counter on "My board", so the open page can notice edits made somewhere else
-- (an AI assistant over MCP, 0061; the site's automatic cards, 0060; another tab or device) and redraw
-- (branch: feature/workboard).
--
-- WHAT THIS ADDS
--   * `workboards.revision`: a number that goes up by one with EVERY insert, update or delete of the
--     owner's columns, cards or notes, whoever made it. The page polls it (GET /api/workboard/revision,
--     src/app/p/[handle]/useWorkboardLive.ts) and refreshes when it moved. Comparing one number is far
--     cheaper than reading the whole board every few seconds.
--   * `workboard_bump_revision()`: the AFTER ROW trigger that does the counting.
--
-- WHY A TRIGGER (and not a line in each 0059 function): rows are written by 0059's functions, 0060's
--   triggers and 0061's MCP entry point, and a trigger catches every one of them, including any added
--   later, in the same transaction. Nobody can forget to bump it.
--
-- WHO CAN DO WHAT (nothing new is visible)
--   * The owner already reads their `workboards` row (0059: "read own workboard", select grant). The
--     counter says only "something changed", never what, and only to the owner.
--   * Nobody can write it: `workboards` still has no insert, update or delete grant. Only the trigger,
--     a `security definer` function no role can call through the API, changes it.
--
-- COST: one small update of the owner's single `workboards` row per changed row. Moving a card
--   renumbers a column (a few rows), so a move bumps it a few times in one transaction; that is fine,
--   the page only asks "did it change?". The row is already locked by the board's advisory lock order
--   (0059), so this adds no new lock ordering. When an account is deleted, its board's rows go with
--   the `workboards` row and the bump simply finds no row to update.

alter table workboards add column revision bigint not null default 0;

create function workboard_bump_revision()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- `new` is null for a delete and `old` for an insert; an update keeps the same owner.
  update workboards set revision = revision + 1
   where owner_id = coalesce(new.owner_id, old.owner_id);
  return null;
end
$$;
revoke execute on function workboard_bump_revision() from public, anon, authenticated;

create trigger workboard_columns_revision after insert or update or delete on workboard_columns
  for each row execute function workboard_bump_revision();
create trigger workboard_cards_revision after insert or update or delete on workboard_cards
  for each row execute function workboard_bump_revision();
create trigger workboard_notes_revision after insert or update or delete on workboard_notes
  for each row execute function workboard_bump_revision();
