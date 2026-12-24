-- The galaxy's live channel (docs/plan-metanoia.md step 4): who is playing now, and a word that a chat message was
-- sent (the message itself stays in public.messages and is read from there). The channel is private: its name is
-- 'galaxy:<id>', and only a member of that galaxy may listen on it or send. No table changes.
create or replace function private.in_channel(p_topic text)
returns boolean language sql stable security definer set search_path = '' as $$
  select case when p_topic ~ '^galaxy:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    then private.is_galaxy_member(substr(p_topic, 8)::uuid) else false end;
$$;
revoke execute on function private.in_channel(text) from public, anon;
grant execute on function private.in_channel(text) to authenticated;

create policy "members listen" on realtime.messages for select to authenticated
  using (extension in ('broadcast', 'presence') and private.in_channel((select realtime.topic())));
create policy "members send" on realtime.messages for insert to authenticated
  with check (extension in ('broadcast', 'presence') and private.in_channel((select realtime.topic())));
