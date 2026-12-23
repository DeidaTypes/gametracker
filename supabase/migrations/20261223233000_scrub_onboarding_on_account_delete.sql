-- Deleting an account also clears the onboarding answers left on the profile:
-- platforms played, the decade they started gaming, and the game on Home.
-- MANUAL RUN in the Supabase SQL Editor. Safe to run twice.

begin;

create or replace function private.scrub_onboarding_on_account_delete()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  new.platforms := '{}';
  new.gaming_since := null;
  new.home_now_playing_game_id := null;
  return new;
end;
$$;

revoke all on function private.scrub_onboarding_on_account_delete() from public, anon, authenticated;

drop trigger if exists users_scrub_onboarding_on_delete on public.users;
create trigger users_scrub_onboarding_on_delete
  before update of deleted_at on public.users
  for each row
  when (old.deleted_at is null and new.deleted_at is not null)
  execute function private.scrub_onboarding_on_account_delete();

-- Accounts deleted before today.
update public.users
   set platforms = '{}', gaming_since = null, home_now_playing_game_id = null
 where deleted_at is not null
   and (platforms <> '{}' or gaming_since is not null or home_now_playing_game_id is not null);

commit;

select 'onboarding answers are cleared with the account' as status,
       exists (select 1 from pg_trigger
                where tgname = 'users_scrub_onboarding_on_delete' and tgenabled <> 'D') as trigger_on,
       (select count(*) from public.users
         where deleted_at is not null
           and (platforms <> '{}' or gaming_since is not null or home_now_playing_game_id is not null)) as left_over;
