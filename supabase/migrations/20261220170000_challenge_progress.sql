begin;

do $fix$
declare
  v_src text := pg_get_functiondef('private.challenge_item(uuid,boolean)'::regprocedure);
  v_old text := '''hours_played'', t.hours_played,';
begin
  if position('progress_override' in v_src) > 0 then
    raise notice 'already applied';
  elsif (length(v_src) - length(replace(v_src, v_old, ''))) / length(v_old) <> 1 then
    raise exception 'challenge_item has an unexpected shape; nothing changed';
  else
    execute replace(v_src, v_old, v_old || E'\n           ''progress_override'', t.progress_override,');
  end if;
end
$fix$;

notify pgrst, 'reload schema';

commit;

select 'game club rows now carry the progress you set' as status,
       position('progress_override' in pg_get_functiondef('private.challenge_item(uuid,boolean)'::regprocedure)) > 0 as applied;
