begin;

do $fix$
declare
  v_src text := pg_get_functiondef('private.challenge_item(uuid,boolean)'::regprocedure);
  v_old text := 'limit 40';
begin
  if position('limit 300' in v_src) > 0 then
    raise notice 'already applied';
  elsif (length(v_src) - length(replace(v_src, v_old, ''))) / length(v_old) <> 1 then
    raise exception 'challenge_item has an unexpected shape; nothing changed';
  else
    execute replace(v_src, v_old, 'limit 300');
  end if;
end
$fix$;

notify pgrst, 'reload schema';

commit;

select 'what counted now returns up to 300 rows' as status,
       position('limit 300' in pg_get_functiondef('private.challenge_item(uuid,boolean)'::regprocedure)) > 0 as applied;
