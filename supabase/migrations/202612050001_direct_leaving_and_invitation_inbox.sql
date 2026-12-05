begin;

-- A pair can have one open DM and any number of separately retained histories.
alter table public.conversations drop constraint conversations_direct_key_key,
  add column direct_closed_at timestamptz;
create unique index conversations_open_direct_pair on public.conversations(direct_key)
  where direct_closed_at is null and deleted_at is null and kind='direct';
alter table public.conversation_members add column left_at timestamptz;

create or replace function public.start_conversation(recipient_ids uuid[], group_title text default null)
returns uuid language plpgsql security definer set search_path='' as $$
declare peer uuid; actor uuid := auth.uid(); pair text; target uuid;
begin
  if not private.active() then raise exception 'Membership required' using errcode='42501'; end if;
  if coalesce(cardinality(recipient_ids),0)<>1 or nullif(btrim(group_title),'') is not null then
    raise exception 'Choose one recipient for a direct message. Use New space for more people.' using errcode='22023';
  end if;
  select value into peer from unnest(recipient_ids) value;
  if peer is null or peer=actor or not exists(select from private.accounts where id=peer and disabled_at is null) then
    raise exception 'Choose one active member' using errcode='22023';
  end if;
  pair := least(actor,peer)::text||':'||greatest(actor,peer)::text;
  perform pg_advisory_xact_lock(hashtextextended(pair,98213));
  select id into target from public.conversations where direct_key=pair and kind='direct'
    and direct_closed_at is null and deleted_at is null for update;
  if found then
    if (select count(*) from public.conversation_members where conversation_id=target
        and user_id in (actor,peer) and removed_at is null)=2 then return target; end if;
    update public.conversations set direct_closed_at=now(),archived_at=coalesce(archived_at,now()) where id=target;
  end if;
  insert into public.conversations(kind,direct_key,created_by) values('direct',pair,actor) returning id into target;
  insert into public.conversation_members(conversation_id,user_id) values(target,actor),(target,peer);
  return target;
end $$;

create function public.leave_direct_conversation(room uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  perform 1 from public.conversations where id=room and kind='direct' and deleted_at is null for update;
  if not found or not private.in_conversation(room) then
    raise exception 'Direct conversation unavailable' using errcode='42501';
  end if;
  update public.conversation_members set removed_at=now(),left_at=now() where conversation_id=room and user_id=auth.uid();
  update public.conversations set direct_closed_at=coalesce(direct_closed_at,now()), archived_at=coalesce(archived_at,now()),
    deleted_at=case when not exists(select from public.conversation_members m where m.conversation_id=room and m.removed_at is null) then now() else deleted_at end
  where id=room;
end $$;

create or replace function private.writable(room uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select private.in_conversation(room) and exists(select from public.conversations
    where id=room and archived_at is null and direct_closed_at is null)
$$;

-- Convert in place to preserve message IDs, memberships, objects and quote links.
create function public.convert_group_to_space(room uuid, space_name text) returns uuid
language plpgsql security definer set search_path='' as $$
declare owner uuid; normalized_title text := private.space_text(space_name,false);
begin
  select c.created_by into owner from public.conversations c where c.id=room and c.kind='group' and c.deleted_at is null for update;
  if not found or not private.in_conversation(room) or not (private.admin() or owner is not distinct from auth.uid()) then
    raise exception 'Only the group creator or a participating administrator can convert this conversation' using errcode='42501';
  end if;
  if not exists(select from public.conversation_members m join private.accounts a on a.id=m.user_id
    where m.conversation_id=room and m.user_id=owner and m.removed_at is null and a.disabled_at is null) then owner := auth.uid(); end if;
  insert into public.spaces(id,name,join_by_default) values(room,normalized_title,false);
  update public.conversations set kind='space',title=normalized_title,created_by=owner where id=room;
  perform private.audit('space.converted_group',room::text);
  return room;
end $$;

alter table private.space_email_invitations add column declined_at timestamptz;
create index space_email_invitations_pending_recipient on private.space_email_invitations(email,expires_at)
  where revoked_at is null and accepted_at is null;

create function public.my_space_email_invitations()
returns table(id uuid, space_name text, inviter text, expires_at timestamptz)
language sql stable security definer set search_path='' as $$
  select i.id,s.name,p.display_name,i.expires_at
  from private.space_email_invitations i join public.spaces s on s.id=i.space_id
    join public.conversations c on c.id=i.space_id
    join public.profiles p on p.id=i.invited_by
    join private.accounts sender on sender.id=i.invited_by and sender.disabled_at is null
  where i.email=private.verified_google_email(auth.uid())
    and not exists(select from private.accounts a where a.google_subject=private.google_identity(auth.uid())
      and (a.id<>auth.uid() or a.disabled_at is not null))
    and i.revoked_at is null and i.accepted_at is null and i.expires_at>now()
    and c.archived_at is null and c.deleted_at is null
  order by i.expires_at,i.id limit 100
$$;

create function private.space_invite_recipient_action(link_token text, invite_id uuid, decline boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid := auth.uid();
  recipient text := private.verified_google_email(actor);
  subject text := private.google_identity(actor);
  target_id uuid;
  room uuid;
  invitation private.space_email_invitations;
  hashed bytea;
  status text;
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

  if invite_id is null then
    if link_token is null or link_token !~ '^[a-f0-9]{64}$' then return jsonb_build_object('status','invalid_token'); end if;
    hashed := extensions.digest(link_token,'sha256');
    select i.id,i.space_id into target_id,room from private.space_email_invitations i where i.token_hash=hashed;
  else
    select i.id,i.space_id into target_id,room from private.space_email_invitations i where i.id=invite_id and i.email=recipient;
  end if;
  if not found then return jsonb_build_object('status','invalid_token'); end if;
  perform 1 from public.conversations c where c.id=room and c.kind='space' for update;
  if not found then return jsonb_build_object('status','unavailable'); end if;
  select * into invitation from private.space_email_invitations i where i.id=target_id
    and (hashed is null or i.token_hash=hashed) for update;
  if not found then return jsonb_build_object('status','invalid_token'); end if;
  if recipient<>invitation.email then return jsonb_build_object('status','wrong_account'); end if;

  status := case when invitation.declined_at is not null then 'declined'
    when invitation.revoked_at is not null then 'revoked'
    when invitation.accepted_at is not null then 'already_accepted'
    when invitation.expires_at<=clock_timestamp() then 'expired' end;
  if status is not null then return jsonb_build_object('status',status); end if;
  if not exists(select from public.conversations where id=room and deleted_at is null and archived_at is null)
    or not exists(select from private.accounts a where a.id=invitation.invited_by and a.disabled_at is null) then
    return jsonb_build_object('status','unavailable');
  end if;

  select a.id,case when a.disabled_at is null then a.role else 'disabled' end into account_id,permission
    from private.accounts a where a.id=actor or a.google_subject=subject order by (a.id=actor) desc limit 1 for share;
  if permission='disabled' or (account_id is not null and account_id<>actor) then return jsonb_build_object('status','disabled'); end if;
  if decline then
    update private.space_email_invitations set declined_at=now(),revoked_at=now() where id=invitation.id;
    return jsonb_build_object('status','declined');
  end if;

  if permission is null and not coalesce((select registrations_open from public.app_settings where id for share),false) then
    return jsonb_build_object('status','closed');
  end if;
  begin
    if permission is null then
      perform private.enroll(actor,'member');
      permission := 'member';
    end if;
    insert into public.conversation_members(conversation_id,user_id) values(room,actor)
      on conflict(conversation_id,user_id) do update set removed_at=null,joined_at=now()
      where public.conversation_members.removed_at is not null;
    update private.space_email_invitations set accepted_at=now(),accepted_by=actor where id=invitation.id;
  exception
    when data_exception or integrity_constraint_violation or raise_exception then
      -- The subtransaction rolls back partial membership writes.
      raise log 'jewgle invite: enrollment_failed';
      return jsonb_build_object('status','enrollment_failed');
  end;
  return jsonb_build_object('status','accepted','space_id',room,'role',permission);
end $$;

create or replace function public.accept_space_email_invite(token text) returns jsonb
language sql security definer set search_path='' as $$
  select private.space_invite_recipient_action(token,null,false)
$$;
create function public.respond_to_space_email_invite(invite uuid, decline boolean default false) returns jsonb
language sql security definer set search_path='' as $$
  select case when invite is null then jsonb_build_object('status','invalid_token')
    else private.space_invite_recipient_action(null,invite,coalesce(decline,false)) end
$$;

revoke all on function private.space_invite_recipient_action(text,uuid,boolean),
  public.leave_direct_conversation(uuid), public.convert_group_to_space(uuid,text), public.my_space_email_invitations(),
  public.respond_to_space_email_invite(uuid,boolean) from public,anon,authenticated;
grant execute on function public.leave_direct_conversation(uuid), public.convert_group_to_space(uuid,text),
  public.my_space_email_invitations(), public.respond_to_space_email_invite(uuid,boolean) to authenticated;

commit;
