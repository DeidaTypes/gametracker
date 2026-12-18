-- Clear-Out: a finish counts when the game was in that player's Backlog at
-- any point during the challenge, not only on the day they joined.
--
-- Before this, the Backlog was recorded once, at join. A game added to the
-- Backlog later (for example by joining a Game Club) never counted.
--
-- MANUAL RUN in the Supabase SQL Editor. One transaction, safe to run twice.

begin;

do $pre$
begin
  if to_regclass('public.challenge_backlog') is null
     or to_regprocedure('private.challenge_settle(uuid)') is null then
    raise exception 'challenge_backlog_live: run 20261217120000_challenges.sql first';
  end if;
end
$pre$;

-- Keeps the list current: any game that enters a player's Backlog while they
-- are in a live Clear-Out is added to that Clear-Out's list. Can never fail
-- the library write that fired it.
create or replace function private.challenge_on_tracker()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if new.status = 'want_to_play' and new.user_id is not null and new.igdb_game_id is not null then
    begin
      insert into public.challenge_backlog (challenge_id, user_id, igdb_game_id)
      select m.challenge_id, m.user_id, new.igdb_game_id
        from public.challenge_members m
        join public.challenges c on c.id = m.challenge_id
       where m.user_id = new.user_id and m.state = 'joined'
         and c.kind = 'clear_out' and c.finished_at is null
      on conflict do nothing;
    exception when others then
      raise warning 'challenge_on_tracker: % (%)', sqlerrm, sqlstate;
    end;
  end if;
  return null;
end;
$$;

revoke all on function private.challenge_on_tracker() from public, anon, authenticated;

drop trigger if exists challenge_on_tracker on public.game_trackers;
create trigger challenge_on_tracker
  after insert or update of status on public.game_trackers
  for each row execute function private.challenge_on_tracker();

-- Catch up live Clear-Outs: games already finished straight out of the
-- Backlog since the player joined, and games sitting in the Backlog now.
insert into public.challenge_backlog (challenge_id, user_id, igdb_game_id)
select distinct m.challenge_id, m.user_id, a.igdb_game_id
  from public.challenge_members m
  join public.challenges c on c.id = m.challenge_id
  join public.activities a on a.user_id = m.user_id
 where m.state = 'joined' and c.kind = 'clear_out' and c.finished_at is null
   and a.activity_type = 'status_changed'
   and a.metadata ->> 'from_status' in ('want', 'want_to_play', 'want-to-play')
   and a.created_at >= m.joined_at
   and a.igdb_game_id is not null
on conflict do nothing;

insert into public.challenge_backlog (challenge_id, user_id, igdb_game_id)
select m.challenge_id, m.user_id, t.igdb_game_id
  from public.challenge_members m
  join public.challenges c on c.id = m.challenge_id
  join public.game_trackers t on t.user_id = m.user_id and t.status = 'want_to_play'
 where m.state = 'joined' and c.kind = 'clear_out' and c.finished_at is null
on conflict do nothing;

-- Re-score them now, so standings (and a target already reached) are right.
do $settle$
declare
  v_id uuid;
begin
  for v_id in select c.id from public.challenges c
               where c.kind = 'clear_out' and c.finished_at is null loop
    perform private.challenge_settle(v_id);
  end loop;
end
$settle$;

commit;

select 'clear-out backlog is live' as status,
       (select count(*) from public.challenges where kind = 'clear_out') as clear_outs,
       (select count(*) from public.challenges where kind = 'clear_out' and finished_at is not null) as finished;
