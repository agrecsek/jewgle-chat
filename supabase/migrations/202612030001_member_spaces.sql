begin;

-- The original seed inserted both spaces in one statement without created_by.
-- Every space created through the app has an owner, even if its name matches a seed.
-- Leave data untouched if the ownerless records do not match the expected cohort.
lock table public.conversations in share row exclusive mode;
do $$
declare ownerless_count integer; seed_timestamps integer;
begin
  select count(*), count(distinct c.created_at)
    into ownerless_count, seed_timestamps
  from public.conversations c join public.spaces s on s.id=c.id
  where c.kind='space' and c.created_by is null;

  if ownerless_count=0 then return; end if;
  if ownerless_count<>2 or seed_timestamps<>1 then
    raise exception 'Unexpected ownerless spaces. Review the original seed records before applying this migration.';
  end if;

  -- Soft-retire both seeds, including ones renamed since installation.
  -- Conversation, message and attachment rows and all Storage objects remain.
  update public.conversations c
    set deleted_at=coalesce(c.deleted_at,now()), archived_at=coalesce(c.archived_at,now())
  where c.kind='space' and c.created_by is null and exists(select from public.spaces s where s.id=c.id);

  update public.spaces s set join_by_default=false
  from public.conversations c where c.id=s.id and c.kind='space' and c.created_by is null;

  update public.conversation_members m set removed_at=now()
  from public.conversations c join public.spaces s on s.id=c.id
  where m.conversation_id=c.id and c.kind='space' and c.created_by is null and m.removed_at is null;
end $$;

alter table public.conversations add constraint active_space_requires_owner
  check (kind<>'space' or created_by is not null or deleted_at is not null);

-- created_by is assigned by the RPC from auth.uid() and is not client-writable.
create function private.manages_space(room uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select private.active() and exists(
    select from public.spaces s join public.conversations c on c.id=s.id
    where s.id=room and c.kind='space' and c.deleted_at is null
      and (c.created_by=auth.uid() or private.admin())
  )
$$;
revoke all on function private.manages_space(uuid) from public, anon, authenticated;
grant execute on function private.manages_space(uuid) to authenticated;

-- Management exposes space metadata and member lists. Messages and attachments
-- still require current conversation membership, including for administrators.
alter policy spaces_read on public.spaces
  using (private.in_conversation(id) or private.manages_space(id));
alter policy conversations_read on public.conversations
  using (private.in_conversation(id) or (kind='space' and private.manages_space(id)));
alter policy members_read on public.conversation_members
  using ((user_id=(select auth.uid()) and (select private.active()))
    or private.in_conversation(conversation_id) or private.manages_space(conversation_id));

create function public.space_member_candidates() returns table(id uuid, display_name text)
language sql stable security definer set search_path='' as $$
  select p.id,p.display_name from public.profiles p join private.accounts a on a.id=p.id
  where private.active() and a.disabled_at is null order by p.display_name,p.id
$$;
revoke all on function public.space_member_candidates() from public, anon, authenticated;
grant execute on function public.space_member_candidates() to authenticated;

create function public.create_space(space_name text, space_icon text, details text, default_join boolean, initial_members uuid[] default '{}')
returns uuid language plpgsql security definer set search_path='' as $$
declare target uuid; selected uuid[];
begin
  if not private.active() then raise exception 'Membership required' using errcode='42501'; end if;

  select array_agg(distinct member) into selected
  from unnest(coalesce(initial_members,'{}')||array[auth.uid()]) member;
  if array_position(selected,null) is not null or
    (select count(*) from private.accounts where id=any(selected) and disabled_at is null)<>cardinality(selected) then
    raise exception 'Choose active workspace members';
  end if;

  insert into public.conversations(kind,title,created_by) values('space',btrim(space_name),auth.uid()) returning id into target;
  insert into public.spaces(id,name,description,icon,join_by_default)
    values(target,btrim(space_name),details,btrim(space_icon),default_join);
  insert into public.conversation_members(conversation_id,user_id) select target,unnest(selected);
  perform private.audit('space.create',target::text);
  return target;
end $$;
revoke all on function public.create_space(text,text,text,boolean,uuid[]) from public, anon, authenticated;
grant execute on function public.create_space(text,text,text,boolean,uuid[]) to authenticated;

create or replace function public.manage_space(room uuid, space_name text, space_icon text, details text, default_join boolean, operation text)
returns uuid language plpgsql security definer set search_path='' as $$
begin
  if operation='create' then return public.create_space(space_name,space_icon,details,default_join); end if;

  perform 1 from public.conversations c where c.id=room and c.kind='space' and c.deleted_at is null for update;
  if not found or not private.manages_space(room) then raise exception 'Space manager required' using errcode='42501'; end if;
  case operation
    when 'update' then
      update public.spaces set name=btrim(space_name),description=details,icon=btrim(space_icon),join_by_default=default_join where id=room;
      update public.conversations set title=btrim(space_name) where id=room;
    when 'archive' then update public.conversations set archived_at=coalesce(archived_at,now()) where id=room;
    when 'restore' then update public.conversations set archived_at=null where id=room;
    when 'delete' then
      update public.conversations set deleted_at=now(),archived_at=coalesce(archived_at,now()) where id=room;
      update public.spaces set join_by_default=false where id=room;
      update public.conversation_members set removed_at=now() where conversation_id=room and removed_at is null;
    else raise exception 'Invalid space operation';
  end case;
  perform private.audit('space.'||operation,room::text);
  return room;
end $$;

create or replace function public.change_space_member(room uuid, account uuid, add_member boolean)
returns void language plpgsql security definer set search_path='' as $$
declare owner_id uuid;
begin
  select c.created_by into owner_id from public.conversations c
    where c.id=room and c.kind='space' and c.deleted_at is null for update;
  if not found or not private.manages_space(room) then raise exception 'Space manager required' using errcode='42501'; end if;

  if add_member then
    if not exists(select from private.accounts where id=account and disabled_at is null) then raise exception 'Active member required'; end if;
    insert into public.conversation_members(conversation_id,user_id) values(room,account)
      on conflict(conversation_id,user_id) do update set removed_at=null,joined_at=now()
      where public.conversation_members.removed_at is not null;
  else
    if account=owner_id then raise exception 'The space owner cannot be removed from their space'; end if;
    update public.conversation_members set removed_at=now() where conversation_id=room and user_id=account and removed_at is null;
  end if;
  if found then
    perform private.audit(case when add_member then 'space.member_added' else 'space.member_removed' end,room::text||'/'||account::text);
  end if;
end $$;

commit;
