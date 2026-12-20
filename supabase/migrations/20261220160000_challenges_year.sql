-- The Challenges page and Wrapped: one read-only function that returns a
-- player's year of challenges (record, every finished one, running ones,
-- per-kind totals, and the Wrapped numbers for your own page).
--
-- MANUAL RUN in the Supabase SQL Editor. One transaction, safe to run twice.
-- Adds one function. Changes no table and no existing function.

begin;

do $pre$
begin
  if to_regprocedure('private.challenge_can_see(uuid,uuid)') is null
     or to_regprocedure('private.challenge_item(uuid,boolean)') is null
     or to_regprocedure('private.challenge_counted(uuid)') is null
     or to_regprocedure('private.challenge_settle_due()') is null then
    raise exception 'challenges_year: run 20261217120000_challenges.sql first';
  end if;
end
$pre$;

create or replace function public.challenges_year(p_user_id uuid, p_year int default null)
returns jsonb
language plpgsql volatile security definer
set search_path = public, pg_temp
as $$
declare
  v_uid   uuid := auth.uid();
  v_now   int  := extract(year from now())::int;
  v_year  int  := coalesce(p_year, extract(year from now())::int);
  v_from  timestamptz;
  v_to    timestamptz;
  v_self  boolean;
  v_rows  jsonb;
  v_out   jsonb;
  v_rival jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if v_year < 2000 or v_year > 2200 then
    v_year := v_now;
  end if;
  v_from := make_timestamptz(v_year, 1, 1, 0, 0, 0, 'UTC');
  v_to   := make_timestamptz(v_year + 1, 1, 1, 0, 0, 0, 'UTC');
  v_self := v_uid = p_user_id;

  if p_user_id is null
     or not public.flag_enabled('challenges')
     or private.challenge_user(p_user_id) is null
     or private.is_blocked_between(v_uid, p_user_id) then
    return jsonb_build_object(
      'year', v_year, 'years', jsonb_build_array(v_now), 'is_self', false,
      'record', jsonb_build_object('wins', 0, 'top3', 0, 'played', 0),
      'kinds', '{}'::jsonb, 'running', '[]'::jsonb, 'finished', '[]'::jsonb, 'covers', '[]'::jsonb);
  end if;

  perform private.challenge_settle_due();

  -- Every finished challenge this player was in that year, as the caller may see it.
  select coalesce(jsonb_agg(x.j order by x.finished_at desc), '[]'::jsonb) into v_rows
    from (
      select c.finished_at, jsonb_strip_nulls(jsonb_build_object(
               'id', c.id, 'kind', c.kind, 'rule', c.rule, 'target', c.target,
               'game', case when c.igdb_game_id is not null then jsonb_build_object(
                         'igdb_game_id', c.igdb_game_id, 'title', c.game_title,
                         'cover_image_id', c.game_cover_image_id) end,
               'starts_at', c.starts_at, 'finished_at', c.finished_at,
               'players', r.players,
               'place', case when c.kind <> 'game_club' then r.my_rank end,
               'score', coalesce(r.my_score, 0),
               'won', coalesce(c.winner_id = p_user_id and r.players > 1, false),
               'winner', private.challenge_user(c.winner_id),
               'top_score', r.top_score,
               'second_score', r.second_score,
               'versus', private.challenge_user(r.versus_id),
               'versus_score', r.versus_score,
               'others', (
                 select coalesce(jsonb_agg(private.challenge_user(o.user_id) order by o.rank), '[]'::jsonb)
                   from (select s.user_id, s.rank
                           from jsonb_to_recordset(coalesce(c.result, '[]'::jsonb))
                                as s(user_id uuid, score int, rank int)
                          where s.user_id <> p_user_id
                            and private.challenge_user(s.user_id) is not null
                            and not private.is_blocked_between(v_uid, s.user_id)
                          order by s.rank limit 3) o),
               'my_rating', case when c.kind = 'game_club' then (
                 select t.rating from public.game_trackers t
                  where t.user_id = p_user_id and t.igdb_game_id = c.igdb_game_id) end,
               'club_avg', case when c.kind = 'game_club' then (
                 select round(avg(t.rating)::numeric, 1)
                   from public.challenge_members m
                   join public.game_trackers t
                     on t.user_id = m.user_id and t.igdb_game_id = c.igdb_game_id
                  where m.challenge_id = c.id and m.state = 'joined' and t.rating is not null) end
             )) as j
        from public.challenge_members me
        join public.challenges c on c.id = me.challenge_id
        cross join lateral (
          select count(*)::int as players,
                 max(s.rank)  filter (where s.user_id = p_user_id) as my_rank,
                 max(s.score) filter (where s.user_id = p_user_id) as my_score,
                 max(s.score) as top_score,
                 max(s.score) filter (where s.rank = 2) as second_score,
                 (array_agg(s.user_id order by s.rank) filter (where s.user_id <> p_user_id))[1] as versus_id,
                 (array_agg(s.score   order by s.rank) filter (where s.user_id <> p_user_id))[1] as versus_score
            from jsonb_to_recordset(coalesce(c.result, '[]'::jsonb))
                 as s(user_id uuid, score int, rank int)
        ) r
       where me.user_id = p_user_id and me.state = 'joined'
         and c.finished_at >= v_from and c.finished_at < v_to
         and private.challenge_can_see(c.id, v_uid)
    ) x;

  v_out := jsonb_build_object(
    'year', v_year,
    'is_self', v_self,
    'user', private.challenge_user(p_user_id),
    'years', (
      select coalesce(jsonb_agg(y order by y desc), '[]'::jsonb) from (
        select distinct extract(year from c.finished_at)::int as y
          from public.challenge_members me join public.challenges c on c.id = me.challenge_id
         where me.user_id = p_user_id and me.state = 'joined' and c.finished_at is not null
           and private.challenge_can_see(c.id, v_uid)
        union select v_now) q),
    'record', (
      select jsonb_build_object(
               'played', count(*),
               'wins',   count(*) filter (where (e ->> 'won')::boolean),
               'top3',   count(*) filter (where e ->> 'kind' <> 'game_club'
                                            and (e ->> 'place')::int <= 3
                                            and (e ->> 'players')::int > 1
                                            and (e ->> 'score')::int > 0))
        from jsonb_array_elements(v_rows) e),
    'kinds', (
      select coalesce(jsonb_object_agg(k.kind, k.j), '{}'::jsonb) from (
        select e ->> 'kind' as kind, jsonb_strip_nulls(jsonb_build_object(
                 'count', count(*),
                 'wins',  count(*) filter (where (e ->> 'won')::boolean),
                 'total', sum((e ->> 'score')::int),
                 'best',  max((e ->> 'score')::int),
                 'my_avg',   round(avg((e ->> 'my_rating')::numeric), 1),
                 'club_avg', round(avg((e ->> 'club_avg')::numeric), 1))) as j
          from jsonb_array_elements(v_rows) e
         group by e ->> 'kind') k),
    'running', case when v_year = v_now then (
      select coalesce(jsonb_agg(x.j order by x.ends_at), '[]'::jsonb) from (
        select c.ends_at, private.challenge_item(c.id, false) as j
          from public.challenge_members me join public.challenges c on c.id = me.challenge_id
         where me.user_id = p_user_id and me.state = 'joined' and c.finished_at is null
           and private.challenge_can_see(c.id, v_uid)
      ) x where x.j is not null) else '[]'::jsonb end,
    'finished', v_rows,
    -- Backlog games this player cleared inside Clear-Outs that year, newest first.
    'covers', (
      select coalesce(jsonb_agg(x.j order by x.at desc), '[]'::jsonb) from (
        select k.at, jsonb_strip_nulls(jsonb_build_object(
                 'igdb_game_id', k.igdb_game_id, 'title', t.game_title, 'image', t.game_image)) as j
          from public.challenge_members me
          join public.challenges c on c.id = me.challenge_id
          cross join lateral private.challenge_counted(c.id) k
          left join public.game_trackers t
            on t.user_id = k.user_id and t.igdb_game_id = k.igdb_game_id
         where me.user_id = p_user_id and me.state = 'joined' and c.kind = 'clear_out'
           and c.finished_at >= v_from and c.finished_at < v_to
           and k.user_id = p_user_id
           and private.challenge_can_see(c.id, v_uid)
         order by k.at desc limit 12
      ) x)
  );

  -- Wrapped: only on your own page.
  if v_self then
    select jsonb_build_object('user', private.challenge_user(q.user_id),
                              'met', q.met, 'ahead', q.ahead, 'behind', q.behind)
      into v_rival
      from (
        select s.user_id, count(*) as met,
               count(*) filter (where mine.rank < s.rank) as ahead,
               count(*) filter (where mine.rank > s.rank) as behind
          from public.challenge_members me
          join public.challenges c on c.id = me.challenge_id
          cross join lateral jsonb_to_recordset(coalesce(c.result, '[]'::jsonb))
                             as s(user_id uuid, score int, rank int)
          join lateral (select m.rank from jsonb_to_recordset(coalesce(c.result, '[]'::jsonb))
                                           as m(user_id uuid, score int, rank int)
                         where m.user_id = p_user_id) mine on true
         where me.user_id = p_user_id and me.state = 'joined' and c.kind <> 'game_club'
           and c.finished_at >= v_from and c.finished_at < v_to
           and s.user_id <> p_user_id
           and private.challenge_user(s.user_id) is not null
           and not private.is_blocked_between(v_uid, s.user_id)
         group by s.user_id
        having count(*) >= 2
         order by count(*) desc, count(*) filter (where mine.rank < s.rank) desc, s.user_id
         limit 1) q;

    v_out := v_out || jsonb_build_object('wrapped', jsonb_strip_nulls(jsonb_build_object(
      'rival', v_rival,
      'best_month', (
        select q.m from (
          select extract(month from (e ->> 'finished_at')::timestamptz)::int as m,
                 count(*) filter (where (e ->> 'won')::boolean) as w, count(*) as n
            from jsonb_array_elements(v_rows) e group by 1) q
         where q.n >= 2
         order by q.w desc, q.n desc, q.m desc limit 1),
      'clubs', (
        select coalesce(jsonb_agg(jsonb_build_object(
                 'title', e -> 'game' ->> 'title',
                 'my_rating', (e ->> 'my_rating')::numeric,
                 'club_avg', (e ->> 'club_avg')::numeric)), '[]'::jsonb)
          from (select e from jsonb_array_elements(v_rows) e
                 where e ->> 'kind' = 'game_club'
                   and e ->> 'my_rating' is not null and e ->> 'club_avg' is not null
                 limit 4) z)
    )));
  end if;

  return v_out;
end;
$$;

revoke all on function public.challenges_year(uuid, int) from public, anon;
grant execute on function public.challenges_year(uuid, int) to authenticated;

notify pgrst, 'reload schema';

commit;

select 'challenges_year installed' as status,
       has_function_privilege('authenticated', 'public.challenges_year(uuid,int)', 'execute') as callable;
