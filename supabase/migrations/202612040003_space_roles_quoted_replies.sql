begin;

-- The existing owner pointer remains canonical. Participants without a
-- management role, including all existing participants, default to Member.
alter table public.conversation_members add column space_role text not null default 'member'
  check (space_role in ('manager','member'));

create function private.reset_space_role_on_removal() returns trigger
language plpgsql set search_path='' as $$
begin
  if new.removed_at is not null then new.space_role := 'member'; end if;
  return new;
end $$;
revoke all on function private.reset_space_role_on_removal() from public,anon,authenticated;
create trigger reset_space_role_on_removal before update of removed_at on public.conversation_members
  for each row execute function private.reset_space_role_on_removal();

create function private.manages_space_as(room uuid, actor uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists (
    select from public.spaces s join public.conversations c on c.id=s.id
    join private.accounts a on a.id=actor and a.disabled_at is null
    where s.id=room and c.kind='space' and c.deleted_at is null
      and (a.role='admin' or c.created_by=actor or exists (
        select from public.conversation_members m where m.conversation_id=room and m.user_id=actor
          and m.removed_at is null and m.space_role='manager'
      ))
  )
$$;
revoke all on function private.manages_space_as(uuid,uuid) from public,anon,authenticated;

create or replace function private.manages_space(room uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select private.manages_space_as(room,auth.uid())
$$;

create function private.space_text(value text, multiline boolean) returns text
language sql immutable set search_path='' as $$
  select btrim(case when multiline then regexp_replace(
    replace(replace(value,E'\r\n',E'\n'),E'\r',E'\n'), U&'[\0001-\0008\000B-\001F\007F-\009F\202A-\202E\2066-\2069]', '', 'g')
    else regexp_replace(regexp_replace(value, '[[:space:]]+', ' ', 'g'),
      U&'[[:cntrl:]\202A-\202E\2066-\2069]', '', 'g') end, E' \t\n')
$$;
revoke all on function private.space_text(text,boolean) from public,anon,authenticated;

-- A prior workspace removal may have ended the owner's participation.
-- Keep the owner pointer in place and restore the owner's seat when their
-- workspace account is active, without reinstating other memberships.
insert into public.conversation_members(conversation_id,user_id)
select c.id,c.created_by from public.conversations c join private.accounts a on a.id=c.created_by
where c.kind='space' and c.deleted_at is null and a.disabled_at is null
on conflict(conversation_id,user_id) do update set removed_at=null
where public.conversation_members.removed_at is not null;

create function private.restore_owned_space_memberships() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into public.conversation_members(conversation_id,user_id)
  select c.id,new.id from public.conversations c where c.kind='space' and c.deleted_at is null and c.created_by=new.id
  for no key update of c
  on conflict(conversation_id,user_id) do update set removed_at=null
  where public.conversation_members.removed_at is not null;
  return new;
end $$;
revoke all on function private.restore_owned_space_memberships() from public,anon,authenticated;
create trigger restore_owned_space_memberships after update of disabled_at on private.accounts
  for each row when (old.disabled_at is not null and new.disabled_at is null)
  execute function private.restore_owned_space_memberships();

alter publication supabase_realtime add table public.spaces;

create or replace function public.create_space(space_name text, space_icon text, details text, default_join boolean, initial_members uuid[] default '{}')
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

  insert into public.conversations(kind,title,created_by) values('space',private.space_text(space_name,false),auth.uid()) returning id into target;
  insert into public.spaces(id,name,description,icon,join_by_default)
    values(target,private.space_text(space_name,false),private.space_text(details,true),private.space_text(space_icon,false),default_join);
  insert into public.conversation_members(conversation_id,user_id) select target,unnest(selected);
  perform private.audit('space.create',target::text);
  return target;
end $$;

create or replace function public.manage_space(room uuid, space_name text, space_icon text, details text, default_join boolean, operation text)
returns uuid language plpgsql security definer set search_path='' as $$
declare owner_id uuid; can_control boolean;
begin
  if operation='create' then return public.create_space(space_name,space_icon,details,default_join); end if;

  select c.created_by into owner_id from public.conversations c
    where c.id=room and c.kind='space' and c.deleted_at is null for update;
  if not found or not private.manages_space(room) then raise exception 'Space manager required' using errcode='42501'; end if;
  can_control := private.admin() or owner_id=auth.uid();
  if operation in ('archive','restore','delete') and not can_control then
    raise exception 'Space owner required' using errcode='42501';
  end if;
  case operation
    when 'update' then
      update public.spaces set name=private.space_text(space_name,false),description=private.space_text(details,true),icon=private.space_text(space_icon,false),
        join_by_default=case when can_control then default_join else join_by_default end where id=room;
      update public.conversations set title=private.space_text(space_name,false) where id=room;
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
    if account=owner_id then raise exception 'The space owner cannot be removed from their space' using errcode='42501'; end if;
    if not (private.admin() or owner_id=auth.uid()) and exists (
      select from public.conversation_members where conversation_id=room and user_id=account and removed_at is null and space_role='manager'
    ) then raise exception 'Demote this manager before removing them' using errcode='42501'; end if;
    update public.conversation_members set removed_at=now() where conversation_id=room and user_id=account and removed_at is null;
  end if;
  if found then
    perform private.audit(case when add_member then 'space.member_added' else 'space.member_removed' end,room::text||'/'||account::text);
  end if;
end $$;

create function public.edit_space_details(room uuid, space_name text, details text) returns void
language plpgsql security definer set search_path='' as $$
begin
  perform 1 from public.conversations c where c.id=room and c.kind='space' and c.deleted_at is null for update;
  if not found or not private.in_conversation(room) then
    raise exception 'Space membership required' using errcode='42501';
  end if;
  update public.spaces set name=private.space_text(space_name,false),description=private.space_text(details,true) where id=room;
  update public.conversations set title=private.space_text(space_name,false) where id=room;
end $$;

create function public.set_space_role(room uuid, account uuid, new_role text) returns void
language plpgsql security definer set search_path='' as $$
declare owner_id uuid;
begin
  select c.created_by into owner_id from public.conversations c where c.id=room and c.kind='space' and c.deleted_at is null for update;
  if not found or not private.manages_space(room) then raise exception 'Space manager required' using errcode='42501'; end if;
  if account=owner_id or (account=auth.uid() and owner_id<>auth.uid() and not private.admin()) then
    raise exception 'Cannot change this space role' using errcode='42501';
  end if;
  if new_role not in ('member','manager') or new_role is null then raise exception 'Choose Member or Manager'; end if;
  perform 1 from private.accounts a where a.id=account and a.disabled_at is null for share;
  if not found then raise exception 'Choose an active space member'; end if;
  update public.conversation_members set space_role=new_role where conversation_id=room and user_id=account and removed_at is null;
  if not found then raise exception 'Choose an active space member'; end if;
  perform private.audit('space.role.'||new_role,room::text||'/'||account::text);
end $$;

create function public.transfer_space_ownership(room uuid, account uuid) returns void
language plpgsql security definer set search_path='' as $$
declare owner_id uuid;
begin
  select c.created_by into owner_id from public.conversations c where c.id=room and c.kind='space' and c.deleted_at is null for update;
  if not found or not (private.admin() or (private.active() and owner_id=auth.uid())) then
    raise exception 'Space owner required' using errcode='42501';
  end if;
  if account=owner_id then return; end if;
  perform 1 from private.accounts a where a.id=account and a.disabled_at is null for share;
  if not found or not exists(select from public.conversation_members m where m.conversation_id=room and m.user_id=account and m.removed_at is null) then
    raise exception 'Choose an active space member';
  end if;
  update public.conversations set created_by=account where id=room;
  update public.conversation_members set space_role='member' where conversation_id=room and user_id=account;
  update public.conversation_members set space_role='manager' where conversation_id=room and user_id=owner_id and removed_at is null;
  perform private.audit('space.ownership_transferred',room::text||'/'||account::text);
end $$;

create function public.leave_space(room uuid) returns void
language plpgsql security definer set search_path='' as $$
declare owner_id uuid;
begin
  select c.created_by into owner_id from public.conversations c where c.id=room and c.kind='space' and c.deleted_at is null for update;
  if not found or not private.in_conversation(room) then raise exception 'Space membership required' using errcode='42501'; end if;
  if owner_id=auth.uid() then raise exception 'Transfer ownership before leaving this space' using errcode='42501'; end if;
  update public.conversation_members set removed_at=now() where conversation_id=room and user_id=auth.uid() and removed_at is null;
end $$;

revoke all on function public.edit_space_details(uuid,text,text), public.set_space_role(uuid,uuid,text),
  public.transfer_space_ownership(uuid,uuid), public.leave_space(uuid) from public,anon,authenticated;
grant execute on function public.edit_space_details(uuid,text,text), public.set_space_role(uuid,uuid,text),
  public.transfer_space_ownership(uuid,uuid), public.leave_space(uuid) to authenticated;

alter table public.messages add column quoted_message_id uuid,
  add constraint messages_quote_same_conversation
    foreign key(quoted_message_id,conversation_id) references public.messages(id,conversation_id),
  add constraint messages_quote_not_self check (quoted_message_id is distinct from id);

create or replace function public.prepare_space_email_invite(actor uuid, room uuid, target_email text default null,
  target_member uuid default null, resend_id uuid default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  target public.conversations;
  invitation private.space_email_invitations;
  recipient text;
  rate_recipient text;
  token text;
  revision uuid;
  stamp timestamptz;
  inviter text;
begin
  select c.* into target from public.conversations c join public.spaces s on s.id=c.id
  where c.id=room and c.kind='space' and c.deleted_at is null and c.archived_at is null for update of c;
  if not found or not private.manages_space_as(room,actor) then
    raise exception 'Space manager required' using errcode='42501';
  end if;
  select p.display_name into inviter from public.profiles p where p.id=actor;
  if resend_id is not null then
    select * into invitation from private.space_email_invitations where id=resend_id and space_id=room for update;
    if not found or invitation.accepted_at is not null or invitation.revoked_at is not null then
      return jsonb_build_object('status','unavailable');
    end if;
    recipient := invitation.email;
  elsif target_member is not null then
    if not exists(select from private.accounts a where a.id=target_member and a.disabled_at is null) then
      return jsonb_build_object('status','unavailable');
    end if;
    recipient := private.verified_google_email(target_member);
  else
    recipient := lower(btrim(target_email));
  end if;
  if recipient is null or char_length(recipient)>254 or recipient !~ '^[^[:space:]<>@,;]+@[^[:space:]<>@,;]+\.[^[:space:]<>@,;]+$' then
    return jsonb_build_object('status','invalid_email');
  end if;

  if exists(select from public.conversation_members m where m.conversation_id=room and m.removed_at is null
    and private.verified_google_email(m.user_id)=recipient) then
    return jsonb_build_object('status','already_member');
  end if;

  if resend_id is null then
    select * into invitation from private.space_email_invitations
      where space_id=room and email=recipient and accepted_at is null and revoked_at is null for update;
    if found then return jsonb_build_object('status','duplicate'); end if;
  elsif invitation.requested_at>clock_timestamp()-interval '1 minute' then
    return jsonb_build_object('status','cooldown');
  end if;

  -- Gmail aliases share a mailbox. Normalize only for rate limiting.
  rate_recipient := case when split_part(recipient,'@',2) in ('gmail.com','googlemail.com')
    then replace(split_part(split_part(recipient,'@',1),'+',1),'.','')||'@gmail.com'
    else recipient end;

  -- Serialize the aggregate checks across all spaces. Failed deliveries count.
  perform pg_advisory_xact_lock(841607);
  stamp := clock_timestamp();
  delete from private.space_email_attempts where sent_at<stamp-interval '1 day';
  if (select count(*) from private.space_email_attempts)>=80
    or (select count(*) from private.space_email_attempts where space_email_attempts.actor=prepare_space_email_invite.actor)>=20
    or (select count(*) from private.space_email_attempts where recipient_key=rate_recipient)>=5 then
    return jsonb_build_object('status','rate_limit');
  end if;

  token := encode(extensions.gen_random_bytes(32),'hex');
  revision := gen_random_uuid();
  if resend_id is null then
    insert into private.space_email_invitations(space_id,email,recipient_member,invited_by,token_hash,generation,expires_at,requested_at,delivery)
    values(room,recipient,target_member,actor,extensions.digest(token,'sha256'),revision,stamp+interval '7 days',stamp,'sending')
    returning * into invitation;
  else
    update private.space_email_invitations set invited_by=actor, token_hash=extensions.digest(token,'sha256'),
      generation=revision, expires_at=stamp+interval '7 days',requested_at=stamp, delivery='sending'
    where id=resend_id returning * into invitation;
  end if;
  insert into private.space_email_attempts(actor,recipient_key,sent_at) values(actor,rate_recipient,stamp);
  return jsonb_build_object('status','ready','id',invitation.id,'generation',revision,'token',token,
    'email',recipient,'space_name',target.title,'inviter',inviter);
end $$;

create or replace function public.accept_space_email_invite(token text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  actor uuid := auth.uid();
  recipient text := private.verified_google_email(actor);
  subject text := private.google_identity(actor);
  invitation private.space_email_invitations;
  room uuid;
  attempt integer;
  permission text;
  account_id uuid;
begin
  if recipient is null or subject is null then return jsonb_build_object('status','identity'); end if;
  perform pg_advisory_xact_lock(hashtextextended(subject,6748));
  insert into private.invitation_attempts as a values(actor,now(),1)
  on conflict on constraint invitation_attempts_pkey do update set
    attempts=case when a.window_start<now()-interval '15 minutes' then 1 else least(a.attempts+1,9) end,
    window_start=case when a.window_start<now()-interval '15 minutes' then now() else a.window_start end
  returning attempts into attempt;
  if attempt>8 then return jsonb_build_object('status','rate_limit'); end if;
  if token is null or token !~ '^[a-f0-9]{64}$' then return jsonb_build_object('status','unavailable'); end if;

  select i.space_id into room from private.space_email_invitations i where i.token_hash=extensions.digest(token,'sha256');
  if not found then return jsonb_build_object('status','unavailable'); end if;
  perform 1 from public.conversations c where c.id=room and c.kind='space' and c.deleted_at is null and c.archived_at is null for update;
  if not found then return jsonb_build_object('status','unavailable'); end if;
  select * into invitation from private.space_email_invitations i where i.token_hash=extensions.digest(token,'sha256') for update;
  if not found or invitation.revoked_at is not null or invitation.accepted_at is not null or invitation.expires_at<=clock_timestamp() then
    return jsonb_build_object('status','unavailable');
  end if;
  if recipient<>invitation.email then return jsonb_build_object('status','wrong_account'); end if;
  -- Invitation rights are checked when sending and resending. Preserve pending
  -- invitations during role changes, while still blocking disabled inviters.
  if not exists(select from private.accounts a where a.id=invitation.invited_by and a.disabled_at is null) then
    return jsonb_build_object('status','unavailable');
  end if;

  select a.id,case when a.disabled_at is null then a.role else 'disabled' end into account_id,permission
    from private.accounts a where a.id=actor or a.google_subject=subject order by (a.id=actor) desc limit 1 for share;
  if permission='disabled' or (account_id is not null and account_id<>actor) then return jsonb_build_object('status','disabled'); end if;
  if permission is null then
    if not coalesce((select registrations_open from public.app_settings where id for share),false) then
      return jsonb_build_object('status','closed');
    end if;
    perform private.enroll(actor,'member');
    permission := 'member';
  end if;
  insert into public.conversation_members(conversation_id,user_id) values(room,actor)
    on conflict(conversation_id,user_id) do update set removed_at=null,joined_at=now()
    where public.conversation_members.removed_at is not null;
  update private.space_email_invitations set accepted_at=now(),accepted_by=actor where id=invitation.id;
  return jsonb_build_object('status','accepted','space_id',room,'role',permission);
end $$;

create function public.send_message_with_quote(message uuid, room uuid, content text, parent uuid, attachment_ids uuid[], mentions uuid[], quote uuid) returns public.messages language plpgsql security definer set search_path='' as $$
declare result public.messages; allowed integer; attachment_count integer := coalesce(cardinality(attachment_ids),0);
begin
  -- Serialize sends with space deletion, archival and membership changes.
  perform 1 from public.conversations c where c.id=room and c.deleted_at is null and c.archived_at is null for share;
  if not found or not private.writable(room) then
    raise exception 'Conversation unavailable' using errcode='42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text,3217));
  select * into result from public.messages where id=message;
  if found then
    if result.sender_id=auth.uid() and result.conversation_id=room
      and result.parent_id is not distinct from parent and result.quoted_message_id is not distinct from quote then return result; end if;
    raise exception 'Message identifier unavailable';
  end if;
  if (select count(*) from public.messages where sender_id=auth.uid() and created_at>now()-interval '1 minute')>=40 then raise exception 'Message rate limit reached'; end if;
  if parent is not null and not exists(select from public.messages where id=parent and conversation_id=room and parent_id is null and deleted_at is null) then raise exception 'Thread unavailable'; end if;
  if quote is not null then
    perform 1 from public.messages where id=quote and conversation_id=room and deleted_at is null for share;
    if not found then raise exception 'Quoted message unavailable' using errcode='42501'; end if;
  end if;
  select attachments_per_message into allowed from public.app_settings where id;
  if attachment_count>allowed or (nullif(btrim(content),'') is null and attachment_count=0) then raise exception 'Enter a message or attach a file'; end if;
  perform id from public.message_attachments where id=any(attachment_ids) order by id for update;
  if attachment_count<>(select count(*) from public.message_attachments where id=any(attachment_ids) and uploader_id=auth.uid() and conversation_id=room and message_id is null and uploaded_at is not null and removed_at is null and expiry>now()) then raise exception 'One or more attachments are unavailable'; end if;
  insert into public.messages(id,conversation_id,sender_id,parent_id,quoted_message_id,body,mention_ids)
    values(message,room,auth.uid(),parent,quote,btrim(coalesce(content,'')),array(select distinct user_id from public.conversation_members where conversation_id=room and removed_at is null and user_id=any(mentions)))
    returning * into result;
  update public.message_attachments set message_id=message where id=any(attachment_ids);
  return result;
end $$;

-- Keep the old endpoint for deployed clients and ordinary messages.
create or replace function public.send_message(message uuid, room uuid, content text, parent uuid default null,
  attachment_ids uuid[] default '{}', mentions uuid[] default '{}') returns public.messages
language sql security invoker set search_path='' as $$
  select public.send_message_with_quote(message,room,content,parent,attachment_ids,mentions,null)
$$;

create function public.message_quote_previews(room uuid, quoted_ids uuid[])
returns table(id uuid,sender_id uuid,excerpt text,has_attachment boolean)
language sql stable security invoker set search_path='' as $$
  select m.id,m.sender_id,left(m.body,240),
    exists(select from public.message_attachments a where a.conversation_id=room and a.message_id=m.id and a.removed_at is null)
  from public.messages m
  where m.conversation_id=room and m.id=any(quoted_ids) and m.deleted_at is null
    and cardinality(quoted_ids)<=60
$$;
revoke all on function public.send_message_with_quote(uuid,uuid,text,uuid,uuid[],uuid[],uuid),
  public.message_quote_previews(uuid,uuid[]) from public,anon,authenticated;
grant execute on function public.send_message_with_quote(uuid,uuid,text,uuid,uuid[],uuid[],uuid),
  public.message_quote_previews(uuid,uuid[]) to authenticated;

commit;
