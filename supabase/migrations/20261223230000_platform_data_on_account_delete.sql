-- Deleting an account also deletes its linked gaming accounts.
--
-- Why: delete-account soft-deletes the users row (sets deleted_at), so no
-- foreign key cascade fires, and the function's own table list predates
-- platform linking. A deleted account kept its Steam / Xbox / PlayStation
-- link and everything synced from it, and the platform account stayed taken.
-- The privacy policy says deletion removes them; this makes it true.
--
-- Also: disconnect_platform left that platform's row in platform_stats. It is
-- synced data, so Disconnect now removes it too.
--
-- Unchanged: shared tables that hold no user data (platform_achievement_defs,
-- platform_game_map, platform_service_tokens), and what a player made
-- themselves (pins, notes, collections, goals) when they only disconnect.
--
-- MANUAL RUN in the Supabase SQL Editor. One transaction, safe to run twice.

begin;

do $pre$
declare
  t text;
begin
  foreach t in array array[
    'platform_accounts', 'platform_collection_items', 'platform_collections',
    'platform_credentials', 'platform_game_prefs', 'platform_link_states',
    'platform_notes', 'platform_page_prefs', 'platform_saved_views',
    'platform_settings', 'platform_showcase', 'platform_stats',
    'platform_sync_queue', 'platform_titles', 'platform_tracked',
    'platform_unlocks', 'activity_events'
  ] loop
    if to_regclass('public.' || t) is null then
      raise exception 'table public.% not found; nothing changed', t;
    end if;
  end loop;
end
$pre$;

create or replace function private.purge_platform_data(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_user_id is null then
    return;
  end if;
  -- Stop any sync first, then remove what it wrote.
  delete from public.platform_sync_queue   where user_id = p_user_id;
  delete from public.platform_link_states  where user_id = p_user_id;
  delete from public.platform_credentials  where user_id = p_user_id;
  delete from public.platform_collection_items i
   using public.platform_collections c
   where c.id = i.collection_id and c.user_id = p_user_id;
  delete from public.platform_collections  where user_id = p_user_id;
  delete from public.platform_showcase     where user_id = p_user_id;
  delete from public.platform_tracked      where user_id = p_user_id;
  delete from public.platform_notes        where user_id = p_user_id;
  delete from public.platform_game_prefs   where user_id = p_user_id;
  delete from public.platform_page_prefs   where user_id = p_user_id;
  delete from public.platform_saved_views  where user_id = p_user_id;
  delete from public.platform_settings     where user_id = p_user_id;
  delete from public.platform_stats        where user_id = p_user_id;
  delete from public.platform_unlocks      where user_id = p_user_id;
  delete from public.platform_titles       where user_id = p_user_id;
  delete from public.platform_accounts     where user_id = p_user_id;
  delete from public.activity_events
   where actor_user_id = p_user_id and type::text = 'achieved';
end;
$$;

revoke all on function private.purge_platform_data(uuid) from public, anon, authenticated;

create or replace function private.clear_platform_data_on_account_delete()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform private.purge_platform_data(new.id);
  return new;
end;
$$;

revoke all on function private.clear_platform_data_on_account_delete() from public, anon, authenticated;

drop trigger if exists users_clear_platform_data_on_delete on public.users;
create trigger users_clear_platform_data_on_delete
  after update of deleted_at on public.users
  for each row
  when (old.deleted_at is null and new.deleted_at is not null)
  execute function private.clear_platform_data_on_account_delete();

-- Disconnect: also remove the platform's synced stats.
do $disc$
declare
  v_src text := pg_get_functiondef('public.disconnect_platform(text)'::regprocedure);
  v_old text := 'delete from public.platform_titles';
  v_new text := E'delete from public.platform_stats\n   where user_id = v_uid and provider = p_provider;\n  delete from public.platform_titles';
begin
  if position('delete from public.platform_stats' in v_src) > 0 then
    raise notice 'disconnect_platform: already applied';
  elsif (length(v_src) - length(replace(v_src, v_old, ''))) / length(v_old) <> 1 then
    raise exception 'disconnect_platform has an unexpected shape; nothing changed';
  else
    execute replace(v_src, v_old, v_new);
  end if;
end
$disc$;

-- Accounts deleted before today.
select count(private.purge_platform_data(u.id)::text) as accounts_cleaned
  from public.users u where u.deleted_at is not null;

-- Stats left behind by earlier disconnects.
delete from public.platform_stats s
 where not exists (select 1 from public.platform_accounts a
                    where a.user_id = s.user_id and a.provider = s.provider);

commit;

select 'linked accounts are removed with the account' as status,
       exists (select 1 from pg_trigger
                where tgname = 'users_clear_platform_data_on_delete'
                  and tgenabled <> 'D') as trigger_on,
       position('platform_stats' in pg_get_functiondef('public.disconnect_platform(text)'::regprocedure)) > 0 as disconnect_fixed,
       (select count(*) from public.platform_accounts a
          join public.users u on u.id = a.user_id
         where u.deleted_at is not null) as links_on_deleted_accounts;
