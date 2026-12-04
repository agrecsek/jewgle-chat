begin;

-- Shared links stop granting access as soon as this migration commits.
create or replace function public.redeem_invite(code text) returns text language sql
security definer set search_path='' as $$ select 'invalid'::text $$;
revoke execute on function public.redeem_invite(text), public.create_invite(integer,timestamptz), public.revoke_invite(uuid)
  from public, anon, authenticated;
update public.invitations set revoked_at=now() where revoked_at is null;

create table private.space_email_invitations (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces(id),
  email text not null,
  recipient_member uuid references public.profiles(id),
  invited_by uuid not null references public.profiles(id),
  token_hash bytea not null unique,
  generation uuid not null default gen_random_uuid(),
  expires_at timestamptz not null,
  requested_at timestamptz not null,
  delivery text not null check (delivery in ('sending','sent','failed')),
  accepted_at timestamptz,
  accepted_by uuid references public.profiles(id),
  revoked_at timestamptz
);
create unique index one_open_email_invitation on private.space_email_invitations(space_id,email)
  where accepted_at is null and revoked_at is null;
create index email_invites_space_history on private.space_email_invitations(space_id,requested_at desc,id);
create table private.space_email_attempts (
  actor uuid not null references public.profiles(id),
  recipient_key text not null,
  sent_at timestamptz not null default clock_timestamp()
);
create index email_attempts_recent on private.space_email_attempts(sent_at);
alter table private.space_email_invitations enable row level security;
alter table private.space_email_attempts enable row level security;
revoke all on private.space_email_invitations,private.space_email_attempts from public,anon,authenticated;

create function private.verified_google_email(account uuid) returns text
language sql stable security definer set search_path='' as $$
  select nullif(lower(btrim(i.identity_data->>'email')),'')
  from auth.identities i join auth.users u on u.id=i.user_id
  where i.user_id=account and i.provider='google' and i.provider_id=private.google_identity(account)
    and i.identity_data->>'email_verified'='true'
    and lower(btrim(i.identity_data->>'email'))=lower(btrim(u.email))
  limit 1
$$;

-- Only the Edge Function can mint and retrieve a plaintext token. Its actor is
-- the user verified by Supabase Auth, never an identity from the request body.
create function public.prepare_space_email_invite(actor uuid, room uuid, target_email text default null,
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
  if not found or not exists(select from private.accounts a where a.id=actor and a.disabled_at is null
    and (a.role='admin' or target.created_by=actor)) then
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

create function public.record_space_email_delivery(invite uuid, revision uuid, delivered boolean) returns void
language sql security definer set search_path='' as $$
  update private.space_email_invitations set delivery=case when delivered then 'sent' else 'failed' end
  where id=invite and generation=revision and delivery='sending'
$$;

create function public.space_email_invitations(room uuid)
returns table(id uuid,recipient text,status text,delivery text,expires_at timestamptz)
language plpgsql stable security definer set search_path='' as $$
begin
  if not private.manages_space(room) then raise exception 'Space manager required' using errcode='42501'; end if;
  return query select i.id,
    case when i.recipient_member is null then i.email else coalesce(p.display_name,'Workspace member') end,
    case when i.accepted_at is not null then 'accepted' when i.revoked_at is not null then 'revoked'
         when i.expires_at<=now() then 'expired' else 'pending' end,
    i.delivery,i.expires_at
  from private.space_email_invitations i left join public.profiles p on p.id=i.recipient_member
  where i.space_id=room order by i.requested_at desc,i.id limit 100;
end $$;

create function public.revoke_space_email_invite(room uuid, invite uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  perform 1 from public.conversations c where c.id=room for update;
  if not private.manages_space(room) then raise exception 'Space manager required' using errcode='42501'; end if;
  update private.space_email_invitations set revoked_at=now()
    where id=invite and space_id=room and accepted_at is null and revoked_at is null;
  if found then perform private.audit('space.invitation_revoked',invite::text); end if;
end $$;

create function public.accept_space_email_invite(token text) returns jsonb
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
  if not exists(select from private.accounts a join public.conversations c on c.id=room
    where a.id=invitation.invited_by and a.disabled_at is null and (a.role='admin' or c.created_by=a.id)) then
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

revoke all on function private.verified_google_email(uuid),
  public.prepare_space_email_invite(uuid,uuid,text,uuid,uuid), public.record_space_email_delivery(uuid,uuid,boolean),
  public.space_email_invitations(uuid),public.revoke_space_email_invite(uuid,uuid),public.accept_space_email_invite(text)
  from public,anon,authenticated;
grant execute on function public.prepare_space_email_invite(uuid,uuid,text,uuid,uuid),public.record_space_email_delivery(uuid,uuid,boolean) to service_role;
grant execute on function public.space_email_invitations(uuid),public.revoke_space_email_invite(uuid,uuid),public.accept_space_email_invite(text) to authenticated;

commit;
