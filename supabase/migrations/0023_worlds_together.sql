-- Seeing each other (docs/plan-metanoia.md step 5). Two parts, no table changes.

-- 1. A live channel for every world, 'world:<galaxy id>:<star>:<planet>', beside the galaxy's own (0022): where the
--    players on it stand and what their games tell each other. Only members of that galaxy may listen or send.
create or replace function private.in_channel(p_topic text)
returns boolean language sql stable security definer set search_path = '' as $$
  select case
    when p_topic ~ '^galaxy:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then private.is_galaxy_member(substr(p_topic, 8)::uuid)
    when p_topic ~ '^world:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}:[a-z0-9-]{1,80}:[0-9]{1,3}$' then private.is_galaxy_member(substr(p_topic, 7, 36)::uuid)
    else false end;
$$;

-- 2. Two players on one world save only what each changed (src/core/merge.ts has the same rules; tools/check-merge.mjs
--    runs both over the same cases). apply_planet_delta stays for games opened before this.
create or replace function private.merge_id(e jsonb)
returns text language sql immutable set search_path = '' as $$
  select case when jsonb_typeof(e->'id') = 'string' then e->>'id' else concat(e->>'type', '@', e->>'x', ',', e->>'y') end;
$$;

create or replace function private.merge_patch(cur jsonb, p jsonb)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare
  res jsonb;
  k text;
  q jsonb;
  pair jsonb;
  at int;
begin
  if p ? 'v' then return p->'v'; end if;
  if p ? 'n' then
    return to_jsonb(trim_scale(greatest(0, round(case when jsonb_typeof(cur) = 'number' then (cur #>> '{}')::numeric else 0 end + (p->>'n')::numeric, 4))));
  end if;
  if p ? 'u' then
    res := case when jsonb_typeof(cur) = 'array' then cur else '[]'::jsonb end;
    for q in select value from jsonb_array_elements(p->'u') loop
      if not exists (select 1 from jsonb_array_elements(res) e where e.value = q) then res := res || jsonb_build_array(q); end if;
    end loop;
    return res;
  end if;
  if p ? 'i' then
    res := case when jsonb_typeof(cur) = 'array' then cur else '[]'::jsonb end;
    if p ? 'x' then
      select coalesce(jsonb_agg(e.value order by e.ordinality), '[]'::jsonb) into res
      from jsonb_array_elements(res) with ordinality e where not (p->'x') ? private.merge_id(e.value);
    end if;
    for pair in select value from jsonb_array_elements(p->'i') loop
      q := pair->1;
      select (e.ordinality - 1)::int into at from jsonb_array_elements(res) with ordinality e
      where private.merge_id(e.value) = pair->>0 order by e.ordinality limit 1;
      if at is not null then res := jsonb_set(res, array[at::text], private.merge_patch(res->at, q));
      elsif q ? 'v' then res := res || jsonb_build_array(q->'v');
      end if;
    end loop;
    return res;
  end if;
  res := case when jsonb_typeof(cur) = 'object' then cur else '{}'::jsonb end;
  if p ? 'd' then res := res - array(select jsonb_array_elements_text(p->'d')); end if;
  for k, q in select key, value from jsonb_each(p->'o') loop
    res := res || jsonb_build_object(k, private.merge_patch(res->k, q));
  end loop;
  return res;
end;
$$;

-- One save: the Ember difference and the patch, applied to the row as it stands. p_op names the save: the last few are
-- kept in data.ops, so one sent again because its answer was lost is not applied twice.
create or replace function public.merge_planet_state(
  p_galaxy uuid, p_star text, p_index smallint, p_op text, p_embers int, p_patch jsonb
)
returns setof public.planet_states
language plpgsql
security invoker
set search_path = ''
as $$
declare
  cur public.planet_states;
  ops jsonb;
begin
  select * into cur from public.planet_states s
  where s.galaxy_id = p_galaxy and s.star_id = p_star and s.planet_index = p_index for update;
  if not found then return; end if;
  ops := coalesce(cur.data->'ops', '[]'::jsonb);
  if ops ? p_op then return next cur; return; end if;
  ops := ops || to_jsonb(p_op);
  if jsonb_array_length(ops) > 20 then ops := ops - 0; end if;
  return query update public.planet_states s
  set embers = greatest(0, s.embers + p_embers),
      data = private.merge_patch(s.data, p_patch) || jsonb_build_object('ops', ops),
      updated_at = now()
  where s.galaxy_id = p_galaxy and s.star_id = p_star and s.planet_index = p_index
  returning s.*;
end;
$$;

revoke execute on function private.merge_id(jsonb), private.merge_patch(jsonb, jsonb) from public, anon;
grant execute on function private.merge_id(jsonb), private.merge_patch(jsonb, jsonb) to authenticated;
revoke execute on function public.merge_planet_state(uuid, text, smallint, text, int, jsonb) from public, anon;
grant execute on function public.merge_planet_state(uuid, text, smallint, text, int, jsonb) to authenticated;
