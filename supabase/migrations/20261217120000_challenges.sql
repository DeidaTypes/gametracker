-- ============================================================
-- Challenges with your circle  (Checkpoint)
-- ============================================================
-- MANUAL RUN, in the Supabase SQL Editor, AFTER the three-line file
-- 20261217115900_challenge_notification_types.sql (enum values cannot be
-- added and used in one transaction).
--
-- One transaction. Any error rolls everything back. Safe to run twice.
--
-- Kinds
--   clear_out         first to finish N games from your own Backlog
--   game_club         everyone plays one game; ratings sealed until the end
--   achievement_hunt  most achievements unlocked (any game, or one game)
--   house_rules       your own rule; players tap +1; first to N
--
-- What it adds
--   challenges, challenge_members, challenge_backlog (Backlog snapshot at
--   join), challenge_marks (+1 taps), challenge_events (started / lead /
--   finished, for Pulse)
--
-- Rules
--   * Signed-in users only. Every write goes through the RPCs below.
--   * Seen by: invited and joined players, and anyone who follows a joined
--     player. Never across a block (both directions).
--   * Blocked or deleted people are skipped on invite, silently.
--   * Every invite must be accepted. Up to 20 players.
--   * Progress is counted from data the app already stores:
--       finishes     activities (status_changed -> played), same as the yearly goal
--       achievements platform_unlocks.unlocked_at
--   * A challenge ends at its end date, or as soon as someone reaches the
--     target (clear_out, house_rules). The final standings are frozen then.
--   * Limits: 5 new challenges per rolling 24h, 10 active at once.
--   * Rule text passes the blocklist; suspended accounts cannot create.
--   * Kill switch: app_flags 'challenges'.
--   * The triggers on activities / platform_unlocks can never block a write:
--     any error inside them is downgraded to a warning.

begin;

do $pre$
begin
  if to_regprocedure('private.is_blocked_between(uuid,uuid)') is null
     or to_regprocedure('private.is_suspended(uuid)') is null
     or to_regprocedure('private.ugc_text_guard()') is null
     or to_regprocedure('public.flag_enabled(text)') is null
     or to_regprocedure('private.admin_report_target(text,uuid)') is null
     or to_regprocedure('private.admin_remove_content(text,uuid)') is null
     or to_regclass('public.reports') is null
     or to_regclass('public.notifications') is null
     or to_regclass('public.activities') is null
     or to_regclass('public.game_trackers') is null
     or to_regclass('public.follows') is null
     or to_regclass('public.platform_unlocks') is null
     or to_regclass('public.platform_titles') is null
     or to_regclass('public.platform_accounts') is null then
    raise exception 'challenges: a required object is missing';
  end if;
  if not exists (select 1 from pg_enum e join pg_type t on t.oid = e.enumtypid
                  where t.typname = 'notification_type' and e.enumlabel = 'challenge_finished') then
    raise exception 'challenges: run 20261217115900_challenge_notification_types.sql first';
  end if;
end
$pre$;

insert into public.app_flags (key, enabled) values ('challenges', true)
on conflict (key) do nothing;


-- ============================================================
-- 1. Tables
-- ============================================================

create table if not exists public.challenges (
  id                  uuid primary key default gen_random_uuid(),
  creator_id          uuid,
  kind                text not null
                        constraint challenges_kind_check
                        check (kind in ('clear_out', 'game_club', 'achievement_hunt', 'house_rules')),
  rule                text
                        constraint challenges_rule_check check (char_length(rule) between 3 and 80),
  target              integer
                        constraint challenges_target_check check (target between 1 and 999),
  igdb_game_id        bigint
                        constraint challenges_igdb_game_id_check check (igdb_game_id > 0),
  game_title          text
                        constraint challenges_game_title_check check (char_length(game_title) between 1 and 200),
  game_cover_image_id text
                        constraint challenges_game_cover_check check (char_length(game_cover_image_id) <= 100),
  starts_at           timestamptz not null default now(),
  ends_at             timestamptz not null,
  finished_at         timestamptz,
  winner_id           uuid,
  leader_id           uuid,
  result              jsonb,
  removed_at          timestamptz,
  removed_reason      text,
  created_at          timestamptz not null default now(),
  constraint challenges_creator_id_fkey
    foreign key (creator_id) references public.users (id) on delete set null,
  constraint challenges_winner_id_fkey
    foreign key (winner_id) references public.users (id) on delete set null,
  constraint challenges_leader_id_fkey
    foreign key (leader_id) references public.users (id) on delete set null,
  constraint challenges_window_check
    check (ends_at > starts_at and ends_at <= starts_at + interval '367 days'),
  constraint challenges_game_pair_check
    check ((igdb_game_id is null) = (game_title is null)),
  constraint challenges_cover_needs_game_check
    check (igdb_game_id is not null or game_cover_image_id is null),
  constraint challenges_shape_check check (
    case kind
      when 'clear_out'        then target is not null and igdb_game_id is null and rule is null
      when 'game_club'        then target is null and igdb_game_id is not null and rule is null
      when 'achievement_hunt' then target is null and rule is null
      when 'house_rules'      then target is not null and rule is not null
    end
  )
);

create table if not exists public.challenge_members (
  challenge_id uuid not null,
  user_id      uuid not null,
  state        text not null
                 constraint challenge_members_state_check
                 check (state in ('invited', 'joined', 'declined', 'left')),
  invited_by   uuid,
  created_at   timestamptz not null default now(),
  joined_at    timestamptz,
  primary key (challenge_id, user_id),
  constraint challenge_members_challenge_id_fkey
    foreign key (challenge_id) references public.challenges (id) on delete cascade,
  constraint challenge_members_user_id_fkey
    foreign key (user_id) references public.users (id) on delete cascade,
  constraint challenge_members_invited_by_fkey
    foreign key (invited_by) references public.users (id) on delete set null,
  constraint challenge_members_joined_check
    check (state <> 'joined' or joined_at is not null)
);

create table if not exists public.challenge_backlog (
  challenge_id uuid not null,
  user_id      uuid not null,
  igdb_game_id bigint not null,
  primary key (challenge_id, user_id, igdb_game_id),
  constraint challenge_backlog_member_fkey
    foreign key (challenge_id, user_id)
    references public.challenge_members (challenge_id, user_id) on delete cascade
);

create table if not exists public.challenge_marks (
  id           uuid primary key default gen_random_uuid(),
  challenge_id uuid not null,
  user_id      uuid not null,
  created_at   timestamptz not null default now(),
  constraint challenge_marks_member_fkey
    foreign key (challenge_id, user_id)
    references public.challenge_members (challenge_id, user_id) on delete cascade
);

create table if not exists public.challenge_events (
  id           uuid primary key default gen_random_uuid(),
  challenge_id uuid not null,
  type         text not null
                 constraint challenge_events_type_check check (type in ('started', 'lead', 'finished')),
  user_id      uuid,
  created_at   timestamptz not null default now(),
  constraint challenge_events_challenge_id_fkey
    foreign key (challenge_id) references public.challenges (id) on delete cascade,
  constraint challenge_events_user_id_fkey
    foreign key (user_id) references public.users (id) on delete set null
);

create index if not exists challenges_due_idx
  on public.challenges (ends_at) where finished_at is null;
create index if not exists challenge_members_user_idx
  on public.challenge_members (user_id, state);
create index if not exists challenge_marks_member_idx
  on public.challenge_marks (challenge_id, user_id, created_at);
create index if not exists challenge_events_created_idx
  on public.challenge_events (created_at desc);
create index if not exists challenge_events_challenge_idx
  on public.challenge_events (challenge_id, created_at desc);


-- ============================================================
-- 2. Privileges  (read through RLS, write only through the RPCs)
-- ============================================================

revoke all on public.challenges, public.challenge_members, public.challenge_backlog,
              public.challenge_marks, public.challenge_events
  from anon, authenticated;

grant select on public.challenges, public.challenge_members,
                public.challenge_marks, public.challenge_events to authenticated;

alter table public.challenges        enable row level security;
alter table public.challenge_members enable row level security;
alter table public.challenge_backlog enable row level security;
alter table public.challenge_marks   enable row level security;
alter table public.challenge_events  enable row level security;


-- ============================================================
-- 3. Private helpers
-- ============================================================

create or replace function private.challenge_user(p_user_id uuid)
returns jsonb
language sql stable security definer
set search_path = public, pg_temp
as $$
  select case when u.id is null or u.deleted_at is not null then null
              else jsonb_build_object('id', u.id, 'username', u.username,
                                      'display_name', u.display_name,
                                      'avatar_url', u.avatar_url, 'level', u.level) end
    from (select p_user_id as id) x
    left join public.users u on u.id = x.id
$$;

-- Can p_uid see this challenge?
create or replace function private.challenge_can_see(p_id uuid, p_uid uuid)
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select p_uid is not null and exists (
    select 1 from public.challenges c
     where c.id = p_id
       and (
         c.creator_id = p_uid
         or (
           c.removed_at is null
           and (c.creator_id is null or not private.is_blocked_between(p_uid, c.creator_id))
           and (select count(distinct r.reporter_id) from public.reports r
                 where r.content_type = 'challenge' and r.content_id = c.id
                   and r.status = 'pending') < 3
           and (
             exists (select 1 from public.challenge_members m
                      where m.challenge_id = c.id and m.user_id = p_uid
                        and m.state in ('invited', 'joined'))
             or exists (select 1 from public.challenge_members m
                          join public.follows f on f.followee_id = m.user_id
                         where m.challenge_id = c.id and m.state = 'joined'
                           and f.follower_id = p_uid
                           and not private.is_blocked_between(p_uid, m.user_id))
           )
         )
       )
  )
$$;

-- Every thing that counts, one row each. Scores are a count of these rows.
create or replace function private.challenge_counted(p_id uuid)
returns table (user_id uuid, ref text, igdb_game_id bigint, at timestamptz)
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  c     public.challenges%rowtype;
  v_end timestamptz;
begin
  select * into c from public.challenges where id = p_id;
  if not found then
    return;
  end if;
  v_end := coalesce(c.finished_at, c.ends_at);

  if c.kind = 'clear_out' then
    return query
      select a.user_id, a.igdb_game_id::text, a.igdb_game_id, min(a.created_at)
        from public.challenge_members m
        join public.challenge_backlog b
          on b.challenge_id = m.challenge_id and b.user_id = m.user_id
        join public.activities a
          on a.user_id = m.user_id and a.igdb_game_id = b.igdb_game_id
       where m.challenge_id = p_id and m.state = 'joined'
         and a.activity_type = 'status_changed'
         and a.metadata ->> 'to_status' = 'played'
         and a.created_at >= m.joined_at and a.created_at <= v_end
       group by a.user_id, a.igdb_game_id;

  elsif c.kind = 'game_club' then
    return query
      select a.user_id, a.igdb_game_id::text, a.igdb_game_id, min(a.created_at)
        from public.challenge_members m
        join public.activities a on a.user_id = m.user_id
       where m.challenge_id = p_id and m.state = 'joined'
         and a.igdb_game_id = c.igdb_game_id
         and a.activity_type = 'status_changed'
         and a.metadata ->> 'to_status' = 'played'
         and a.created_at >= c.starts_at and a.created_at <= v_end
       group by a.user_id, a.igdb_game_id;

  elsif c.kind = 'achievement_hunt' then
    return query
      select u.user_id,
             u.provider || ':' || u.external_game_id || ':' || u.achievement_id,
             t.igdb_game_id, u.unlocked_at
        from public.challenge_members m
        join public.platform_unlocks u on u.user_id = m.user_id
        left join public.platform_titles t
          on t.user_id = u.user_id and t.provider = u.provider
         and t.external_game_id = u.external_game_id
       where m.challenge_id = p_id and m.state = 'joined'
         and u.unlocked_at >= m.joined_at and u.unlocked_at <= v_end
         and (c.igdb_game_id is null or t.igdb_game_id = c.igdb_game_id);

  else
    return query
      select k.user_id, k.id::text, null::bigint, k.created_at
        from public.challenge_members m
        join public.challenge_marks k
          on k.challenge_id = m.challenge_id and k.user_id = m.user_id
       where m.challenge_id = p_id and m.state = 'joined'
         and k.created_at <= v_end;
  end if;
end;
$$;

-- Joined players, ranked. Ties: whoever got there first, then who joined first.
create or replace function private.challenge_scores(p_id uuid)
returns table (user_id uuid, score integer, last_at timestamptz, rank integer)
language sql stable security definer
set search_path = public, pg_temp
as $$
  select s.user_id, s.score, s.last_at,
         (row_number() over (order by s.score desc, s.last_at asc nulls last,
                                      s.joined_at asc, s.user_id))::int
    from (
      select m.user_id, m.joined_at,
             count(k.ref)::int as score, max(k.at) as last_at
        from public.challenge_members m
        left join private.challenge_counted(p_id) k on k.user_id = m.user_id
       where m.challenge_id = p_id and m.state = 'joined'
       group by m.user_id, m.joined_at
    ) s
$$;

create or replace function private.challenge_payload(p_id uuid)
returns jsonb
language sql stable security definer
set search_path = public, pg_temp
as $$
  select jsonb_strip_nulls(jsonb_build_object(
           'challenge_id', c.id, 'kind', c.kind, 'rule', left(c.rule, 80),
           'target', c.target, 'game_title', left(c.game_title, 100)))
    from public.challenges c where c.id = p_id
$$;

-- Freeze the result when the challenge is over, or record a change of leader.
-- Returns true when this call finished the challenge.
create or replace function private.challenge_settle(p_id uuid)
returns boolean
language plpgsql volatile security definer
set search_path = public, pg_temp
as $$
declare
  c        public.challenges%rowtype;
  v_top    uuid;
  v_score  int;
  v_done   boolean;
  v_at     timestamptz;
  v_actor  uuid;
  v_member uuid;
begin
  select * into c from public.challenges where id = p_id for update;
  if not found or c.finished_at is not null then
    return false;
  end if;

  select s.user_id, s.score into v_top, v_score
    from private.challenge_scores(p_id) s where s.rank = 1;
  if coalesce(v_score, 0) = 0 then
    v_top := null;
  end if;

  v_done := now() >= c.ends_at
            or (c.kind in ('clear_out', 'house_rules') and coalesce(v_score, 0) >= c.target);

  if not v_done then
    if v_top is distinct from c.leader_id then
      if c.leader_id is not null and v_top is not null then
        insert into public.challenge_events (challenge_id, type, user_id)
        values (p_id, 'lead', v_top);
      end if;
      update public.challenges set leader_id = v_top where id = p_id;
    end if;
    return false;
  end if;

  v_at := least(now(), c.ends_at);
  update public.challenges set finished_at = v_at where id = p_id;

  -- Re-rank against the frozen end time.
  select s.user_id, s.score into v_top, v_score
    from private.challenge_scores(p_id) s where s.rank = 1;
  if coalesce(v_score, 0) = 0 or c.kind = 'game_club' then
    v_top := null;
  end if;

  update public.challenges ch
     set winner_id = v_top,
         leader_id = v_top,
         result = (select coalesce(jsonb_agg(jsonb_build_object(
                            'user_id', s.user_id, 'score', s.score,
                            'rank', s.rank, 'last_at', s.last_at) order by s.rank), '[]'::jsonb)
                     from private.challenge_scores(p_id) s)
   where ch.id = p_id;

  insert into public.challenge_events (challenge_id, type, user_id, created_at)
  values (p_id, 'finished', v_top, v_at);

  v_actor := coalesce(v_top, c.creator_id);
  for v_member in
    select m.user_id from public.challenge_members m
     where m.challenge_id = p_id and m.state = 'joined'
  loop
    if v_actor is not null and not private.is_blocked_between(v_member, v_actor) then
      perform private.notify(v_member, v_actor, 'challenge_finished', p_id::text,
                             private.challenge_payload(p_id));
    end if;
  end loop;
  return true;
end;
$$;

-- Anything past its end date. Called by the read RPCs, so no timer is needed.
create or replace function private.challenge_settle_due()
returns void
language plpgsql volatile security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  for v_id in
    select c.id from public.challenges c
     where c.finished_at is null and c.ends_at <= now()
     order by c.ends_at limit 50
  loop
    perform private.challenge_settle(v_id);
  end loop;
end;
$$;

create or replace function private.challenge_touch_user(p_uid uuid, p_kinds text[])
returns void
language plpgsql volatile security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  for v_id in
    select c.id from public.challenge_members m
      join public.challenges c on c.id = m.challenge_id
     where m.user_id = p_uid and m.state = 'joined'
       and c.finished_at is null and c.kind = any (p_kinds)
  loop
    perform private.challenge_settle(v_id);
  end loop;
end;
$$;

-- Take the Backlog snapshot for a player who has just joined a Clear-Out.
create or replace function private.challenge_snapshot(p_id uuid, p_uid uuid)
returns void
language sql volatile security definer
set search_path = public, pg_temp
as $$
  insert into public.challenge_backlog (challenge_id, user_id, igdb_game_id)
  select p_id, p_uid, t.igdb_game_id
    from public.game_trackers t
    join public.challenges c on c.id = p_id and c.kind = 'clear_out'
   where t.user_id = p_uid and t.status = 'want_to_play'
  on conflict do nothing
$$;

-- One invite. Skips quietly: yourself, deleted or blocked people, people
-- already in, and anything past 20 players.
create or replace function private.challenge_invite_one(p_id uuid, p_from uuid, p_to uuid)
returns boolean
language plpgsql volatile security definer
set search_path = public, pg_temp
as $$
begin
  if p_to is null or p_to = p_from
     or not exists (select 1 from public.users u where u.id = p_to and u.deleted_at is null)
     or private.is_blocked_between(p_from, p_to)
     or exists (select 1 from public.challenge_members m
                 where m.challenge_id = p_id and m.user_id = p_to
                   and m.state in ('invited', 'joined'))
     or (select count(*) from public.challenge_members m
          where m.challenge_id = p_id and m.state in ('invited', 'joined')) >= 20 then
    return false;
  end if;

  insert into public.challenge_members (challenge_id, user_id, state, invited_by)
  values (p_id, p_to, 'invited', p_from)
  on conflict (challenge_id, user_id)
  do update set state = 'invited', invited_by = excluded.invited_by, created_at = now();

  perform private.notify(p_to, p_from, 'challenge_invite', p_id::text,
                         private.challenge_payload(p_id));
  return true;
end;
$$;

-- The challenge as the caller may see it. Null when they may not.
create or replace function private.challenge_item(p_id uuid, p_full boolean default false)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  v_uid    uuid := auth.uid();
  c        public.challenges%rowtype;
  v_state  text;
  v_member boolean;
  v_over   boolean;
  v_stand  jsonb;
  v_inv    jsonb := '[]'::jsonb;
  v_count  jsonb := '[]'::jsonb;
  v_n      int;
begin
  if not private.challenge_can_see(p_id, v_uid) then
    return null;
  end if;
  select * into c from public.challenges where id = p_id;
  select m.state into v_state from public.challenge_members m
   where m.challenge_id = p_id and m.user_id = v_uid;
  v_member := coalesce(v_state = 'joined', false);
  v_over   := c.finished_at is not null;

  select count(*) into v_n from public.challenge_members m
   where m.challenge_id = p_id and m.state = 'joined';

  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
           'user', private.challenge_user(s.user_id),
           'is_me', s.user_id = v_uid,
           'score', s.score, 'rank', s.rank, 'last_at', s.last_at,
           'status', t.status,
           'hours_played', t.hours_played,
           'has_rating', case when c.kind = 'game_club' then t.rating is not null end,
           -- Sealed: your own rating is yours to see; everyone's opens at the end.
           'rating', case when c.kind = 'game_club' and (v_over or s.user_id = v_uid)
                          then t.rating end
         )) order by s.rank), '[]'::jsonb)
    into v_stand
    from private.challenge_scores(p_id) s
    left join public.game_trackers t
      on c.igdb_game_id is not null and c.kind = 'game_club'
     and t.user_id = s.user_id and t.igdb_game_id = c.igdb_game_id
   where private.challenge_user(s.user_id) is not null
     and not private.is_blocked_between(v_uid, s.user_id);

  if p_full and (v_member or c.creator_id = v_uid) then
    select coalesce(jsonb_agg(private.challenge_user(m.user_id) order by m.created_at), '[]'::jsonb)
      into v_inv
      from public.challenge_members m
     where m.challenge_id = p_id and m.state = 'invited'
       and private.challenge_user(m.user_id) is not null
       and not private.is_blocked_between(v_uid, m.user_id);
  end if;

  -- "What counted": players only, newest first.
  if p_full and v_member then
    select coalesce(jsonb_agg(x.j order by x.at desc), '[]'::jsonb) into v_count
      from (
        select k.at, jsonb_strip_nulls(jsonb_build_object(
                 'user_id', k.user_id, 'at', k.at, 'igdb_game_id', k.igdb_game_id,
                 'title', coalesce(d.name, t.game_title),
                 'image', coalesce(d.icon_url, t.game_image),
                 'game_title', case when c.kind = 'achievement_hunt' then pt.title end)) as j
          from private.challenge_counted(p_id) k
          left join public.game_trackers t
            on c.kind in ('clear_out', 'game_club')
           and t.user_id = k.user_id and t.igdb_game_id = k.igdb_game_id
          left join public.platform_achievement_defs d
            on c.kind = 'achievement_hunt'
           and d.provider = split_part(k.ref, ':', 1)
           and d.external_game_id = split_part(k.ref, ':', 2)
           and d.achievement_id = substr(k.ref, length(split_part(k.ref, ':', 1))
                                               + length(split_part(k.ref, ':', 2)) + 3)
          left join public.platform_game_map pt
            on c.kind = 'achievement_hunt'
           and pt.provider = split_part(k.ref, ':', 1)
           and pt.external_game_id = split_part(k.ref, ':', 2)
         where not private.is_blocked_between(v_uid, k.user_id)
         order by k.at desc
         limit 40
      ) x;
  end if;

  return jsonb_strip_nulls(jsonb_build_object(
    'id', c.id, 'kind', c.kind, 'rule', c.rule, 'target', c.target,
    'game', case when c.igdb_game_id is not null then jsonb_build_object(
              'igdb_game_id', c.igdb_game_id, 'title', c.game_title,
              'cover_image_id', c.game_cover_image_id) end,
    'starts_at', c.starts_at, 'ends_at', c.ends_at, 'finished_at', c.finished_at,
    'status', case when v_over then 'finished' else 'active' end,
    'creator', private.challenge_user(c.creator_id),
    'is_creator', c.creator_id = v_uid,
    'my_state', coalesce(v_state, 'none'),
    'can_join', not v_over and not v_member and v_n < 20,
    'member_count', v_n,
    'winner', private.challenge_user(c.winner_id),
    'standings', v_stand,
    'invited', case when p_full then v_inv end,
    'counted', case when p_full then v_count end,
    'my_backlog_count', case when c.kind = 'clear_out' and v_member then
        (select count(*) from public.challenge_backlog b
          where b.challenge_id = p_id and b.user_id = v_uid) end
  ));
end;
$$;


-- ============================================================
-- 4. Guards
-- ============================================================

create or replace function private.challenges_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.rule := nullif(regexp_replace(coalesce(new.rule, ''), '^\s+|\s+$', '', 'g'), '');
  return new;
end;
$$;

drop trigger if exists challenges_guard on public.challenges;
create trigger challenges_guard
  before insert or update on public.challenges
  for each row execute function private.challenges_guard();

drop trigger if exists ugc_text_guard on public.challenges;
create trigger ugc_text_guard before insert or update on public.challenges
  for each row execute function private.ugc_text_guard('rule');

-- Progress hooks. They only look at people who are in a live challenge, and
-- they can never fail the write that fired them.
create or replace function private.challenge_on_activity()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  r public.activities%rowtype;
begin
  if tg_op = 'DELETE' then r := old; else r := new; end if;
  if r.activity_type = 'status_changed' and r.user_id is not null then
    begin
      perform private.challenge_touch_user(r.user_id, array['clear_out', 'game_club']);
    exception when others then
      raise warning 'challenge_on_activity: % (%)', sqlerrm, sqlstate;
    end;
  end if;
  return null;
end;
$$;

drop trigger if exists challenge_on_activity on public.activities;
create trigger challenge_on_activity
  after insert or delete on public.activities
  for each row execute function private.challenge_on_activity();

create or replace function private.challenge_on_unlocks()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid;
begin
  begin
    for v_uid in select distinct n.user_id from new_rows n loop
      perform private.challenge_touch_user(v_uid, array['achievement_hunt']);
    end loop;
  exception when others then
    raise warning 'challenge_on_unlocks: % (%)', sqlerrm, sqlstate;
  end;
  return null;
end;
$$;

drop trigger if exists challenge_on_unlocks on public.platform_unlocks;
create trigger challenge_on_unlocks
  after insert on public.platform_unlocks
  referencing new table as new_rows
  for each statement execute function private.challenge_on_unlocks();


-- ============================================================
-- 5. RLS
-- ============================================================

drop policy if exists challenges_select on public.challenges;
create policy challenges_select on public.challenges
  for select to authenticated
  using (private.challenge_can_see(id, auth.uid()));

drop policy if exists challenge_members_select on public.challenge_members;
create policy challenge_members_select on public.challenge_members
  for select to authenticated
  using (private.challenge_can_see(challenge_id, auth.uid())
         and not private.is_blocked_between(auth.uid(), user_id));

drop policy if exists challenge_marks_select on public.challenge_marks;
create policy challenge_marks_select on public.challenge_marks
  for select to authenticated
  using (private.challenge_can_see(challenge_id, auth.uid())
         and not private.is_blocked_between(auth.uid(), user_id));

drop policy if exists challenge_events_select on public.challenge_events;
create policy challenge_events_select on public.challenge_events
  for select to authenticated
  using (private.challenge_can_see(challenge_id, auth.uid()));


-- ============================================================
-- 6. Write RPCs
-- ============================================================

create or replace function public.challenge_create(
  p_kind                text,
  p_ends_at             timestamptz,
  p_target              int default null,
  p_igdb_game_id        bigint default null,
  p_game_title          text default null,
  p_game_cover_image_id text default null,
  p_rule                text default null,
  p_invitees            uuid[] default null
)
returns jsonb
language plpgsql volatile security definer
set search_path = public, pg_temp
as $$
declare
  v_uid  uuid := auth.uid();
  v_id   uuid;
  v_to   uuid;
  v_game boolean := p_igdb_game_id is not null;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if not public.flag_enabled('challenges') then
    raise exception 'challenges_disabled' using errcode = '42501';
  end if;
  if private.is_suspended(v_uid) then
    raise exception using errcode = '42501', message = 'account_suspended',
      hint = 'This account cannot start a challenge right now.';
  end if;
  if p_kind is null or p_kind not in ('clear_out', 'game_club', 'achievement_hunt', 'house_rules') then
    raise exception 'unknown challenge kind' using errcode = '23514';
  end if;
  if p_ends_at is null or p_ends_at < now() + interval '1 hour'
     or p_ends_at > now() + interval '366 days' then
    raise exception 'a challenge runs from 1 hour to 12 months' using errcode = '23514';
  end if;
  if p_kind = 'game_club' and not v_game then
    raise exception 'choose a game first' using errcode = '23514';
  end if;
  if p_kind = 'achievement_hunt' and not exists (
       select 1 from public.platform_accounts a where a.user_id = v_uid) then
    raise exception 'link_required' using errcode = '42501',
      hint = 'Link Steam, Xbox or PlayStation to start an Achievement Hunt.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('challenge_limit:' || v_uid::text, 0));
  if (select count(*) from public.challenges c
       where c.creator_id = v_uid and c.created_at > now() - interval '24 hours') >= 5 then
    raise exception 'challenge_limit' using errcode = '42501',
      hint = 'You have reached today''s limit for new challenges.';
  end if;
  if (select count(*) from public.challenge_members m
        join public.challenges c on c.id = m.challenge_id
       where m.user_id = v_uid and m.state = 'joined' and c.finished_at is null) >= 10 then
    raise exception 'challenge_active_limit' using errcode = '42501',
      hint = 'You are already in 10 challenges. Finish or leave one first.';
  end if;

  insert into public.challenges (creator_id, kind, rule, target, igdb_game_id,
                                 game_title, game_cover_image_id, ends_at)
  values (v_uid, p_kind,
          case when p_kind = 'house_rules' then p_rule end,
          case when p_kind in ('clear_out', 'house_rules') then p_target end,
          case when p_kind <> 'clear_out' then p_igdb_game_id end,
          case when p_kind <> 'clear_out' and v_game then p_game_title end,
          case when p_kind <> 'clear_out' and v_game
               then nullif(btrim(coalesce(p_game_cover_image_id, '')), '') end,
          p_ends_at)
  returning id into v_id;

  insert into public.challenge_members (challenge_id, user_id, state, joined_at)
  values (v_id, v_uid, 'joined', now());
  perform private.challenge_snapshot(v_id, v_uid);

  insert into public.challenge_events (challenge_id, type, user_id)
  values (v_id, 'started', v_uid);

  if p_invitees is not null then
    for v_to in select distinct x from unnest(p_invitees) x limit 40 loop
      perform private.challenge_invite_one(v_id, v_uid, v_to);
    end loop;
  end if;

  return private.challenge_item(v_id, true);
end;
$$;

-- The creator adds more people while it is running.
create or replace function public.challenge_invite(p_id uuid, p_user_ids uuid[])
returns jsonb
language plpgsql volatile security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  v_to  uuid;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if not exists (select 1 from public.challenges c
                  where c.id = p_id and c.creator_id = v_uid
                    and c.finished_at is null and c.removed_at is null) then
    raise exception 'only the person who started it can invite, while it is running'
      using errcode = '42501';
  end if;
  for v_to in select distinct x from unnest(coalesce(p_user_ids, '{}')) x limit 40 loop
    perform private.challenge_invite_one(p_id, v_uid, v_to);
  end loop;
  return private.challenge_item(p_id, true);
end;
$$;

-- Accept or decline an invite. Someone who can see a running challenge
-- (they follow a player) may also join it without an invite.
create or replace function public.challenge_respond(p_id uuid, p_accept boolean)
returns jsonb
language plpgsql volatile security definer
set search_path = public, pg_temp
as $$
declare
  v_uid     uuid := auth.uid();
  c         public.challenges%rowtype;
  v_state   text;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  select * into c from public.challenges where id = p_id for update;
  select m.state into v_state from public.challenge_members m
   where m.challenge_id = p_id and m.user_id = v_uid;

  if c.id is null or c.removed_at is not null
     or not (private.challenge_can_see(p_id, v_uid) or v_state is not null)
     or (c.creator_id is not null and private.is_blocked_between(v_uid, c.creator_id)) then
    raise exception 'challenge not found' using errcode = 'P0002';
  end if;

  if not coalesce(p_accept, false) then
    update public.challenge_members set state = 'declined'
     where challenge_id = p_id and user_id = v_uid and state = 'invited';
    return jsonb_build_object('id', p_id, 'my_state', 'declined');
  end if;

  if v_state = 'joined' then
    return private.challenge_item(p_id, true);
  end if;
  if c.finished_at is not null or c.ends_at <= now() then
    raise exception 'challenge_over' using errcode = '42501',
      hint = 'This challenge has already ended.';
  end if;
  if private.is_suspended(v_uid) then
    raise exception using errcode = '42501', message = 'account_suspended';
  end if;
  if (select count(*) from public.challenge_members m
       where m.challenge_id = p_id and m.state = 'joined') >= 20 then
    raise exception 'challenge_full' using errcode = '42501',
      hint = 'This challenge already has 20 players.';
  end if;
  if (select count(*) from public.challenge_members m
        join public.challenges x on x.id = m.challenge_id
       where m.user_id = v_uid and m.state = 'joined' and x.finished_at is null) >= 10 then
    raise exception 'challenge_active_limit' using errcode = '42501',
      hint = 'You are already in 10 challenges. Finish or leave one first.';
  end if;
  if c.kind = 'achievement_hunt' and not exists (
       select 1 from public.platform_accounts a where a.user_id = v_uid) then
    raise exception 'link_required' using errcode = '42501',
      hint = 'Link Steam, Xbox or PlayStation to join an Achievement Hunt.';
  end if;

  insert into public.challenge_members (challenge_id, user_id, state, joined_at)
  values (p_id, v_uid, 'joined', now())
  on conflict (challenge_id, user_id)
  do update set state = 'joined', joined_at = now();
  perform private.challenge_snapshot(p_id, v_uid);

  if c.creator_id is not null then
    perform private.notify(c.creator_id, v_uid, 'challenge_joined', p_id::text,
                           private.challenge_payload(p_id));
  end if;
  return private.challenge_item(p_id, true);
end;
$$;

-- A player steps out. The person who started it ends it for everyone instead.
create or replace function public.challenge_leave(p_id uuid)
returns jsonb
language plpgsql volatile security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  c     public.challenges%rowtype;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  select * into c from public.challenges where id = p_id for update;
  if c.id is null then
    raise exception 'challenge not found' using errcode = 'P0002';
  end if;

  if c.creator_id = v_uid then
    if c.finished_at is not null then
      raise exception 'challenge_over' using errcode = '42501',
        hint = 'A finished challenge stays as a record.';
    end if;
    delete from public.challenges where id = p_id;
    return jsonb_build_object('id', p_id, 'deleted', true);
  end if;

  update public.challenge_members set state = 'left'
   where challenge_id = p_id and user_id = v_uid and state = 'joined'
     and c.finished_at is null;
  if not found then
    raise exception 'you are not playing in this challenge' using errcode = '42501';
  end if;
  delete from public.challenge_marks where challenge_id = p_id and user_id = v_uid;
  delete from public.challenge_backlog where challenge_id = p_id and user_id = v_uid;
  perform private.challenge_settle(p_id);
  return jsonb_build_object('id', p_id, 'my_state', 'left');
end;
$$;

-- House Rules: +1 (p_delta 1) or take the last one back (p_delta -1).
create or replace function public.challenge_mark(p_id uuid, p_delta int default 1)
returns jsonb
language plpgsql volatile security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
  c     public.challenges%rowtype;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  select * into c from public.challenges where id = p_id for update;
  if c.id is null or c.kind <> 'house_rules' or c.removed_at is not null
     or not exists (select 1 from public.challenge_members m
                     where m.challenge_id = p_id and m.user_id = v_uid and m.state = 'joined') then
    raise exception 'you are not playing in this challenge' using errcode = '42501';
  end if;
  if c.finished_at is not null or c.ends_at <= now() then
    perform private.challenge_settle(p_id);
    raise exception 'challenge_over' using errcode = '42501',
      hint = 'This challenge has already ended.';
  end if;

  if coalesce(p_delta, 1) < 0 then
    delete from public.challenge_marks k
     where k.id = (select k2.id from public.challenge_marks k2
                    where k2.challenge_id = p_id and k2.user_id = v_uid
                    order by k2.created_at desc limit 1);
  else
    if exists (select 1 from public.challenge_marks k
                where k.challenge_id = p_id and k.user_id = v_uid
                  and k.created_at > now() - interval '3 seconds') then
      raise exception 'challenge_mark_fast' using errcode = '42501',
        hint = 'One at a time.';
    end if;
    insert into public.challenge_marks (challenge_id, user_id) values (p_id, v_uid);
  end if;

  perform private.challenge_settle(p_id);
  return private.challenge_item(p_id, true);
end;
$$;


-- ============================================================
-- 7. Read RPCs  (each returns ONE jsonb)
-- ============================================================

create or replace function public.challenge_get(p_id uuid)
returns jsonb
language plpgsql volatile security definer
set search_path = public, pg_temp
as $$
declare
  v_item jsonb;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if not public.flag_enabled('challenges') then
    return null;
  end if;
  perform private.challenge_settle_due();
  v_item := private.challenge_item(p_id, true);
  if v_item is null then
    return null;
  end if;
  return v_item || jsonb_build_object('events', (
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', e.id, 'type', e.type, 'at', e.created_at,
             'user', private.challenge_user(e.user_id)) order by e.created_at desc), '[]'::jsonb)
      from (select * from public.challenge_events e2
             where e2.challenge_id = p_id order by e2.created_at desc limit 30) e));
end;
$$;

-- Home: what I am in, what I am invited to, and what wrapped up this month.
create or replace function public.challenges_mine()
returns jsonb
language plpgsql volatile security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if not public.flag_enabled('challenges') then
    return jsonb_build_object('active', '[]'::jsonb, 'invites', '[]'::jsonb, 'finished', '[]'::jsonb);
  end if;
  perform private.challenge_settle_due();

  return jsonb_build_object(
    'active', (
      select coalesce(jsonb_agg(x.j order by x.ends_at), '[]'::jsonb) from (
        select c.ends_at, private.challenge_item(c.id, false) as j
          from public.challenge_members m join public.challenges c on c.id = m.challenge_id
         where m.user_id = v_uid and m.state = 'joined' and c.finished_at is null
      ) x where x.j is not null),
    'invites', (
      select coalesce(jsonb_agg(x.j order by x.created_at desc), '[]'::jsonb) from (
        select m.created_at,
               private.challenge_item(c.id, false)
                 || jsonb_build_object('invited_by', private.challenge_user(m.invited_by),
                                       'from_followed', exists (
                                         select 1 from public.follows f
                                          where f.follower_id = v_uid
                                            and f.followee_id = m.invited_by)) as j
          from public.challenge_members m join public.challenges c on c.id = m.challenge_id
         where m.user_id = v_uid and m.state = 'invited'
           and c.finished_at is null and c.ends_at > now()
      ) x where x.j is not null),
    'finished', (
      select coalesce(jsonb_agg(x.j order by x.finished_at desc), '[]'::jsonb) from (
        select c.finished_at, private.challenge_item(c.id, false) as j
          from public.challenge_members m join public.challenges c on c.id = m.challenge_id
         where m.user_id = v_uid and m.state = 'joined'
           and c.finished_at > now() - interval '30 days'
         order by c.finished_at desc limit 10
      ) x where x.j is not null)
  );
end;
$$;

-- Profile: the challenges this person is playing or has played.
create or replace function public.challenges_for_user(p_user_id uuid, p_limit int default 20)
returns jsonb
language plpgsql volatile security definer
set search_path = public, pg_temp
as $$
declare
  v_limit int := least(greatest(coalesce(p_limit, 20), 1), 50);
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if not public.flag_enabled('challenges')
     or private.is_blocked_between(auth.uid(), p_user_id) then
    return '[]'::jsonb;
  end if;
  perform private.challenge_settle_due();

  return (
    select coalesce(jsonb_agg(x.j order by x.live desc, x.sort_at desc), '[]'::jsonb) from (
      select c.finished_at is null as live, coalesce(c.finished_at, c.created_at) as sort_at,
             private.challenge_item(c.id, false) as j
        from public.challenge_members m join public.challenges c on c.id = m.challenge_id
       where m.user_id = p_user_id and m.state = 'joined'
       order by (c.finished_at is null) desc, coalesce(c.finished_at, c.created_at) desc
       limit v_limit
    ) x where x.j is not null);
end;
$$;

-- Pulse: started / took the lead / wrapped up, for challenges I may see.
create or replace function public.challenges_pulse(p_limit int default 10, p_before timestamptz default null)
returns jsonb
language plpgsql volatile security definer
set search_path = public, pg_temp
as $$
declare
  v_uid   uuid := auth.uid();
  v_limit int := least(greatest(coalesce(p_limit, 10), 1), 30);
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if not public.flag_enabled('challenges') then
    return '[]'::jsonb;
  end if;
  perform private.challenge_settle_due();

  return (
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', x.id, 'type', x.type, 'created_at', x.created_at,
             'user', private.challenge_user(x.user_id),
             'challenge', x.j) order by x.created_at desc), '[]'::jsonb)
      from (
        select e.id, e.type, e.created_at, e.user_id,
               private.challenge_item(e.challenge_id, false) as j
          from public.challenge_events e
         where (p_before is null or e.created_at < p_before)
           and e.created_at > now() - interval '60 days'
           and private.challenge_can_see(e.challenge_id, v_uid)
           and (e.user_id is null or not private.is_blocked_between(v_uid, e.user_id))
         order by e.created_at desc
         limit v_limit
      ) x where x.j is not null);
end;
$$;


-- ============================================================
-- 8. Push preference  (same function as before, plus the three new types)
-- ============================================================

do $push$
declare
  v_src text := pg_get_functiondef('private.push_enabled(uuid,public.notification_type)'::regprocedure);
  v_old text := E'\n    when t = ''friend_started''';
  v_add text := E'\n    when t in (''challenge_invite'', ''challenge_joined'', ''challenge_finished'')\n      then coalesce(p.push_friends_activity, true)';
begin
  if position('challenge_invite' in v_src) = 0 then
    if (length(v_src) - length(replace(v_src, v_old, ''))) / length(v_old) <> 1 then
      raise notice 'challenges: private.push_enabled has an unexpected shape; left as is (challenge pushes follow the default: on)';
    else
      execute replace(v_src, v_old, v_add || v_old);
    end if;
  end if;
end
$push$;


-- ============================================================
-- 9. Reports and moderation
-- ============================================================

do $rep$
declare
  v_def  text;
  v_vals text[];
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.reports'::regclass and conname = 'reports_content_type_check';
  if v_def is null then
    raise exception 'challenges: reports_content_type_check not found';
  end if;
  if v_def ~ '''\{[^}]*\}''' then
    v_vals := string_to_array(replace(substring(v_def from '''\{([^}]*)\}'''), '"', ''), ',');
  else
    select array_agg(distinct m[1]) into v_vals
      from regexp_matches(v_def, '''([a-z_]+)''', 'g') m;
  end if;
  if v_vals is null or not ('review' = any (v_vals)) then
    raise exception 'challenges: reports_content_type_check has an unexpected shape; not changed';
  end if;
  if not ('challenge' = any (v_vals)) then
    v_vals := v_vals || 'challenge'::text;
    alter table public.reports drop constraint reports_content_type_check;
    execute 'alter table public.reports add constraint reports_content_type_check check (content_type in ('
            || (select string_agg(quote_literal(x), ', ' order by x) from unnest(v_vals) x) || '))';
  end if;
end
$rep$;

do $mod$
declare
  v_src  text;
  v_else text := E'\n    else\n';
  v_add  text;
begin
  v_src := pg_get_functiondef('private.admin_report_target(text,uuid)'::regprocedure);
  if position('when ''challenge'' then' in v_src) = 0 then
    if (length(v_src) - length(replace(v_src, v_else, ''))) / length(v_else) <> 1 then
      raise exception 'challenges: private.admin_report_target has an unexpected shape; not patched';
    end if;
    v_add := $b$
    when 'challenge' then
      select jsonb_build_object(
               'kind', 'challenge', 'author_id', c.creator_id, 'title', c.kind,
               'preview', left(coalesce(c.rule, c.game_title, c.kind), 280),
               'removed', c.removed_at is not null, 'created_at', c.created_at)
        into v from public.challenges c where c.id = p_id;
$b$;
    execute replace(v_src, v_else, v_add || v_else);
  end if;

  v_src := pg_get_functiondef('private.admin_remove_content(text,uuid)'::regprocedure);
  if position('when ''challenge'' then' in v_src) = 0 then
    if (length(v_src) - length(replace(v_src, v_else, ''))) / length(v_else) <> 1 then
      raise exception 'challenges: private.admin_remove_content has an unexpected shape; not patched';
    end if;
    v_add := $b$
    when 'challenge' then
      update public.challenges set removed_at = now()
       where id = p_id and removed_at is null;
      get diagnostics v_n = row_count;
$b$;
    execute replace(v_src, v_else, v_add || v_else);
  end if;
end
$mod$;


-- ============================================================
-- 10. Function grants
-- ============================================================

revoke all on function public.challenge_create(text, timestamptz, int, bigint, text, text, text, uuid[]) from public, anon;
revoke all on function public.challenge_invite(uuid, uuid[])       from public, anon;
revoke all on function public.challenge_respond(uuid, boolean)     from public, anon;
revoke all on function public.challenge_leave(uuid)                from public, anon;
revoke all on function public.challenge_mark(uuid, int)            from public, anon;
revoke all on function public.challenge_get(uuid)                  from public, anon;
revoke all on function public.challenges_mine()                    from public, anon;
revoke all on function public.challenges_for_user(uuid, int)       from public, anon;
revoke all on function public.challenges_pulse(int, timestamptz)   from public, anon;

grant execute on function public.challenge_create(text, timestamptz, int, bigint, text, text, text, uuid[]) to authenticated;
grant execute on function public.challenge_invite(uuid, uuid[])       to authenticated;
grant execute on function public.challenge_respond(uuid, boolean)     to authenticated;
grant execute on function public.challenge_leave(uuid)                to authenticated;
grant execute on function public.challenge_mark(uuid, int)            to authenticated;
grant execute on function public.challenge_get(uuid)                  to authenticated;
grant execute on function public.challenges_mine()                    to authenticated;
grant execute on function public.challenges_for_user(uuid, int)       to authenticated;
grant execute on function public.challenges_pulse(int, timestamptz)   to authenticated;

revoke all on function private.challenge_user(uuid)                 from public, anon, authenticated;
revoke all on function private.challenge_counted(uuid)              from public, anon, authenticated;
revoke all on function private.challenge_scores(uuid)               from public, anon, authenticated;
revoke all on function private.challenge_payload(uuid)              from public, anon, authenticated;
revoke all on function private.challenge_settle(uuid)               from public, anon, authenticated;
revoke all on function private.challenge_settle_due()               from public, anon, authenticated;
revoke all on function private.challenge_touch_user(uuid, text[])   from public, anon, authenticated;
revoke all on function private.challenge_snapshot(uuid, uuid)       from public, anon, authenticated;
revoke all on function private.challenge_invite_one(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function private.challenge_item(uuid, boolean)        from public, anon, authenticated;
revoke all on function private.challenges_guard()                   from public, anon, authenticated;
revoke all on function private.challenge_on_activity()              from public, anon, authenticated;
revoke all on function private.challenge_on_unlocks()               from public, anon, authenticated;
-- The RLS policies call this one as the signed-in user.
revoke all on function private.challenge_can_see(uuid, uuid)        from public, anon;
grant execute on function private.challenge_can_see(uuid, uuid)     to authenticated;


-- ============================================================
-- 11. Self-test (leaves nothing behind)
-- ============================================================

do $test$
declare
  v_user uuid;
  v_item jsonb;
  v_id   uuid;
begin
  select u.id into v_user from public.users u
   where u.deleted_at is null order by u.created_at limit 1;
  if v_user is null then
    raise notice 'challenges self-test skipped: no users';
    return;
  end if;

  begin
    perform set_config('request.jwt.claims', json_build_object('sub', v_user, 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', v_user::text, true);

    v_item := public.challenge_create('house_rules', now() + interval '7 days', 2,
                                      null, null, null, '  Self test rule  ', null);
    v_id := (v_item ->> 'id')::uuid;
    if v_item ->> 'rule' <> 'Self test rule' then raise exception 'selftest: rule not trimmed'; end if;
    if v_item ->> 'my_state' <> 'joined' then raise exception 'selftest: creator not joined'; end if;

    v_item := public.challenge_mark(v_id, 1);
    if (v_item -> 'standings' -> 0 ->> 'score')::int <> 1 then raise exception 'selftest: mark'; end if;
    v_item := public.challenge_mark(v_id, -1);
    if (v_item -> 'standings' -> 0 ->> 'score')::int <> 0 then raise exception 'selftest: unmark'; end if;

    begin
      perform public.challenge_create('game_club', now() + interval '7 days');
      raise exception 'selftest: game club without a game was accepted';
    exception when check_violation then null;
    end;

    if jsonb_array_length(public.challenges_mine() -> 'active') < 1 then raise exception 'selftest: mine'; end if;
    if jsonb_array_length(public.challenges_pulse(5, null)) < 1 then raise exception 'selftest: pulse'; end if;
    if public.challenge_get(v_id) ->> 'status' <> 'active' then raise exception 'selftest: get'; end if;
    if private.admin_report_target('challenge', v_id) ->> 'kind' <> 'challenge' then
      raise exception 'selftest: admin_report_target';
    end if;

    raise exception '__challenges_selftest_rollback__';
  exception when others then
    if sqlerrm <> '__challenges_selftest_rollback__' then
      raise;
    end if;
  end;

  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  raise notice 'challenges self-test passed';
end
$test$;

notify pgrst, 'reload schema';

commit;

-- Last grid: what was created.
select 'challenges installed' as status,
       (select count(*) from pg_policies where schemaname = 'public'
          and tablename like 'challenge%') as policies,
       (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and p.proname like 'challenge%') as functions,
       (select enabled from public.app_flags where key = 'challenges') as challenges_enabled;
