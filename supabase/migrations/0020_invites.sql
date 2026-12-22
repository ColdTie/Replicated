-- Joining by invite link (docs/plan-metanoia.md step 2, Steve 2026-12-22): a Vessel held asleep is given by a one-time
-- link; the new person signs in with their own email and the Vessel becomes their login's. One login, one Vessel.

-- each profile belongs to one login; the logins so far have one profile in a galaxy of their own
alter table public.profiles add column user_id uuid unique references auth.users(id) on delete set null;
update public.profiles p set user_id = m.user_id
from public.galaxy_members m
where m.galaxy_id = p.galaxy_id
  and (select count(*) from public.profiles x where x.galaxy_id = p.galaxy_id) = 1
  and (select count(*) from public.galaxy_members x where x.galaxy_id = p.galaxy_id) = 1;
create unique index replicants_one_per_profile on public.replicants(profile_id) where profile_id is not null;

create table public.invites (
  code text primary key,
  galaxy_id uuid not null references public.galaxies(id) on delete cascade,
  replicant_id uuid not null references public.replicants(id) on delete cascade,
  made_by uuid references public.replicants(id) on delete set null,
  created_at timestamptz not null default now(),
  used_at timestamptz,
  used_by uuid references auth.users(id) on delete set null
);
create index invites_galaxy_idx on public.invites(galaxy_id);
create index invites_made_by_idx on public.invites(made_by);
create index invites_used_by_idx on public.invites(used_by);
create index invites_replicant_idx on public.invites(replicant_id);
create unique index invites_one_open on public.invites(replicant_id) where used_at is null;
-- nobody reads or writes the table itself: only the functions below
alter table public.invites enable row level security;
revoke all on public.invites from anon, authenticated;

create or replace function private.owns_profile(pid uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles p where p.id = pid and p.user_id = (select auth.uid()));
$$;
revoke execute on function private.owns_profile(uuid) from public, anon;
grant execute on function private.owns_profile(uuid) to authenticated;

-- a player's profile and Vessel are changed only by its login; copies stay everyone's; everyone still reads everything
drop policy "members insert" on public.profiles;
drop policy "members delete" on public.profiles;
drop policy "members update" on public.profiles;
create policy "own profile update" on public.profiles for update to authenticated
  using (user_id = (select auth.uid()) and private.is_galaxy_member(galaxy_id))
  with check (user_id = (select auth.uid()) and private.is_galaxy_member(galaxy_id));

drop policy "members insert" on public.replicants;
drop policy "members update" on public.replicants;
drop policy "members delete" on public.replicants;
create policy "copies or own insert" on public.replicants for insert to authenticated
  with check (private.is_galaxy_member(galaxy_id) and (profile_id is null or private.owns_profile(profile_id)));
create policy "copies or own update" on public.replicants for update to authenticated
  using (private.is_galaxy_member(galaxy_id) and (profile_id is null or private.owns_profile(profile_id)))
  with check (private.is_galaxy_member(galaxy_id) and (profile_id is null or private.owns_profile(profile_id)));
create policy "copies or own delete" on public.replicants for delete to authenticated
  using (private.is_galaxy_member(galaxy_id) and (profile_id is null or private.owns_profile(profile_id)));

-- a login's galaxy, or null: no new galaxies, a Vessel has to be handed over first
create or replace function public.ensure_family_galaxy()
returns uuid language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  return (select m.galaxy_id from public.galaxy_members m where m.user_id = auth.uid() order by m.created_at limit 1);
end;
$$;

-- GIVE: a one-time code for a Vessel held asleep; an open one for it is replaced
create or replace function public.make_invite(p_vessel uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare v public.replicants; me uuid; c text;
begin
  select * into v from public.replicants r where r.id = p_vessel for update;
  if v.id is null or not private.is_galaxy_member(v.galaxy_id) then raise exception 'no such Vessel'; end if;
  if v.profile_id is not null or coalesce(v.traits->>'held', '') <> 'true' then raise exception 'that Vessel is not held asleep'; end if;
  select r.id into me from public.replicants r join public.profiles p on p.id = r.profile_id
    where p.user_id = auth.uid() and p.galaxy_id = v.galaxy_id;
  if me is null then raise exception 'only a player can give a Vessel'; end if;
  delete from public.invites i where i.replicant_id = v.id and i.used_at is null;
  c := translate(encode(extensions.gen_random_bytes(18), 'base64'), '+/', '-_');
  insert into public.invites (code, galaxy_id, replicant_id, made_by) values (c, v.galaxy_id, v.id, me);
  return c;
end;
$$;

-- TAKE BACK
create or replace function public.cancel_invite(p_vessel uuid)
returns void language sql security definer set search_path = '' as $$
  delete from public.invites i where i.replicant_id = p_vessel and i.used_at is null and private.is_galaxy_member(i.galaxy_id);
$$;

-- the open codes of the caller's galaxy, by Vessel (the journal shows a link until it is used)
create or replace function public.open_invites()
returns table (replicant_id uuid, code text) language sql stable security definer set search_path = '' as $$
  select i.replicant_id, i.code from public.invites i where i.used_at is null and private.is_galaxy_member(i.galaxy_id);
$$;

-- what the landing screen shows, before sign-in: whether the code is open, the Vessel's look and its maker's name
create or replace function public.peek_invite(p_code text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce((
    select jsonb_build_object('open', true, 'name', r.name, 'maker', m.name, 'model', r.model,
      'traits', jsonb_strip_nulls(jsonb_build_object('body', r.traits->'body', 'feature', r.traits->'feature', 'gear', r.traits->'gear', 'trail', r.traits->'trail')))
    from public.invites i join public.replicants r on r.id = i.replicant_id left join public.replicants m on m.id = i.made_by
    where i.code = p_code and i.used_at is null and r.profile_id is null
  ), '{"open": false}'::jsonb);
$$;

-- the signed-in login takes the Vessel: once, and only a login without one
create or replace function public.redeem_invite(p_code text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); i public.invites; v public.replicants; pid uuid;
begin
  if uid is null then raise exception 'not signed in'; end if;
  select * into i from public.invites x where x.code = p_code for update;
  if i.code is null then raise exception 'invite closed'; end if;
  if i.used_at is not null then
    -- the same person opening their link again
    if i.used_by = uid then return i.galaxy_id; end if;
    raise exception 'invite closed';
  end if;
  if exists (select 1 from public.profiles p where p.user_id = uid)
    or exists (select 1 from public.galaxy_members m where m.user_id = uid and m.galaxy_id <> i.galaxy_id) then
    raise exception 'already has a Vessel';
  end if;
  select * into v from public.replicants r where r.id = i.replicant_id for update;
  if v.profile_id is not null or coalesce(v.traits->>'held', '') <> 'true' then raise exception 'invite closed'; end if;
  insert into public.galaxy_members (galaxy_id, user_id) values (i.galaxy_id, uid) on conflict do nothing;
  insert into public.profiles (galaxy_id, user_id, name, feature_color, sort)
    values (i.galaxy_id, uid, left(v.name, 24), coalesce((v.traits->>'feature')::numeric::smallint, 10),
      (select count(*) from public.profiles p where p.galaxy_id = i.galaxy_id))
    returning id into pid;
  update public.replicants set profile_id = pid, status = 'active', updated_at = now(),
    traits = traits || jsonb_build_object('held', false, 'awake', false, 'unnamed', true, 'handedBy', coalesce(i.made_by, v.parent_id, v.id))
    where id = v.id;
  update public.invites set used_at = now(), used_by = uid where code = i.code;
  return i.galaxy_id;
end;
$$;

revoke execute on function public.make_invite(uuid), public.cancel_invite(uuid), public.open_invites(), public.redeem_invite(text), public.peek_invite(text) from public, anon;
grant execute on function public.make_invite(uuid), public.cancel_invite(uuid), public.open_invites(), public.redeem_invite(text) to authenticated;
grant execute on function public.peek_invite(text) to anon, authenticated;
