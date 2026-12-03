create table public.member_presence (
  user_id uuid primary key references public.profiles(id),
  active_until timestamptz not null
);
create table public.conversation_typing (
  conversation_id uuid not null references public.conversations(id),
  user_id uuid not null references public.profiles(id),
  parent_id uuid,
  active_until timestamptz not null,
  primary key(conversation_id,user_id),
  foreign key(parent_id,conversation_id) references public.messages(id,conversation_id)
);
create table public.membership_signals (
  user_id uuid primary key references public.profiles(id),
  membership text not null check (membership in ('admin','member','disabled'))
);
insert into public.membership_signals select id,case when disabled_at is null then role else 'disabled' end from private.accounts;

alter table public.member_presence enable row level security;
alter table public.conversation_typing enable row level security;
alter table public.membership_signals enable row level security;
revoke all on public.member_presence,public.conversation_typing,public.membership_signals from public,anon,authenticated;
grant select on public.member_presence,public.conversation_typing,public.membership_signals to authenticated;
create policy presence_read on public.member_presence for select to authenticated using ((select private.active()));
create policy typing_read on public.conversation_typing for select to authenticated using (private.in_conversation(conversation_id));
create policy membership_signals_read on public.membership_signals for select to authenticated using (user_id=(select auth.uid()));

create function private.publish_membership() returns trigger language plpgsql security definer set search_path='' as $$
begin
  insert into public.membership_signals values(new.id,case when new.disabled_at is null then new.role else 'disabled' end)
    on conflict(user_id) do update set membership=excluded.membership;
  if new.disabled_at is not null then update public.member_presence set active_until=now() where user_id=new.id; end if;
  return new;
end $$;
revoke all on function private.publish_membership() from public,anon,authenticated;
create trigger jewgle_membership_changed after insert or update of role,disabled_at on private.accounts
  for each row execute function private.publish_membership();

create function public.heartbeat() returns void language plpgsql security definer set search_path='' as $$
begin
  if not private.active() then return; end if;
  insert into public.member_presence values(auth.uid(),now()+interval '70 seconds')
    on conflict(user_id) do update set active_until=excluded.active_until
      where public.member_presence.active_until<now()+interval '35 seconds';
  perform public.touch_activity();
end $$;
create function public.indicate_typing(room uuid, parent uuid default null) returns void language plpgsql security definer set search_path='' as $$
begin
  if not private.writable(room) or not exists(select from public.profiles where id=auth.uid() and availability<>'offline') then return; end if;
  if parent is not null and not exists(select from public.messages where id=parent and conversation_id=room and parent_id is null and deleted_at is null) then return; end if;
  insert into public.conversation_typing values(room,auth.uid(),parent,now()+interval '5 seconds')
    on conflict(conversation_id,user_id) do update set active_until=excluded.active_until,parent_id=excluded.parent_id
      where public.conversation_typing.active_until<now()+interval '3 seconds' or public.conversation_typing.parent_id is distinct from excluded.parent_id;
end $$;
revoke all on function public.heartbeat(),public.indicate_typing(uuid,uuid) from public,anon,authenticated;
grant execute on function public.heartbeat(),public.indicate_typing(uuid,uuid) to authenticated;
alter publication supabase_realtime add table public.member_presence,public.conversation_typing,public.membership_signals;

create function public.find_message(room uuid, message uuid) returns setof public.messages language sql stable security invoker set search_path='' as $$
  select * from public.messages where conversation_id=room and id=message
$$;
revoke all on function public.find_message(uuid,uuid) from public,anon,authenticated;
grant execute on function public.find_message(uuid,uuid) to authenticated;
