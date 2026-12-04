-- ============================================================
-- Posts and polls  (Checkpoint 1.1)
-- ============================================================
-- MANUAL RUN, in the Supabase SQL Editor, AFTER the two-line file
-- 20261203155900_posts_notification_types.sql (enum values cannot be added
-- and used in one transaction).
--
-- One transaction. Any error rolls everything back. Safe to run twice.
--
-- What it adds
--   posts               a game, a title, long text, optional poll
--   post_poll_options   2-4 options per poll
--   post_poll_votes     one vote per person per poll, changeable while open
--   post_replies        replies under a post
--   post_likes          hearts on a post
--   pulse_saves         "added to Backlog from this Pulse box" (posts, reviews,
--                       activity), so every box can show a save count
--
-- Rules (same as Q&A and reviews)
--   * Signed-in users only. A public board: activity_privacy does not apply.
--   * Blocked pairs never see each other's posts or replies (both directions).
--   * Text passes the blocklist; suspended accounts cannot post.
--   * removed_at / removed_reason are moderator-only.
--   * Hidden for everyone but the author at 3 pending reporters.
--   * Limits per rolling 24h: 10 posts / 50 replies; accounts under 7 days
--     old: 3 posts / 15 replies.
--   * Poll results are returned only after you vote, when the poll has
--     closed, or to the author. Who voted for what is never readable.
--   * XP: post 20 (first 2 a day), reply 3 (comment cap), hearts as elsewhere.
--   * Kill switch: app_flags 'posts'.
--
-- Depends on
--   public.users, public.app_flags, public.flag_enabled(text)
--   private.is_blocked_between(uuid, uuid), private.is_suspended(uuid)
--   private.ugc_text_guard(), private.ugc_removed_guard()
--   public.reports, private.admin_report_target, private.admin_remove_content
--   private.notify(...), private.push_enabled(...), public.user_notification_prefs
--   private.award_xp(...)

begin;

do $pre$
begin
  if to_regprocedure('private.is_blocked_between(uuid,uuid)') is null
     or to_regprocedure('private.is_suspended(uuid)') is null
     or to_regprocedure('private.ugc_text_guard()') is null
     or to_regprocedure('private.ugc_removed_guard()') is null
     or to_regprocedure('public.flag_enabled(text)') is null
     or to_regprocedure('private.award_xp(uuid,text,text,integer,integer,timestamptz)') is null
     or to_regclass('public.reports') is null
     or to_regclass('public.notifications') is null then
    raise exception 'posts_and_polls: a required object is missing (safety, ugc, xp or notifications migration not applied)';
  end if;
  if not exists (select 1 from pg_enum e join pg_type t on t.oid = e.enumtypid
                  where t.typname = 'notification_type' and e.enumlabel = 'post_reply') then
    raise exception 'posts_and_polls: run 20261203155900_posts_notification_types.sql first';
  end if;
end
$pre$;

insert into public.app_flags (key, enabled) values ('posts', true)
on conflict (key) do nothing;


-- ============================================================
-- 1. Tables
-- ============================================================

create table if not exists public.posts (
  id                  uuid primary key default gen_random_uuid(),
  user_id             uuid,
  igdb_game_id        bigint not null
                        constraint posts_igdb_game_id_check check (igdb_game_id > 0),
  game_title          text not null
                        constraint posts_game_title_check check (char_length(game_title) between 1 and 200),
  game_cover_image_id text
                        constraint posts_game_cover_check check (char_length(game_cover_image_id) <= 100),
  title               text not null
                        constraint posts_title_check check (char_length(title) between 3 and 100),
  body                text not null default ''
                        constraint posts_body_check check (char_length(body) <= 5000),
  is_spoiler          boolean not null default false,
  poll_closes_at      timestamptz,
  edited_at           timestamptz,
  removed_at          timestamptz,
  removed_reason      text,
  created_at          timestamptz not null default now(),
  constraint posts_user_id_fkey
    foreign key (user_id) references public.users (id) on delete set null
);

create table if not exists public.post_poll_options (
  id       uuid primary key default gen_random_uuid(),
  post_id  uuid not null,
  position smallint not null
             constraint post_poll_options_position_check check (position between 1 and 4),
  label    text not null
             constraint post_poll_options_label_check check (char_length(label) between 1 and 60),
  constraint post_poll_options_post_id_fkey
    foreign key (post_id) references public.posts (id) on delete cascade,
  constraint post_poll_options_once unique (post_id, position)
);

create table if not exists public.post_poll_votes (
  post_id    uuid not null,
  user_id    uuid not null,
  option_id  uuid not null,
  created_at timestamptz not null default now(),
  primary key (post_id, user_id),
  constraint post_poll_votes_post_id_fkey
    foreign key (post_id) references public.posts (id) on delete cascade,
  constraint post_poll_votes_user_id_fkey
    foreign key (user_id) references public.users (id) on delete cascade,
  constraint post_poll_votes_option_id_fkey
    foreign key (option_id) references public.post_poll_options (id) on delete cascade
);

create table if not exists public.post_replies (
  id               uuid primary key default gen_random_uuid(),
  post_id          uuid not null,
  user_id          uuid,
  body             text not null
                     constraint post_replies_body_check check (char_length(body) between 1 and 2000),
  reply_to_user_id uuid,
  edited_at        timestamptz,
  removed_at       timestamptz,
  removed_reason   text,
  created_at       timestamptz not null default now(),
  constraint post_replies_post_id_fkey
    foreign key (post_id) references public.posts (id) on delete cascade,
  constraint post_replies_user_id_fkey
    foreign key (user_id) references public.users (id) on delete set null,
  constraint post_replies_reply_to_user_id_fkey
    foreign key (reply_to_user_id) references public.users (id) on delete set null
);

create table if not exists public.post_likes (
  post_id    uuid not null,
  user_id    uuid not null,
  created_at timestamptz not null default now(),
  primary key (post_id, user_id),
  constraint post_likes_post_id_fkey
    foreign key (post_id) references public.posts (id) on delete cascade,
  constraint post_likes_user_id_fkey
    foreign key (user_id) references public.users (id) on delete cascade
);

create table if not exists public.pulse_saves (
  target_type  text not null
                 constraint pulse_saves_target_type_check check (target_type in ('post', 'review', 'activity')),
  target_id    text not null
                 constraint pulse_saves_target_id_check check (char_length(target_id) between 1 and 64),
  user_id      uuid not null,
  igdb_game_id bigint not null
                 constraint pulse_saves_game_check check (igdb_game_id > 0),
  created_at   timestamptz not null default now(),
  primary key (target_type, target_id, user_id),
  constraint pulse_saves_user_id_fkey
    foreign key (user_id) references public.users (id) on delete cascade
);

create index if not exists posts_created_idx      on public.posts (created_at desc);
create index if not exists posts_game_created_idx on public.posts (igdb_game_id, created_at desc);
create index if not exists posts_user_created_idx on public.posts (user_id, created_at desc);
create index if not exists post_replies_post_created_idx on public.post_replies (post_id, created_at);
create index if not exists post_replies_user_created_idx on public.post_replies (user_id, created_at desc);
create index if not exists post_poll_votes_option_idx    on public.post_poll_votes (option_id);
create index if not exists post_likes_user_idx           on public.post_likes (user_id);


-- ============================================================
-- 2. Privileges
-- ============================================================
-- Default privileges hand ALL to anon and authenticated; set them explicitly.
-- Posts, options, votes and saves are written only through the RPCs below.

revoke all on public.posts, public.post_poll_options, public.post_poll_votes,
              public.post_replies, public.post_likes, public.pulse_saves
  from anon, authenticated;

grant select on public.posts, public.post_poll_options, public.post_poll_votes,
                public.post_replies, public.post_likes, public.pulse_saves to authenticated;

grant update (title, body, is_spoiler) on public.posts to authenticated;
grant delete on public.posts to authenticated;

grant insert (id, post_id, user_id, body, reply_to_user_id) on public.post_replies to authenticated;
grant update (body) on public.post_replies to authenticated;
grant delete on public.post_replies to authenticated;

grant insert (post_id, user_id) on public.post_likes to authenticated;
grant delete on public.post_likes to authenticated;

alter table public.posts             enable row level security;
alter table public.post_poll_options enable row level security;
alter table public.post_poll_votes   enable row level security;
alter table public.post_replies      enable row level security;
alter table public.post_likes        enable row level security;
alter table public.pulse_saves       enable row level security;


-- ============================================================
-- 3. Private helpers
-- ============================================================

create or replace function private.post_trim(p text)
returns text language sql immutable
as $$ select regexp_replace(p, '^\s+|\s+$', '', 'g') $$;

create or replace function private.post_reports_hidden(p_type text, p_id uuid)
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select count(distinct r.reporter_id) >= 3
    from public.reports r
   where r.content_type = p_type
     and r.content_id = p_id
     and r.status = 'pending'
$$;

-- VOLATILE + advisory lock: see private.qa_within_limit for why.
create or replace function private.post_within_limit(p_uid uuid, p_kind text)
returns boolean
language plpgsql volatile security definer
set search_path = public, pg_temp
as $$
declare
  v_new boolean;
  v_cap int;
  v_n   int;
begin
  if p_uid is null or p_uid is distinct from auth.uid() then
    return false;
  end if;

  select coalesce(u.created_at, '-infinity'::timestamptz) > now() - interval '7 days'
    into v_new from public.users u where u.id = p_uid;
  if not found then
    return false;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('post_limit:' || p_kind || ':' || p_uid::text, 0));

  if p_kind = 'post' then
    v_cap := case when v_new then 3 else 10 end;
    select count(*) into v_n from public.posts
     where user_id = p_uid and created_at > now() - interval '24 hours';
  elsif p_kind = 'reply' then
    v_cap := case when v_new then 15 else 50 end;
    select count(*) into v_n from public.post_replies
     where user_id = p_uid and created_at > now() - interval '24 hours';
  else
    return false;
  end if;

  return v_n < v_cap;
end;
$$;

-- Visible to the caller: own, or not removed, not blocked, not report-hidden.
create or replace function private.post_visible(p_id uuid)
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.posts p
     where p.id = p_id
       and (
         p.user_id = auth.uid()
         or (
           p.removed_at is null
           and (p.user_id is null or not private.is_blocked_between(auth.uid(), p.user_id))
           and not private.post_reports_hidden('post', p.id)
         )
       )
  )
$$;

create or replace function private.post_author(p_user_id uuid)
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

-- The poll as the caller may see it. Counts only after a vote, after it
-- closes, or for the author. Null when the post has no poll.
create or replace function private.post_poll(p_post_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  v_uid    uuid := auth.uid();
  v_post   public.posts%rowtype;
  v_mine   uuid;
  v_total  int;
  v_closed boolean;
  v_show   boolean;
  v_opts   jsonb;
begin
  select * into v_post from public.posts where id = p_post_id;
  if not found or v_post.poll_closes_at is null then
    return null;
  end if;

  select v.option_id into v_mine from public.post_poll_votes v
   where v.post_id = p_post_id and v.user_id = v_uid;
  select count(*) into v_total from public.post_poll_votes v where v.post_id = p_post_id;

  v_closed := v_post.poll_closes_at <= now();
  v_show   := v_mine is not null or v_closed or v_post.user_id = v_uid;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', o.id, 'position', o.position, 'label', o.label,
           'votes', case when v_show then
                      (select count(*) from public.post_poll_votes v where v.option_id = o.id)
                    end) order by o.position), '[]'::jsonb)
    into v_opts
    from public.post_poll_options o
   where o.post_id = p_post_id;

  return jsonb_build_object(
    'closes_at', v_post.poll_closes_at,
    'closed', v_closed,
    'total_votes', v_total,
    'my_option_id', v_mine,
    'show_results', v_show,
    'options', v_opts);
end;
$$;

-- One post as the caller may see it; null when not visible.
-- p_full = false trims the body to a 400-character excerpt for lists.
create or replace function private.post_item(p_id uuid, p_full boolean default false)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  v_uid  uuid := auth.uid();
  p      public.posts%rowtype;
  v_words int;
begin
  if not private.post_visible(p_id) then
    return null;
  end if;
  select * into p from public.posts where id = p_id;

  v_words := coalesce(array_length(regexp_split_to_array(btrim(p.body), '\s+'), 1), 0);

  return jsonb_build_object(
    'id', p.id,
    'igdb_game_id', p.igdb_game_id,
    'game_title', p.game_title,
    'game_cover_image_id', p.game_cover_image_id,
    'title', p.title,
    'body', case when p_full then p.body else left(p.body, 400) end,
    'body_length', char_length(p.body),
    'read_minutes', greatest(1, ceil(v_words / 220.0)::int),
    'is_spoiler', p.is_spoiler,
    'poll', private.post_poll(p.id),
    'like_count', (select count(*) from public.post_likes l where l.post_id = p.id),
    'liked', exists (select 1 from public.post_likes l where l.post_id = p.id and l.user_id = v_uid),
    'reply_count', (select count(*) from public.post_replies r
                     where r.post_id = p.id and r.removed_at is null
                       and (r.user_id is null or r.user_id = v_uid
                            or not private.is_blocked_between(v_uid, r.user_id))),
    'save_count', (select count(*) from public.pulse_saves s
                    where s.target_type = 'post' and s.target_id = p.id::text),
    'saved', exists (select 1 from public.pulse_saves s
                      where s.target_type = 'post' and s.target_id = p.id::text and s.user_id = v_uid),
    'created_at', p.created_at,
    'edited_at', p.edited_at,
    'removed', p.removed_at is not null,
    'is_own', p.user_id is not distinct from v_uid,
    'author', private.post_author(p.user_id));
end;
$$;


-- ============================================================
-- 4. Guards
-- ============================================================
-- SECURITY INVOKER: current_user is the caller. 'authenticated' / 'anon' is a
-- client; anything else (the definer RPCs, service role, SQL Editor) is trusted.

create or replace function private.posts_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_client boolean := current_user in ('authenticated', 'anon');
begin
  new.title := private.post_trim(new.title);
  new.body  := coalesce(private.post_trim(new.body), '');

  if tg_op = 'INSERT' then
    return new;
  end if;

  if v_client and (
       new.id                  is distinct from old.id
    or new.user_id             is distinct from old.user_id
    or new.igdb_game_id        is distinct from old.igdb_game_id
    or new.game_title          is distinct from old.game_title
    or new.game_cover_image_id is distinct from old.game_cover_image_id
    or new.poll_closes_at      is distinct from old.poll_closes_at
    or new.created_at          is distinct from old.created_at
    or new.edited_at           is distinct from old.edited_at
    or new.removed_at          is distinct from old.removed_at
    or new.removed_reason      is distinct from old.removed_reason
  ) then
    raise exception 'posts: only title, body and is_spoiler can be changed'
      using errcode = '42501';
  end if;

  if new.body = '' and old.poll_closes_at is null then
    raise exception 'a post needs text or a poll' using errcode = '23514';
  end if;

  if (new.title, new.body) is distinct from (old.title, old.body) then
    new.edited_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists posts_guard on public.posts;
create trigger posts_guard
  before insert or update on public.posts
  for each row execute function private.posts_guard();

create or replace function private.post_replies_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_client boolean := current_user in ('authenticated', 'anon');
begin
  new.body := private.post_trim(new.body);

  if tg_op = 'INSERT' then
    if v_client then
      new.edited_at      := null;
      new.removed_at     := null;
      new.removed_reason := null;
      new.created_at     := now();
    end if;
    -- A reply targets the author or someone who already replied here.
    if new.reply_to_user_id is not null
       and not exists (select 1 from public.posts p
                        where p.id = new.post_id and p.user_id = new.reply_to_user_id)
       and not exists (select 1 from public.post_replies r
                        where r.post_id = new.post_id
                          and r.user_id = new.reply_to_user_id
                          and r.removed_at is null) then
      raise exception 'reply_to_user_id must be someone in this thread'
        using errcode = '23514';
    end if;
    return new;
  end if;

  if v_client and (
       new.id               is distinct from old.id
    or new.post_id          is distinct from old.post_id
    or new.user_id          is distinct from old.user_id
    or new.reply_to_user_id is distinct from old.reply_to_user_id
    or new.created_at       is distinct from old.created_at
    or new.edited_at        is distinct from old.edited_at
    or new.removed_at       is distinct from old.removed_at
    or new.removed_reason   is distinct from old.removed_reason
  ) then
    raise exception 'post_replies: only body can be changed' using errcode = '42501';
  end if;

  if new.body is distinct from old.body then
    new.edited_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists post_replies_guard on public.post_replies;
create trigger post_replies_guard
  before insert or update on public.post_replies
  for each row execute function private.post_replies_guard();

-- ugc_* fires after post*_guard (BEFORE triggers run in name order), so the
-- blocklist sees trimmed text.
drop trigger if exists ugc_text_guard on public.posts;
create trigger ugc_text_guard before insert or update on public.posts
  for each row execute function private.ugc_text_guard('title', 'body');

drop trigger if exists ugc_text_guard on public.post_poll_options;
create trigger ugc_text_guard before insert or update on public.post_poll_options
  for each row execute function private.ugc_text_guard('label');

drop trigger if exists ugc_text_guard on public.post_replies;
create trigger ugc_text_guard before insert or update on public.post_replies
  for each row execute function private.ugc_text_guard('body');

drop trigger if exists ugc_removed_guard on public.posts;
create trigger ugc_removed_guard before insert or update on public.posts
  for each row execute function private.ugc_removed_guard();

drop trigger if exists ugc_removed_guard on public.post_replies;
create trigger ugc_removed_guard before insert or update on public.post_replies
  for each row execute function private.ugc_removed_guard();


-- ============================================================
-- 5. RLS
-- ============================================================
-- Read through the RPCs. Table reads are fenced to the same visibility
-- (minus the report auto-hide, which needs reports).

drop policy if exists posts_select on public.posts;
create policy posts_select on public.posts
  for select to authenticated
  using (
    user_id = auth.uid()
    or (
      removed_at is null
      and (user_id is null or not private.is_blocked_between(auth.uid(), user_id))
    )
  );

drop policy if exists posts_update on public.posts;
create policy posts_update on public.posts
  for update to authenticated
  using (user_id = auth.uid() and removed_at is null)
  with check (user_id = auth.uid());

drop policy if exists posts_delete on public.posts;
create policy posts_delete on public.posts
  for delete to authenticated
  using (user_id = auth.uid() and removed_at is null);

drop policy if exists post_poll_options_select on public.post_poll_options;
create policy post_poll_options_select on public.post_poll_options
  for select to authenticated
  using (exists (select 1 from public.posts p where p.id = post_poll_options.post_id));

-- Own rows only: who voted for what is never readable. Counts come from
-- private.post_poll.
drop policy if exists post_poll_votes_select on public.post_poll_votes;
create policy post_poll_votes_select on public.post_poll_votes
  for select to authenticated
  using (user_id = auth.uid());

drop policy if exists post_replies_select on public.post_replies;
create policy post_replies_select on public.post_replies
  for select to authenticated
  using (
    (
      user_id = auth.uid()
      or (
        removed_at is null
        and (user_id is null or not private.is_blocked_between(auth.uid(), user_id))
      )
    )
    and exists (select 1 from public.posts p where p.id = post_replies.post_id)
  );

drop policy if exists post_replies_insert on public.post_replies;
create policy post_replies_insert on public.post_replies
  for insert to authenticated
  with check (
    user_id = auth.uid()
    and public.flag_enabled('posts')
    and private.post_within_limit(auth.uid(), 'reply')
    and private.post_visible(post_id)
    and exists (select 1 from public.posts p where p.id = post_id and p.removed_at is null)
  );

drop policy if exists post_replies_update on public.post_replies;
create policy post_replies_update on public.post_replies
  for update to authenticated
  using (user_id = auth.uid() and removed_at is null)
  with check (user_id = auth.uid());

drop policy if exists post_replies_delete on public.post_replies;
create policy post_replies_delete on public.post_replies
  for delete to authenticated
  using (user_id = auth.uid() and removed_at is null);

-- Own rows only (same reason as votes); counts come from private.post_item.
drop policy if exists post_likes_select on public.post_likes;
create policy post_likes_select on public.post_likes
  for select to authenticated
  using (user_id = auth.uid());

drop policy if exists post_likes_insert on public.post_likes;
create policy post_likes_insert on public.post_likes
  for insert to authenticated
  with check (
    user_id = auth.uid()
    and private.post_visible(post_id)
    and exists (select 1 from public.posts p where p.id = post_id and p.removed_at is null)
  );

drop policy if exists post_likes_delete on public.post_likes;
create policy post_likes_delete on public.post_likes
  for delete to authenticated
  using (user_id = auth.uid());

drop policy if exists pulse_saves_select on public.pulse_saves;
create policy pulse_saves_select on public.pulse_saves
  for select to authenticated
  using (user_id = auth.uid());


-- ============================================================
-- 6. Write RPCs
-- ============================================================

-- Creates the post and its poll in one transaction. DEFINER because clients
-- have no insert grant on posts / options; every client rule is checked here.
create or replace function public.post_create(
  p_igdb_game_id        bigint,
  p_game_title          text,
  p_game_cover_image_id text,
  p_title               text,
  p_body                text default '',
  p_is_spoiler          boolean default false,
  p_poll_options        text[] default null,
  p_poll_days           int default null
)
returns jsonb
language plpgsql volatile security definer
set search_path = public, pg_temp
as $$
declare
  v_uid   uuid := auth.uid();
  v_id    uuid;
  v_body  text := coalesce(private.post_trim(p_body), '');
  v_opts  text[] := '{}';
  v_label text;
  v_i     int := 0;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if not public.flag_enabled('posts') then
    raise exception 'posts_disabled' using errcode = '42501';
  end if;
  if private.is_suspended(v_uid) then
    raise exception using errcode = '42501', message = 'account_suspended',
      hint = 'This account cannot post right now.';
  end if;
  if not private.post_within_limit(v_uid, 'post') then
    raise exception 'post_limit' using errcode = '42501',
      hint = 'You have reached today''s limit for posts.';
  end if;

  if p_poll_options is not null then
    foreach v_label in array p_poll_options loop
      v_label := private.post_trim(v_label);
      if coalesce(v_label, '') <> '' then
        v_opts := v_opts || v_label;
      end if;
    end loop;
  end if;

  if cardinality(v_opts) = 1 or cardinality(v_opts) > 4 then
    raise exception 'a poll needs 2 to 4 options' using errcode = '23514';
  end if;
  if cardinality(v_opts) >= 2 and coalesce(p_poll_days, 0) not in (1, 3, 7) then
    raise exception 'a poll runs for 1, 3 or 7 days' using errcode = '23514';
  end if;
  if (select count(distinct lower(x)) from unnest(v_opts) x) <> cardinality(v_opts) then
    raise exception 'poll options must be different' using errcode = '23514';
  end if;
  if v_body = '' and cardinality(v_opts) = 0 then
    raise exception 'a post needs text or a poll' using errcode = '23514';
  end if;

  insert into public.posts (user_id, igdb_game_id, game_title, game_cover_image_id,
                            title, body, is_spoiler, poll_closes_at)
  values (v_uid, p_igdb_game_id, p_game_title, nullif(btrim(coalesce(p_game_cover_image_id, '')), ''),
          p_title, v_body, coalesce(p_is_spoiler, false),
          case when cardinality(v_opts) >= 2 then now() + make_interval(days => p_poll_days) end)
  returning id into v_id;

  foreach v_label in array v_opts loop
    v_i := v_i + 1;
    insert into public.post_poll_options (post_id, position, label) values (v_id, v_i, v_label);
  end loop;

  return private.post_item(v_id, true);
end;
$$;

-- Vote, change the vote, or (p_option_id null) take it back. Open polls only.
create or replace function public.post_vote(p_post_id uuid, p_option_id uuid)
returns jsonb
language plpgsql volatile security definer
set search_path = public, pg_temp
as $$
declare
  v_uid    uuid := auth.uid();
  v_closes timestamptz;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if not private.post_visible(p_post_id) then
    raise exception 'post not found' using errcode = 'P0002';
  end if;

  select p.poll_closes_at into v_closes from public.posts p
   where p.id = p_post_id and p.removed_at is null;
  if v_closes is null then
    raise exception 'this post has no poll' using errcode = '23514';
  end if;
  if v_closes <= now() then
    raise exception 'poll_closed' using errcode = '23514';
  end if;

  if p_option_id is null then
    delete from public.post_poll_votes where post_id = p_post_id and user_id = v_uid;
  else
    if not exists (select 1 from public.post_poll_options o
                    where o.id = p_option_id and o.post_id = p_post_id) then
      raise exception 'option does not belong to this poll' using errcode = '23514';
    end if;
    insert into public.post_poll_votes (post_id, user_id, option_id)
    values (p_post_id, v_uid, p_option_id)
    on conflict (post_id, user_id)
    do update set option_id = excluded.option_id, created_at = now();
  end if;

  return private.post_poll(p_post_id);
end;
$$;

-- "Added to Backlog from this Pulse box". Idempotent. The library write
-- itself stays where it is today (the app's addGameToBacklog).
create or replace function public.pulse_save(p_type text, p_id text, p_igdb_game_id bigint)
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
  if p_type = 'post' and not private.post_visible(p_id::uuid) then
    raise exception 'post not found' using errcode = 'P0002';
  end if;
  insert into public.pulse_saves (target_type, target_id, user_id, igdb_game_id)
  values (p_type, p_id, v_uid, p_igdb_game_id)
  on conflict do nothing;
  return jsonb_build_object(
    'count', (select count(*) from public.pulse_saves s where s.target_type = p_type and s.target_id = p_id),
    'saved', true);
end;
$$;

create or replace function public.pulse_unsave(p_type text, p_id text)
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
  delete from public.pulse_saves
   where target_type = p_type and target_id = p_id and user_id = v_uid;
  return jsonb_build_object(
    'count', (select count(*) from public.pulse_saves s where s.target_type = p_type and s.target_id = p_id),
    'saved', false);
end;
$$;

-- p_targets: [{"type":"review","id":"..."}, ...] (at most 60).
-- Returns {"review:<id>": {"count": n, "saved": bool}, ...}; targets with no
-- saves are left out.
create or replace function public.pulse_save_counts(p_targets jsonb)
returns jsonb
language sql stable security definer
set search_path = public, pg_temp
as $$
  select coalesce(jsonb_object_agg(k.target_type || ':' || k.target_id,
                                   jsonb_build_object('count', k.n, 'saved', k.mine)), '{}'::jsonb)
    from (
      select s.target_type, s.target_id, count(*) as n,
             bool_or(s.user_id = auth.uid()) as mine
        from public.pulse_saves s
        join (select t ->> 'type' as target_type, t ->> 'id' as target_id
                from jsonb_array_elements(coalesce(p_targets, '[]'::jsonb)) t
               limit 60) w
          on w.target_type = s.target_type and w.target_id = s.target_id
       where auth.uid() is not null
       group by s.target_type, s.target_id
    ) k
$$;


-- ============================================================
-- 7. Read RPCs  (each returns ONE jsonb)
-- ============================================================
-- SECURITY INVOKER: the id list comes through posts RLS; private.post_item
-- adds the report auto-hide and the viewer-specific fields.

create or replace function public.posts_pulse(p_limit int default 10, p_before timestamptz default null)
returns jsonb
language plpgsql stable security invoker
set search_path = public, pg_temp
as $$
declare
  v_limit int := least(greatest(coalesce(p_limit, 10), 1), 30);
  v_items jsonb;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if not public.flag_enabled('posts') then
    return '[]'::jsonb;
  end if;

  select coalesce(jsonb_agg(x.j order by x.created_at desc), '[]'::jsonb)
    into v_items
    from (
      select p.created_at, private.post_item(p.id, false) as j
        from public.posts p
       where p.removed_at is null
         and (p_before is null or p.created_at < p_before)
       order by p.created_at desc
       limit v_limit
    ) x
   where x.j is not null;
  return v_items;
end;
$$;

create or replace function public.posts_for_game(p_igdb_game_id bigint, p_limit int default 20,
                                                 p_before timestamptz default null)
returns jsonb
language plpgsql stable security invoker
set search_path = public, pg_temp
as $$
declare
  v_limit int := least(greatest(coalesce(p_limit, 20), 1), 30);
  v_items jsonb;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if not public.flag_enabled('posts') then
    return '[]'::jsonb;
  end if;
  select coalesce(jsonb_agg(x.j order by x.created_at desc), '[]'::jsonb)
    into v_items
    from (
      select p.created_at, private.post_item(p.id, false) as j
        from public.posts p
       where p.igdb_game_id = p_igdb_game_id
         and p.removed_at is null
         and (p_before is null or p.created_at < p_before)
       order by p.created_at desc
       limit v_limit
    ) x
   where x.j is not null;
  return v_items;
end;
$$;

create or replace function public.posts_for_user(p_user_id uuid, p_limit int default 20,
                                                 p_before timestamptz default null)
returns jsonb
language plpgsql stable security invoker
set search_path = public, pg_temp
as $$
declare
  v_limit int := least(greatest(coalesce(p_limit, 20), 1), 30);
  v_items jsonb;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if not public.flag_enabled('posts') then
    return '[]'::jsonb;
  end if;
  select coalesce(jsonb_agg(x.j order by x.created_at desc), '[]'::jsonb)
    into v_items
    from (
      select p.created_at, private.post_item(p.id, false) as j
        from public.posts p
       where p.user_id = p_user_id
         and (p.removed_at is null or p.user_id = auth.uid())
         and (p_before is null or p.created_at < p_before)
       order by p.created_at desc
       limit v_limit
    ) x
   where x.j is not null;
  return v_items;
end;
$$;

-- For the game page row: how many posts, how many open polls.
create or replace function public.posts_game_summary(p_igdb_game_id bigint)
returns jsonb
language sql stable security invoker
set search_path = public, pg_temp
as $$
  select case when auth.uid() is null or not public.flag_enabled('posts')
              then jsonb_build_object('count', 0, 'open_polls', 0)
              else jsonb_build_object(
                'count', count(*),
                'open_polls', count(*) filter (where p.poll_closes_at > now())) end
    from public.posts p
   where p.igdb_game_id = p_igdb_game_id
     and p.removed_at is null
     and private.post_visible(p.id)
$$;

-- One post in full, with its replies (oldest first).
create or replace function public.post_get(p_id uuid)
returns jsonb
language plpgsql stable security invoker
set search_path = public, pg_temp
as $$
declare
  v_uid     uuid := auth.uid();
  v_post    jsonb;
  v_replies jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;
  if not public.flag_enabled('posts') then
    return null;
  end if;

  v_post := private.post_item(p_id, true);
  if v_post is null then
    return null;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', r.id,
           'body', r.body,
           'created_at', r.created_at,
           'edited_at', r.edited_at,
           'is_own', r.user_id is not distinct from v_uid,
           'author', private.post_author(r.user_id),
           'reply_to', private.post_author(r.reply_to_user_id)
         ) order by r.created_at, r.id), '[]'::jsonb)
    into v_replies
    from public.post_replies r
   where r.post_id = p_id
     and r.removed_at is null
     and (r.user_id is not distinct from v_uid
          or not private.post_reports_hidden('post_reply', r.id));

  return jsonb_build_object('post', v_post, 'replies', v_replies);
end;
$$;


-- ============================================================
-- 8. XP
-- ============================================================
-- Each catches its own error so XP can never block the write that caused it.

create or replace function private.xp_on_post()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  begin
    perform private.award_xp(new.user_id, 'post', new.id::text, 20, 2);
  exception when others then
    raise warning 'xp_on_post: %', sqlerrm;
  end;
  return new;
end;
$$;

drop trigger if exists xp_on_post on public.posts;
create trigger xp_on_post after insert on public.posts
  for each row execute function private.xp_on_post();

create or replace function private.xp_on_post_reply()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  begin
    perform private.award_xp(new.user_id, 'comment', 'pr:' || new.id, 3, 10);
  exception when others then
    raise warning 'xp_on_post_reply: %', sqlerrm;
  end;
  return new;
end;
$$;

drop trigger if exists xp_on_post_reply on public.post_replies;
create trigger xp_on_post_reply after insert on public.post_replies
  for each row execute function private.xp_on_post_reply();

create or replace function private.xp_on_post_like()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_owner uuid;
begin
  begin
    select p.user_id into v_owner from public.posts p where p.id = new.post_id;
    if v_owner is not null and v_owner <> new.user_id then
      perform private.award_xp(new.user_id, 'heart_given', 'post:' || new.post_id, 1, 10);
      perform private.award_xp(v_owner, 'heart_received',
                               'post:' || new.post_id || ':' || new.user_id, 2, 20);
    end if;
  exception when others then
    raise warning 'xp_on_post_like: %', sqlerrm;
  end;
  return new;
end;
$$;

drop trigger if exists xp_on_post_like on public.post_likes;
create trigger xp_on_post_like after insert on public.post_likes
  for each row execute function private.xp_on_post_like();


-- ============================================================
-- 9. Notifications
-- ============================================================

create or replace function private.post_payload(p_post_id uuid, p_reply_id uuid)
returns jsonb
language sql stable security definer
set search_path = public, pg_temp
as $$
  select jsonb_strip_nulls(jsonb_build_object(
           'post_id', p.id, 'reply_id', p_reply_id,
           'post_title', left(p.title, 100), 'game_title', left(p.game_title, 100)))
    from public.posts p where p.id = p_post_id
$$;

create or replace function private.notify_post_reply()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_owner uuid;
begin
  if new.user_id is null or new.removed_at is not null then
    return new;
  end if;
  select p.user_id into v_owner from public.posts p
   where p.id = new.post_id and p.removed_at is null;

  if v_owner is not null and not private.is_blocked_between(v_owner, new.user_id) then
    perform private.notify(v_owner, new.user_id, 'post_reply', new.post_id::text,
                           private.post_payload(new.post_id, new.id));
  end if;
  if new.reply_to_user_id is not null
     and new.reply_to_user_id is distinct from v_owner
     and not private.is_blocked_between(new.reply_to_user_id, new.user_id) then
    perform private.notify(new.reply_to_user_id, new.user_id, 'post_reply', new.post_id::text,
                           private.post_payload(new.post_id, new.id));
  end if;
  return new;
end;
$$;

drop trigger if exists notify_post_reply on public.post_replies;
create trigger notify_post_reply after insert on public.post_replies
  for each row execute function private.notify_post_reply();

create or replace function private.notify_post_like()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_owner uuid;
begin
  select p.user_id into v_owner from public.posts p
   where p.id = new.post_id and p.removed_at is null;
  if v_owner is null or private.is_blocked_between(v_owner, new.user_id) then
    return new;
  end if;
  perform private.notify(v_owner, new.user_id, 'post_like', new.post_id::text,
                         private.post_payload(new.post_id, null), interval '24 hours');
  return new;
end;
$$;

drop trigger if exists notify_post_like on public.post_likes;
create trigger notify_post_like after insert on public.post_likes
  for each row execute function private.notify_post_like();

-- Same function as 20261022171000, plus the two post types.
create or replace function private.push_enabled(p_user uuid, p_type public.notification_type)
returns boolean
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  p public.user_notification_prefs%rowtype;
  t text := p_type::text;
begin
  select * into p from public.user_notification_prefs where user_id = p_user;

  return case
    when t = 'follow'
      then coalesce(p.push_follows, true)
    when t in ('reaction', 'review_like', 'post_like')
      then coalesce(p.push_likes, true)
    when t in ('comment', 'list_comment', 'mention', 'post_reply')
      then coalesce(p.push_comments_mentions, true)
    when t in ('qa_answer', 'qa_best', 'qa_stuck_answered')
      then coalesce(p.push_qa, true)
    when t = 'friend_started'
      then coalesce(p.push_friends_activity, true)
    when t = 'admin_report'
      then coalesce(p.push_admin, true)
           and exists (select 1 from public.app_flags f
                        where f.key = 'admin' and p_user = any (f.allow_user_ids))
    else true
  end;
end;
$$;


-- ============================================================
-- 10. Reports and moderation
-- ============================================================

alter table public.reports drop constraint if exists reports_content_type_check;
alter table public.reports add constraint reports_content_type_check check (
  content_type in (
    'review', 'comment', 'message', 'profile', 'list', 'question', 'answer',
    'post', 'post_reply'
  )
);

-- Adds the two post branches to the existing moderation functions without
-- retyping them: the live definition is read, the branches are inserted before
-- the CASE's own ELSE, and the result replaces the function. Aborts (and
-- rolls the whole file back) if the function does not have the expected shape.
do $mod$
declare
  v_src  text;
  v_else text := E'\n    else\n';
  v_add  text;
begin
  -- admin_report_target
  v_src := pg_get_functiondef('private.admin_report_target(text,uuid)'::regprocedure);
  if position('when ''post'' then' in v_src) = 0 then
    if (length(v_src) - length(replace(v_src, v_else, ''))) / length(v_else) <> 1 then
      raise exception 'posts_and_polls: private.admin_report_target has an unexpected shape; not patched';
    end if;
    v_add := $b$
    when 'post' then
      select jsonb_build_object(
               'kind', 'post', 'author_id', p.user_id, 'title', p.title,
               'preview', left(p.body, 280),
               'removed', p.removed_at is not null, 'created_at', p.created_at)
        into v from public.posts p where p.id = p_id;

    when 'post_reply' then
      select jsonb_build_object(
               'kind', 'post_reply', 'author_id', r.user_id, 'title', null,
               'preview', left(r.body, 280),
               'removed', r.removed_at is not null, 'created_at', r.created_at)
        into v from public.post_replies r where r.id = p_id;
$b$;
    execute replace(v_src, v_else, v_add || v_else);
  end if;

  -- admin_remove_content
  v_src := pg_get_functiondef('private.admin_remove_content(text,uuid)'::regprocedure);
  if position('when ''post'' then' in v_src) = 0 then
    if (length(v_src) - length(replace(v_src, v_else, ''))) / length(v_else) <> 1 then
      raise exception 'posts_and_polls: private.admin_remove_content has an unexpected shape; not patched';
    end if;
    v_add := $b$
    when 'post' then
      update public.posts set removed_at = now()
       where id = p_id and removed_at is null;
      get diagnostics v_n = row_count;

    when 'post_reply' then
      update public.post_replies set removed_at = now()
       where id = p_id and removed_at is null;
      get diagnostics v_n = row_count;
$b$;
    execute replace(v_src, v_else, v_add || v_else);
  end if;
end
$mod$;


-- ============================================================
-- 11. Function grants
-- ============================================================

revoke all on function public.post_create(bigint, text, text, text, text, boolean, text[], int) from public, anon;
revoke all on function public.post_vote(uuid, uuid)                    from public, anon;
revoke all on function public.pulse_save(text, text, bigint)           from public, anon;
revoke all on function public.pulse_unsave(text, text)                 from public, anon;
revoke all on function public.pulse_save_counts(jsonb)                 from public, anon;
revoke all on function public.posts_pulse(int, timestamptz)            from public, anon;
revoke all on function public.posts_for_game(bigint, int, timestamptz) from public, anon;
revoke all on function public.posts_for_user(uuid, int, timestamptz)   from public, anon;
revoke all on function public.posts_game_summary(bigint)               from public, anon;
revoke all on function public.post_get(uuid)                           from public, anon;

grant execute on function public.post_create(bigint, text, text, text, text, boolean, text[], int) to authenticated;
grant execute on function public.post_vote(uuid, uuid)                    to authenticated;
grant execute on function public.pulse_save(text, text, bigint)           to authenticated;
grant execute on function public.pulse_unsave(text, text)                 to authenticated;
grant execute on function public.pulse_save_counts(jsonb)                 to authenticated;
grant execute on function public.posts_pulse(int, timestamptz)            to authenticated;
grant execute on function public.posts_for_game(bigint, int, timestamptz) to authenticated;
grant execute on function public.posts_for_user(uuid, int, timestamptz)   to authenticated;
grant execute on function public.posts_game_summary(bigint)               to authenticated;
grant execute on function public.post_get(uuid)                           to authenticated;

revoke all on function private.xp_on_post()         from public, anon, authenticated;
revoke all on function private.xp_on_post_reply()   from public, anon, authenticated;
revoke all on function private.xp_on_post_like()    from public, anon, authenticated;
revoke all on function private.notify_post_reply()  from public, anon, authenticated;
revoke all on function private.notify_post_like()   from public, anon, authenticated;
revoke all on function private.post_payload(uuid, uuid) from public, anon, authenticated;


-- ============================================================
-- 12. Self-test (leaves nothing behind)
-- ============================================================
-- Runs as the first non-deleted user, inside a block that always rolls back.
-- Any failed check aborts the whole file.

do $test$
declare
  v_user  uuid;
  v_other uuid;
  v_post  jsonb;
  v_id    uuid;
  v_opt   uuid;
  v_poll  jsonb;
  v_xp    int;
begin
  select u.id into v_user from public.users u
   where u.deleted_at is null order by u.created_at limit 1;
  select u.id into v_other from public.users u
   where u.deleted_at is null and u.id <> v_user order by u.created_at limit 1;
  if v_user is null then
    raise notice 'posts_and_polls self-test skipped: no users';
    return;
  end if;

  begin
    perform set_config('request.jwt.claims', json_build_object('sub', v_user, 'role', 'authenticated')::text, true);
    perform set_config('request.jwt.claim.sub', v_user::text, true);
    select u.xp_total into v_xp from public.users u where u.id = v_user;

    v_post := public.post_create(1942, 'Self test', 'co1wyy', '  Self test post  ',
                                 'Body text here', false, array['One', 'Two', ' '], 3);
    v_id := (v_post ->> 'id')::uuid;
    if v_post ->> 'title' <> 'Self test post' then raise exception 'selftest: title not trimmed'; end if;
    if jsonb_array_length(v_post -> 'poll' -> 'options') <> 2 then raise exception 'selftest: options'; end if;
    if (v_post -> 'poll' ->> 'show_results')::boolean is not true then raise exception 'selftest: author sees results'; end if;
    if (select u.xp_total from public.users u where u.id = v_user) < v_xp then raise exception 'selftest: xp'; end if;

    select (o ->> 'id')::uuid into v_opt
      from jsonb_array_elements(v_post -> 'poll' -> 'options') o where (o ->> 'position')::int = 2;
    v_poll := public.post_vote(v_id, v_opt);
    if (v_poll ->> 'total_votes')::int <> 1 or v_poll ->> 'my_option_id' <> v_opt::text then
      raise exception 'selftest: vote';
    end if;
    v_poll := public.post_vote(v_id, null);
    if (v_poll ->> 'total_votes')::int <> 0 then raise exception 'selftest: unvote'; end if;

    begin
      perform public.post_create(1942, 'Self test', null, 'No text no poll', '', false, null, null);
      raise exception 'selftest: empty post was accepted';
    exception when check_violation then null;
    end;
    begin
      perform public.post_create(1942, 'Self test', null, 'One option', '', false, array['Only'], 1);
      raise exception 'selftest: one-option poll was accepted';
    exception when check_violation then null;
    end;

    insert into public.post_likes (post_id, user_id) values (v_id, v_user);
    insert into public.post_replies (post_id, user_id, body) values (v_id, v_user, ' A reply ');
    perform public.pulse_save('post', v_id::text, 1942);

    v_post := public.post_get(v_id);
    if (v_post -> 'post' ->> 'like_count')::int <> 1
       or (v_post -> 'post' ->> 'reply_count')::int <> 1
       or (v_post -> 'post' ->> 'save_count')::int <> 1
       or v_post -> 'replies' -> 0 ->> 'body' <> 'A reply' then
      raise exception 'selftest: post_get counts %', v_post;
    end if;
    if jsonb_array_length(public.posts_pulse(5, null)) < 1 then raise exception 'selftest: pulse'; end if;
    if (public.posts_game_summary(1942) ->> 'count')::int < 1 then raise exception 'selftest: summary'; end if;
    if (public.pulse_save_counts(jsonb_build_array(jsonb_build_object('type', 'post', 'id', v_id)))
          -> ('post:' || v_id) ->> 'count')::int <> 1 then
      raise exception 'selftest: save counts';
    end if;

    -- A second person does not see results before voting.
    if v_other is not null then
      perform set_config('request.jwt.claims', json_build_object('sub', v_other, 'role', 'authenticated')::text, true);
      perform set_config('request.jwt.claim.sub', v_other::text, true);
      if not private.is_blocked_between(v_user, v_other) then
        v_poll := private.post_poll(v_id);
        if (v_poll ->> 'show_results')::boolean is not false
           or v_poll -> 'options' -> 0 ->> 'votes' is not null then
          raise exception 'selftest: results leaked before voting';
        end if;
      end if;
    end if;

    if private.admin_report_target('post', v_id) ->> 'kind' <> 'post' then
      raise exception 'selftest: admin_report_target';
    end if;
    if private.admin_remove_content('post', v_id) is not true then
      raise exception 'selftest: admin_remove_content';
    end if;

    raise exception '__posts_selftest_rollback__';
  exception when others then
    if sqlerrm <> '__posts_selftest_rollback__' then
      raise;
    end if;
  end;

  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  raise notice 'posts_and_polls self-test passed';
end
$test$;

notify pgrst, 'reload schema';

commit;

-- Last grid: what was created.
select 'posts_and_polls installed' as status,
       (select count(*) from pg_policies where schemaname = 'public'
          and tablename in ('posts', 'post_poll_options', 'post_poll_votes',
                            'post_replies', 'post_likes', 'pulse_saves')) as policies,
       (select enabled from public.app_flags where key = 'posts') as posts_enabled;
