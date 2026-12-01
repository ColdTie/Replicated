-- What the Vessels see (Steve 2026-12-01: "We should give them the ability to see. Just like how i see them."):
-- before each day run a GitHub Actions job (.github/workflows/views.yml, tools/take-views.mjs) draws every world a
-- Vessel lives on with the game itself, from its save, at the hour the day begins, and keeps the latest picture here,
-- one per world and kind ('world': the view over its square). The mind function shows it to each Vessel there at the
-- start of its day. Members read their galaxy's pictures; only the service key writes.
create table public.world_views (
  galaxy_id uuid not null references public.galaxies(id) on delete cascade,
  star_id text not null,
  planet_index integer not null,
  kind text not null default 'world' check (kind in ('world')),
  png text not null check (length(png) < 1500000),
  width integer not null,
  height integer not null,
  hour numeric not null,
  taken_at timestamptz not null default now(),
  primary key (galaxy_id, star_id, planet_index, kind)
);
alter table public.world_views enable row level security;
revoke all on public.world_views from anon;
revoke insert, update, delete on public.world_views from authenticated;
grant select on public.world_views to authenticated;
create policy "members read views" on public.world_views for select to authenticated using (private.is_galaxy_member(galaxy_id));
