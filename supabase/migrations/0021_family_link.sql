-- One secret family link in place of invites and logins of one's own (Steve, 2026-12-22: "we dont need [passwords]
-- yet. Lets make it so anyone can log in to anyone elses", "Build family link"). A device that opens the link signs in
-- without an account (Supabase anonymous sign-in) and joins the galaxy; every member can play every Vessel. Without
-- the link a sign-in still sees and changes nothing.

-- the invites of 0020 (never published, none made)
drop function public.make_invite(uuid), public.cancel_invite(uuid), public.open_invites(), public.peek_invite(text), public.redeem_invite(text);
drop table public.invites;

-- every member plays every Vessel again; profiles are made only by wake_held
drop policy "own profile update" on public.profiles;
create policy "members update" on public.profiles for update to authenticated
  using (private.is_galaxy_member(galaxy_id)) with check (private.is_galaxy_member(galaxy_id));
drop policy "copies or own insert" on public.replicants;
drop policy "copies or own update" on public.replicants;
drop policy "copies or own delete" on public.replicants;
create policy "members insert" on public.replicants for insert to authenticated
  with check (private.is_galaxy_member(galaxy_id));
create policy "members update" on public.replicants for update to authenticated
  using (private.is_galaxy_member(galaxy_id)) with check (private.is_galaxy_member(galaxy_id));
drop function private.owns_profile(uuid);
alter table public.profiles drop column user_id;

create table public.family_links (
  galaxy_id uuid primary key references public.galaxies(id) on delete cascade,
  code text not null unique,
  created_at timestamptz not null default now()
);
-- nobody reads or writes the table itself: only the functions below
alter table public.family_links enable row level security;
revoke all on public.family_links from anon, authenticated;

create or replace function private.new_family_code()
returns text language sql volatile set search_path = '' as $$
  select translate(encode(extensions.gen_random_bytes(18), 'base64'), '+/', '-_');
$$;
revoke execute on function private.new_family_code() from public, anon, authenticated;
insert into public.family_links (galaxy_id, code) select id, private.new_family_code() from public.galaxies;

-- the link's code, for a member (the journal shows it)
create or replace function public.family_link()
returns text language sql stable security definer set search_path = '' as $$
  select l.code from public.family_links l where private.is_galaxy_member(l.galaxy_id) limit 1;
$$;

-- a signed-in device with the code becomes a member
create or replace function public.join_family(p_code text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare g uuid;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  select l.galaxy_id into g from public.family_links l where l.code = p_code;
  if g is null then raise exception 'link closed'; end if;
  insert into public.galaxy_members (galaxy_id, user_id) values (g, auth.uid()) on conflict do nothing;
  return g;
end;
$$;

-- a Vessel held asleep is woken by whoever picks its card: once
create or replace function public.wake_held(p_vessel uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v public.replicants; p public.profiles;
begin
  select * into v from public.replicants r where r.id = p_vessel for update;
  if v.id is null or not private.is_galaxy_member(v.galaxy_id) then raise exception 'no such Vessel'; end if;
  if v.profile_id is not null or coalesce(v.traits->>'held', '') <> 'true' then raise exception 'not held asleep'; end if;
  insert into public.profiles (galaxy_id, name, feature_color, sort)
    values (v.galaxy_id, left(v.name, 24), coalesce((v.traits->>'feature')::numeric::smallint, 10),
      (select count(*) from public.profiles x where x.galaxy_id = v.galaxy_id))
    returning * into p;
  update public.replicants set profile_id = p.id, status = 'active', updated_at = now(),
    traits = traits || jsonb_build_object('held', false, 'awake', false, 'unnamed', true, 'handedBy', coalesce(v.parent_id, v.id))
    where id = v.id;
  return jsonb_build_object('id', p.id, 'name', p.name, 'kid_mode', p.kid_mode, 'feature_color', p.feature_color, 'sort', p.sort);
end;
$$;

-- if the link gets out (run by hand: select private.replace_family_link('<galaxy>')): a new code, and every device that
-- joined without an account has to open the new link
create or replace function private.replace_family_link(g uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare c text := private.new_family_code();
begin
  update public.family_links set code = c, created_at = now() where galaxy_id = g;
  delete from public.galaxy_members m using auth.users u where m.galaxy_id = g and u.id = m.user_id and u.is_anonymous;
  return c;
end;
$$;
revoke execute on function private.replace_family_link(uuid) from public, anon, authenticated;

revoke execute on function public.family_link(), public.join_family(text), public.wake_held(uuid) from public, anon;
grant execute on function public.family_link(), public.join_family(text), public.wake_held(uuid) to authenticated;
