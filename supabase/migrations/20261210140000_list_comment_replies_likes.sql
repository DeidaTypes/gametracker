-- Checkpoint: replies and likes on list comments.
-- Run once in the Supabase SQL Editor. Safe to run again.
begin;

-- 1. Replies: one level, same list.
alter table public.list_comments
  add column if not exists parent_comment_id uuid
  references public.list_comments(id) on delete cascade;

create index if not exists list_comments_parent_idx
  on public.list_comments (parent_comment_id)
  where parent_comment_id is not null;

create or replace function private.list_comment_parent_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  parent record;
begin
  if tg_op = 'UPDATE' then
    if new.parent_comment_id is distinct from old.parent_comment_id then
      raise exception 'A comment cannot be moved to another thread'
        using errcode = '23514';
    end if;
    return new;
  end if;

  if new.parent_comment_id is null then
    return new;
  end if;

  select lc.list_id, lc.parent_comment_id, lc.removed_at
    into parent
    from list_comments lc
   where lc.id = new.parent_comment_id;

  if not found or parent.removed_at is not null then
    raise exception 'That comment is no longer available' using errcode = '23514';
  end if;
  if parent.list_id <> new.list_id then
    raise exception 'A reply must be on the same list' using errcode = '23514';
  end if;
  if parent.parent_comment_id is not null then
    raise exception 'Replies go one level deep' using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists list_comment_parent_guard on public.list_comments;
create trigger list_comment_parent_guard
  before insert or update on public.list_comments
  for each row execute function private.list_comment_parent_guard();

-- 2. Likes: same shape and rules as comment_likes.
create or replace function private.list_comment_author(p_comment_id uuid)
returns uuid
language sql
stable
security definer
set search_path to 'public'
as $$ select lc.user_id from list_comments lc where lc.id = p_comment_id; $$;

revoke all on function private.list_comment_author(uuid) from public, anon;
grant execute on function private.list_comment_author(uuid) to authenticated;

create table if not exists public.list_comment_likes (
  id uuid primary key default gen_random_uuid(),
  comment_id uuid not null references public.list_comments(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint list_comment_likes_comment_id_user_id_key unique (comment_id, user_id)
);

create index if not exists idx_list_comment_likes_comment
  on public.list_comment_likes (comment_id);

alter table public.list_comment_likes enable row level security;

revoke all on public.list_comment_likes from public, anon, authenticated;
grant select, insert, delete on public.list_comment_likes to authenticated;

drop policy if exists list_comment_likes_select_visible on public.list_comment_likes;
create policy list_comment_likes_select_visible on public.list_comment_likes
  for select to authenticated
  using (auth.uid() = user_id or not private.is_blocked_between(auth.uid(), user_id));

-- You can only like a comment you are able to see (the subquery runs under
-- list_comments' own row rules), and never across a block.
drop policy if exists list_comment_likes_insert_own on public.list_comment_likes;
create policy list_comment_likes_insert_own on public.list_comment_likes
  for insert to authenticated
  with check (
    auth.uid() = user_id
    and exists (
      select 1 from public.list_comments lc
       where lc.id = comment_id and lc.removed_at is null
    )
    and not private.is_blocked_between(auth.uid(), private.list_comment_author(comment_id))
  );

drop policy if exists list_comment_likes_delete_own on public.list_comment_likes;
create policy list_comment_likes_delete_own on public.list_comment_likes
  for delete to authenticated
  using (auth.uid() = user_id);

notify pgrst, 'reload schema';

commit;

-- Check: expect  t | t | t | 3
select
  exists (select 1 from information_schema.columns
           where table_schema = 'public' and table_name = 'list_comments'
             and column_name = 'parent_comment_id') as reply_column,
  exists (select 1 from pg_trigger
           where tgname = 'list_comment_parent_guard' and not tgisinternal) as reply_guard,
  (select relrowsecurity from pg_class
    where oid = 'public.list_comment_likes'::regclass) as likes_rls,
  (select count(*) from pg_policies
    where schemaname = 'public' and tablename = 'list_comment_likes') as likes_policies;
