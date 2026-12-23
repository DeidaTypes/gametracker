-- "What counted" is visible to anyone who can view the challenge.
--
-- Until now the list of what each player finished (the games, achievements
-- or +1s behind the scores) was returned to the challenge's own players
-- only, so a visitor opened a challenge and saw scores with nothing under
-- them. This returns it to every viewer the challenge is visible to.
--
-- Unchanged: entries from an account the viewer has blocked (or been
-- blocked by) are still left out; the list of pending invites is still
-- for players and the creator only; joining, the Pulse and RLS are untouched.
--
-- MANUAL RUN in the Supabase SQL Editor. One transaction, safe to run twice.
-- Run 20261223200000_challenges_public_view.sql first.

begin;

do $fix$
declare
  v_src text := pg_get_functiondef('private.challenge_item(uuid,boolean)'::regprocedure);
  v_old text := 'if p_full and v_member then';
  v_new text := 'if p_full then  -- what counted: every viewer';
begin
  if position('challenge_can_view' in v_src) = 0 then
    raise exception 'run 20261223200000_challenges_public_view.sql first; nothing changed';
  elsif position(v_new in v_src) > 0 then
    raise notice 'already applied';
  elsif (length(v_src) - length(replace(v_src, v_old, ''))) / length(v_old) <> 1 then
    raise exception 'challenge_item has an unexpected shape; nothing changed';
  else
    execute replace(v_src, v_old, v_new);
  end if;
end
$fix$;

notify pgrst, 'reload schema';

commit;

select 'what counted is visible to every viewer' as status,
       position('what counted: every viewer' in pg_get_functiondef('private.challenge_item(uuid,boolean)'::regprocedure)) > 0 as applied,
       position('if p_full and (v_member or c.creator_id = v_uid) then' in pg_get_functiondef('private.challenge_item(uuid,boolean)'::regprocedure)) > 0 as invites_still_private;
