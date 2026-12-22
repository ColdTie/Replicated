-- Linda and Freya's old galaxy (2 profiles, 1 planet, no Vessels) is backed up and removed (Steve, 2026-12-22); they
-- join by invite link. Refuses if anything else is in it. The login itself stays and waits for a link.
do $$
declare g uuid := '8cd549db-f5fe-4c12-abbb-192dcffa997e'; t text; n int;
begin
  if (select count(*) from public.replicants where galaxy_id = g) > 0
    or (select array_agg(name order by name) from public.profiles where galaxy_id = g) is distinct from array['Freya', 'Linda']
    or (select count(*) from public.planet_states where galaxy_id = g) <> 1 then
    raise exception 'the old galaxy is not what was agreed: nothing removed';
  end if;
  create schema if not exists backup_20261222;
  revoke all on schema backup_20261222 from public, anon, authenticated;
  execute format('create table backup_20261222.galaxies as select * from public.galaxies where id = %L', g);
  execute 'alter table backup_20261222.galaxies enable row level security';
  for t in select c.table_name from information_schema.columns c join information_schema.tables b using (table_schema, table_name)
    where c.table_schema = 'public' and c.column_name = 'galaxy_id' and b.table_type = 'BASE TABLE' loop
    execute format('create table backup_20261222.%I as select * from public.%I where galaxy_id = %L', t, t, g);
    execute format('alter table backup_20261222.%I enable row level security', t);
  end loop;
  delete from public.galaxies where id = g;
end $$;
