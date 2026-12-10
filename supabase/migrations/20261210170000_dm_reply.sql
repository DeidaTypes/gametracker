-- Checkpoint: reply to one message in a conversation.
-- Run once in the Supabase SQL Editor. Safe to run again.
begin;

alter table public.direct_messages
  add column if not exists reply_to_id uuid
  references public.direct_messages(id) on delete set null;

create index if not exists dm_reply_to_idx
  on public.direct_messages (reply_to_id)
  where reply_to_id is not null;

-- A reply may only point at a message from the same conversation that has not
-- been removed. People cannot change reply_to_id later: authenticated may only
-- update read_at on this table.
create or replace function private.dm_reply_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  target record;
begin
  if new.reply_to_id is null then
    return new;
  end if;

  select dm.sender_id, dm.recipient_id, dm.removed_at
    into target
    from direct_messages dm
   where dm.id = new.reply_to_id;

  if not found or target.removed_at is not null then
    raise exception 'That message is no longer available' using errcode = '23514';
  end if;

  if not (
    (target.sender_id = new.sender_id and target.recipient_id = new.recipient_id)
    or (target.sender_id = new.recipient_id and target.recipient_id = new.sender_id)
  ) then
    raise exception 'A reply must be in the same conversation' using errcode = '23514';
  end if;

  return new;
end;
$$;

drop trigger if exists dm_reply_guard on public.direct_messages;
create trigger dm_reply_guard
  before insert on public.direct_messages
  for each row execute function private.dm_reply_guard();

notify pgrst, 'reload schema';

commit;

-- Check: expect  t | t | f
select
  exists (select 1 from information_schema.columns
           where table_schema = 'public' and table_name = 'direct_messages'
             and column_name = 'reply_to_id') as reply_column,
  exists (select 1 from pg_trigger
           where tgname = 'dm_reply_guard' and not tgisinternal) as reply_guard,
  has_column_privilege('authenticated', 'public.direct_messages', 'reply_to_id', 'UPDATE')
    as people_can_change_it;
