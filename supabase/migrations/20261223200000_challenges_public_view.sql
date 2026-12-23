-- Challenges are visible to anyone who can see the player.
--
-- Until now a challenge could only be read by people in it, invited to it,
-- or following one of its players, so a visitor who followed nobody saw an
-- empty Challenges row on a profile. This adds a wider "may read" rule and
-- uses it for the two reads a profile makes:
--   challenges_year  (the profile row and the Challenges page)
--   challenge_item   (opening one challenge)
--
-- Unchanged on purpose:
--   * who may JOIN: still only someone invited, or following a player
--     (challenge_can_see). can_join now says so, so a visitor outside the
--     circle sees the challenge without a Join button that would fail.
--   * the Pulse: still only your circle's challenges (challenges_pulse).
--   * every moderation rule: removed challenges, challenges with 3 pending
--     reports, and anything involving a blocked account stay hidden.
--   * RLS policies and tables. This only adds one function and edits two.
--
-- MANUAL RUN in the Supabase SQL Editor. One transaction, safe to run twice.

begin;

do $pre$
begin
  if to_regprocedure('private.challenge_can_see(uuid,uuid)') is null
     or to_regprocedure('private.challenge_item(uuid,boolean)') is null
     or to_regprocedure('public.challenges_year(uuid,integer)') is null then
    raise exception 'challenges_public_view: run the earlier challenge migrations first';
  end if;
end
$pre$;

-- May p_uid read this challenge? Everyone in the circle, as before, plus any
-- signed-in player, as long as the challenge is in good standing and has at
-- least one player who has not blocked (or been blocked by) the reader.
create or replace function private.challenge_can_view(p_id uuid, p_uid uuid)
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select p_uid is not null and (
    private.challenge_can_see(p_id, p_uid)
    or exists (
      select 1 from public.challenges c
       where c.id = p_id
         and c.removed_at is null
         and (c.creator_id is null or not private.is_blocked_between(p_uid, c.creator_id))
         and (select count(distinct r.reporter_id) from public.reports r
               where r.content_type = 'challenge' and r.content_id = c.id
                 and r.status = 'pending') < 3
         and exists (select 1 from public.challenge_members m
                      where m.challenge_id = c.id and m.state = 'joined'
                        and not private.is_blocked_between(p_uid, m.user_id))
    )
  )
$$;

revoke all on function private.challenge_can_view(uuid, uuid) from public, anon;
grant execute on function private.challenge_can_view(uuid, uuid) to authenticated;

-- challenge_item: read with the wider rule; Join only for the circle.
do $item$
declare
  v_src  text := pg_get_functiondef('private.challenge_item(uuid,boolean)'::regprocedure);
  v_gate text := 'if not private.challenge_can_see(p_id, v_uid) then';
  v_join text := '''can_join'', not v_over and not v_member and v_n < 20,';
begin
  if position('challenge_can_view' in v_src) > 0 then
    raise notice 'challenge_item: already applied';
  elsif (length(v_src) - length(replace(v_src, v_gate, ''))) / length(v_gate) <> 1
     or (length(v_src) - length(replace(v_src, v_join, ''))) / length(v_join) <> 1 then
    raise exception 'challenge_item has an unexpected shape; nothing changed';
  else
    v_src := replace(v_src, v_gate, 'if not private.challenge_can_view(p_id, v_uid) then');
    v_src := replace(v_src, v_join,
      '''can_join'', not v_over and not v_member and v_n < 20'
      || ' and private.challenge_can_see(p_id, v_uid),');
    execute v_src;
  end if;
end
$item$;

-- challenges_year: all four reads use the wider rule.
do $year$
declare
  v_src text := pg_get_functiondef('public.challenges_year(uuid,integer)'::regprocedure);
  v_old text := 'private.challenge_can_see(c.id, v_uid)';
  v_n   int;
begin
  v_n := (length(v_src) - length(replace(v_src, v_old, ''))) / length(v_old);
  if v_n = 0 and position('private.challenge_can_view(c.id, v_uid)' in v_src) > 0 then
    raise notice 'challenges_year: already applied';
  elsif v_n <> 4 then
    raise exception 'challenges_year has an unexpected shape (% matches); nothing changed', v_n;
  else
    execute replace(v_src, v_old, 'private.challenge_can_view(c.id, v_uid)');
  end if;
end
$year$;

notify pgrst, 'reload schema';

commit;

select 'challenges are visible on every profile' as status,
       to_regprocedure('private.challenge_can_view(uuid,uuid)') is not null as rule_added,
       position('challenge_can_view' in pg_get_functiondef('private.challenge_item(uuid,boolean)'::regprocedure)) > 0 as open_one,
       position('challenge_can_view' in pg_get_functiondef('public.challenges_year(uuid,integer)'::regprocedure)) > 0 as profile_row,
       position('challenge_can_view' in pg_get_functiondef('public.challenges_pulse(integer,timestamp with time zone)'::regprocedure)) = 0 as pulse_unchanged;
