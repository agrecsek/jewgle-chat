create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated;

create table public.profiles (
  id uuid primary key references auth.users(id) on delete restrict,
  display_name text not null check (char_length(display_name) between 1 and 60),
  avatar_url text,
  avatar_path text,
  status text not null default '' check (char_length(status) <= 100),
  availability text not null default 'online' check (availability in ('online','away','offline','dnd')),
  created_at timestamptz not null default now()
);
create table private.accounts (
  id uuid primary key references public.profiles(id),
  google_subject text not null unique,
  role text not null default 'member' check (role in ('member','admin')),
  disabled_at timestamptz,
  last_seen timestamptz
);
create table private.invitation_attempts (
  account_id uuid primary key references auth.users(id) on delete cascade,
  window_start timestamptz not null,
  attempts integer not null
);
create table public.invitations (
  id uuid primary key default gen_random_uuid(),
  token_hash bytea not null unique,
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  max_uses integer not null check (max_uses between 1 and 100),
  uses integer not null default 0 check (uses between 0 and max_uses),
  revoked_at timestamptz
);
create table public.app_settings (
  id boolean primary key default true check (id),
  registrations_open boolean not null default true,
  image_bytes integer not null default 5242880 check (image_bytes between 1024 and 52428800),
  file_bytes integer not null default 10485760 check (file_bytes between 1024 and 52428800),
  video_bytes integer not null default 26214400 check (video_bytes between 1024 and 52428800),
  attachments_per_message integer not null default 5 check (attachments_per_message between 1 and 5),
  storage_budget bigint not null default 891289600 check (storage_budget between 1048576 and 1073741824),
  allowed_extensions text[] not null default array['jpg','jpeg','png','webp','gif','mp4','webm','mov','mp3','wav','ogg','m4a','flac','pdf','doc','docx','xls','xlsx','ppt','pptx','zip','txt','md','csv','json','py','js','ts','tsx','jsx','css','html','svg','xml','sql','rs','go','java','c','cpp','sh','yaml','yml','toml','log']
);
insert into public.app_settings default values;

create table public.conversations (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('space','direct','group')),
  title text check (char_length(title) <= 80),
  direct_key text unique,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  archived_at timestamptz,
  deleted_at timestamptz,
  check ((kind='direct') = (direct_key is not null))
);
create table public.spaces (
  id uuid primary key references public.conversations(id),
  name text not null check (char_length(name) between 1 and 80),
  description text not null default '' check (char_length(description) <= 300),
  icon text not null default '#' check (char_length(icon) between 1 and 8),
  join_by_default boolean not null default false
);
create table public.conversation_members (
  conversation_id uuid not null references public.conversations(id),
  user_id uuid not null references public.profiles(id),
  joined_at timestamptz not null default now(),
  removed_at timestamptz,
  muted boolean not null default false,
  pinned boolean not null default false,
  primary key (conversation_id,user_id)
);
create index conversation_members_by_user on public.conversation_members(user_id,conversation_id) where removed_at is null;
create view public.space_members with (security_invoker=true) as
  select m.* from public.conversation_members m join public.spaces s on s.id=m.conversation_id where m.removed_at is null;
create table public.messages (
  id uuid primary key,
  conversation_id uuid not null references public.conversations(id),
  sender_id uuid not null references public.profiles(id),
  parent_id uuid,
  body text not null default '' check (char_length(body)<=8000),
  mention_ids uuid[] not null default '{}',
  created_at timestamptz not null default now(),
  edited_at timestamptz,
  deleted_at timestamptz,
  search_vector tsvector generated always as (to_tsvector('simple',body)) stored,
  unique (id,conversation_id),
  foreign key (parent_id,conversation_id) references public.messages(id,conversation_id),
  check (parent_id is distinct from id)
);
create index messages_page on public.messages(conversation_id,parent_id,created_at desc,id desc);
create index messages_search on public.messages using gin(search_vector) where deleted_at is null;
create index messages_mentions on public.messages using gin(mention_ids) where deleted_at is null;
create index messages_sender_rate on public.messages(sender_id,created_at desc);
create table public.message_reactions (
  message_id uuid not null,
  conversation_id uuid not null,
  user_id uuid not null references public.profiles(id),
  emoji text not null check (char_length(emoji) between 1 and 12),
  active boolean not null default true,
  primary key(message_id,user_id,emoji),
  foreign key(message_id,conversation_id) references public.messages(id,conversation_id)
);
create table public.message_attachments (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id),
  message_id uuid,
  uploader_id uuid not null references public.profiles(id),
  object_path text not null unique,
  filename text not null check (char_length(filename) between 1 and 180),
  media_type text not null,
  category text not null check (category in ('image','video','audio','document','file')),
  bytes integer not null check (bytes>0),
  caption text not null default '' check (char_length(caption)<=300),
  pixelated boolean not null default false,
  created_at timestamptz not null default now(),
  expiry timestamptz not null default (now()+interval '2 hours'),
  uploaded_at timestamptz,
  removed_at timestamptz,
  purged_at timestamptz,
  foreign key(message_id,conversation_id) references public.messages(id,conversation_id)
);
create index attachments_conversation on public.message_attachments(conversation_id,created_at desc,id desc) where message_id is not null and removed_at is null;
create index attachments_message on public.message_attachments(message_id);
create table public.message_reads (
  conversation_id uuid not null references public.conversations(id),
  user_id uuid not null references public.profiles(id),
  read_at timestamptz not null,
  primary key(conversation_id,user_id)
);
create table public.starred_messages (
  message_id uuid not null references public.messages(id),
  user_id uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  primary key(message_id,user_id)
);
create table public.pinned_messages (
  message_id uuid primary key,
  conversation_id uuid not null,
  user_id uuid not null references public.profiles(id),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  foreign key(message_id,conversation_id) references public.messages(id,conversation_id)
);
create table public.user_settings (
  user_id uuid primary key references public.profiles(id),
  desktop_notifications boolean not null default false
);
create table public.administrator_audit_log (
  id bigint generated always as identity primary key,
  actor_id uuid not null references public.profiles(id),
  action text not null,
  target text,
  created_at timestamptz not null default now()
);

create function private.active() returns boolean language sql stable security definer set search_path='' as $$
  select exists(select from private.accounts where id=auth.uid() and disabled_at is null)
$$;
create function private.admin() returns boolean language sql stable security definer set search_path='' as $$
  select exists(select from private.accounts where id=auth.uid() and disabled_at is null and role='admin')
$$;
create function private.in_conversation(room uuid) returns boolean language sql stable security definer set search_path='' as $$
  select private.active() and exists(select from public.conversation_members m join public.conversations c on c.id=m.conversation_id
    where m.conversation_id=room and m.user_id=auth.uid() and m.removed_at is null and c.deleted_at is null)
$$;
create function private.writable(room uuid) returns boolean language sql stable security definer set search_path='' as $$
  select private.in_conversation(room) and exists(select from public.conversations where id=room and archived_at is null)
$$;
create function private.can_see_message(mid uuid) returns boolean language sql stable security definer set search_path='' as $$
  select exists(select from public.messages where id=mid and deleted_at is null and private.in_conversation(conversation_id))
$$;
create function private.audit(event text, subject text) returns void language sql security definer set search_path='' as $$
  insert into public.administrator_audit_log(actor_id,action,target) values(auth.uid(),event,subject)
$$;

alter table private.accounts enable row level security;
alter table private.invitation_attempts enable row level security;
do $$ declare t text;
begin
  foreach t in array array['profiles','invitations','app_settings','spaces','conversations','conversation_members','messages','message_reactions','message_attachments','message_reads','starred_messages','pinned_messages','user_settings','administrator_audit_log'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on public.%I from anon, authenticated, public',t);
  end loop;
end $$;
grant select on public.profiles,public.app_settings,public.spaces,public.conversations,public.conversation_members,public.space_members,public.messages,public.message_reactions,public.message_attachments,public.message_reads,public.starred_messages,public.pinned_messages,public.user_settings,public.administrator_audit_log to authenticated;
grant select(id,created_by,created_at,expires_at,max_uses,uses,revoked_at) on public.invitations to authenticated;
revoke all on public.space_members from anon,public;
create policy profiles_read on public.profiles for select to authenticated using ((select private.active()));
create policy settings_read on public.app_settings for select to authenticated using ((select private.active()));
create policy invitation_admin_read on public.invitations for select to authenticated using ((select private.admin()));
create policy spaces_read on public.spaces for select to authenticated using (private.in_conversation(id) or (select private.admin()));
create policy conversations_read on public.conversations for select to authenticated using (private.in_conversation(id) or (kind='space' and (select private.admin())));
create policy members_read on public.conversation_members for select to authenticated using (
  (user_id=(select auth.uid()) and (select private.active())) or private.in_conversation(conversation_id)
  or ((select private.admin()) and exists(select from public.spaces s where s.id=conversation_id))
);
create policy messages_read on public.messages for select to authenticated using (private.in_conversation(conversation_id));
create policy reactions_read on public.message_reactions for select to authenticated using (private.can_see_message(message_id));
create policy attachments_read on public.message_attachments for select to authenticated using (
  private.in_conversation(conversation_id) and (uploader_id=(select auth.uid()) or message_id is not null)
);
create policy reads_own on public.message_reads for select to authenticated using (user_id=(select auth.uid()) and private.in_conversation(conversation_id));
create policy stars_own on public.starred_messages for select to authenticated using (user_id=(select auth.uid()) and private.can_see_message(message_id));
create policy pins_read on public.pinned_messages for select to authenticated using (private.can_see_message(message_id));
create policy user_settings_own on public.user_settings for select to authenticated using (user_id=(select auth.uid()) and (select private.active()));
create policy audit_read on public.administrator_audit_log for select to authenticated using ((select private.admin()));

create function private.google_identity(account uuid) returns text language sql stable security definer set search_path='' as $$
  select i.provider_id from auth.identities i join auth.users u on u.id=i.user_id
  where i.user_id=account and i.provider='google' and u.email_confirmed_at is not null
    and i.identity_data->>'email_verified'='true' limit 1
$$;
create function private.enroll(account uuid, membership_role text) returns void language plpgsql security definer set search_path='' as $$
declare subject text; identity jsonb; photo text;
begin
  subject := private.google_identity(account);
  if subject is null then raise exception 'A verified Google identity is required'; end if;
  select identity_data into identity from auth.identities where provider='google' and user_id=account and provider_id=subject;
  photo := coalesce(identity->>'picture',identity->>'avatar_url');
  insert into public.profiles(id,display_name,avatar_url)
    values(account,left(coalesce(nullif(btrim(identity->>'full_name'),''),nullif(btrim(identity->>'name'),''),'Member'),60),
      case when photo ~ '^https://[a-zA-Z0-9.-]+\.googleusercontent\.com/' then left(photo,1000) end);
  insert into private.accounts(id,google_subject,role,last_seen) values(account,subject,membership_role,now());
  insert into public.user_settings(user_id) values(account);
  insert into public.conversation_members(conversation_id,user_id)
    select s.id,account from public.spaces s join public.conversations c on c.id=s.id
    where s.join_by_default and c.archived_at is null and c.deleted_at is null;
end $$;
create function private.bootstrap_admin(account uuid) returns void language plpgsql security definer set search_path='' as $$
begin
  perform pg_advisory_xact_lock(628417);
  if exists(select from private.accounts where role='admin') then raise exception 'Initial administrator already exists'; end if;
  perform private.enroll(account,'admin');
end $$;

create function public.membership() returns text language sql stable security definer set search_path='' as $$
 select coalesce((select case when disabled_at is null then role else 'disabled' end from private.accounts where id=auth.uid()),'invite')
$$;
create function public.redeem_invite(code text) returns text language plpgsql security definer set search_path='' as $$
declare actor uuid := auth.uid(); subject text; attempt integer; invitation public.invitations; permission text; registrations boolean;
begin
  if actor is null then return 'identity'; end if;
  subject := private.google_identity(actor);
  if subject is null then return 'identity'; end if;
  perform pg_advisory_xact_lock(hashtextextended(subject,6748));
  select case when disabled_at is null then role else 'disabled' end into permission from private.accounts where id=actor or google_subject=subject;
  if found then return permission; end if;
  insert into private.invitation_attempts values(actor,now(),1)
    on conflict(account_id) do update set
      attempts=case when private.invitation_attempts.window_start<now()-interval '15 minutes' then 1 else least(private.invitation_attempts.attempts+1,9) end,
      window_start=case when private.invitation_attempts.window_start<now()-interval '15 minutes' then now() else private.invitation_attempts.window_start end
    returning attempts into attempt;
  if attempt>8 then return 'rate_limit'; end if;
  select registrations_open into registrations from public.app_settings where id for share;
  if not registrations then return 'closed'; end if;
  if code is null or code !~ '^[A-Fa-f0-9]{32}$' then return 'invalid'; end if;
  select * into invitation from public.invitations where token_hash=extensions.digest(lower(code),'sha256') for update;
  if not found or invitation.expires_at<=now() or invitation.revoked_at is not null or invitation.uses>=invitation.max_uses then return 'invalid'; end if;
  perform private.enroll(actor,'member');
  update public.invitations set uses=uses+1 where id=invitation.id;
  return 'member';
end $$;
create function public.create_invite(maximum integer, expires timestamptz) returns table(invite_id uuid,code text) language plpgsql security definer set search_path='' as $$
declare secret text := encode(extensions.gen_random_bytes(16),'hex'); identifier uuid;
begin
  if not private.admin() then raise exception 'Administrator required' using errcode='42501'; end if;
  if expires is null or expires<=now() or expires>now()+interval '365 days' then raise exception 'Choose a future expiration within one year'; end if;
  insert into public.invitations(token_hash,created_by,max_uses,expires_at) values(extensions.digest(secret,'sha256'),auth.uid(),maximum,expires) returning id into identifier;
  perform private.audit('invite.created',identifier::text);
  return query select identifier,secret;
end $$;
create function public.revoke_invite(invite uuid) returns void language plpgsql security definer set search_path='' as $$
begin
  if not private.admin() then raise exception 'Administrator required' using errcode='42501'; end if;
  update public.invitations set revoked_at=now() where id=invite and revoked_at is null;
  if found then perform private.audit('invite.revoked',invite::text); end if;
end $$;
create function public.admin_member(account uuid, operation text) returns void language plpgsql security definer set search_path='' as $$
begin
  perform pg_advisory_xact_lock(628417);
  if not private.admin() then raise exception 'Administrator required' using errcode='42501'; end if;
  if account=auth.uid() then raise exception 'Manage your administrator role from another account'; end if;
  if not exists(select from private.accounts where id=account) then raise exception 'Unknown member'; end if;
  case operation
    when 'ban' then update private.accounts set disabled_at=now() where id=account;
    when 'remove' then
      update private.accounts set disabled_at=now() where id=account;
      update public.conversation_members set removed_at=now() where user_id=account;
    when 'restore' then update private.accounts set disabled_at=null where id=account;
    when 'promote' then update private.accounts set role='admin' where id=account and disabled_at is null;
    when 'demote' then update private.accounts set role='member' where id=account;
    else raise exception 'Invalid member operation';
  end case;
  perform private.audit('member.'||operation,account::text);
end $$;
create function public.admin_members() returns table(id uuid,display_name text,avatar_url text,role text,disabled_at timestamptz,last_seen timestamptz,created_at timestamptz) language plpgsql stable security definer set search_path='' as $$
begin
  if not private.admin() then raise exception 'Administrator required' using errcode='42501'; end if;
  return query select p.id,p.display_name,p.avatar_url,a.role,a.disabled_at,a.last_seen,p.created_at from private.accounts a join public.profiles p using(id) order by p.display_name;
end $$;
create function public.update_profile(name text,custom_status text,availability_value text) returns void language plpgsql security definer set search_path='' as $$
begin
  if not private.active() then raise exception 'Membership required' using errcode='42501'; end if;
  update public.profiles set display_name=btrim(name),status=btrim(custom_status),availability=availability_value where id=auth.uid();
end $$;
create function public.touch_activity() returns void language sql security definer set search_path='' as $$
  update private.accounts set last_seen=now() where id=auth.uid() and disabled_at is null and (last_seen is null or last_seen<now()-interval '5 minutes')
$$;
create function public.set_notification_preference(enabled boolean) returns void language sql security definer set search_path='' as $$
  update public.user_settings set desktop_notifications=enabled where user_id=auth.uid() and private.active()
$$;

create function public.manage_space(room uuid, space_name text, space_icon text, details text, default_join boolean, operation text) returns uuid language plpgsql security definer set search_path='' as $$
declare target uuid := room;
begin
  if not private.admin() then raise exception 'Administrator required' using errcode='42501'; end if;
  if operation='create' then
    insert into public.conversations(kind,title,created_by) values('space',btrim(space_name),auth.uid()) returning id into target;
    insert into public.spaces values(target,btrim(space_name),details,space_icon,default_join);
    insert into public.conversation_members(conversation_id,user_id) values(target,auth.uid());
  else
    if not exists(select from public.spaces s join public.conversations c using(id) where s.id=room and c.deleted_at is null) then raise exception 'Space unavailable'; end if;
    case operation
      when 'update' then
        update public.spaces set name=btrim(space_name),description=details,icon=space_icon,join_by_default=default_join where id=room;
        update public.conversations set title=btrim(space_name) where id=room;
      when 'archive' then update public.conversations set archived_at=now() where id=room;
      when 'restore' then update public.conversations set archived_at=null where id=room;
      when 'delete' then
        update public.conversations set deleted_at=now(),archived_at=coalesce(archived_at,now()) where id=room;
        update public.conversation_members set removed_at=now() where conversation_id=room and removed_at is null;
        update public.message_attachments set removed_at=now() where conversation_id=room and removed_at is null;
      else raise exception 'Invalid space operation';
    end case;
  end if;
  perform private.audit('space.'||operation,target::text);
  return target;
end $$;
create function public.change_space_member(room uuid, account uuid, add_member boolean) returns void language plpgsql security definer set search_path='' as $$
begin
  if not private.admin() or not exists(select from public.spaces s join public.conversations c using(id) where s.id=room and c.deleted_at is null) then raise exception 'Space administrator required' using errcode='42501'; end if;
  if add_member then
    if not exists(select from private.accounts where id=account and disabled_at is null) then raise exception 'Active member required'; end if;
    insert into public.conversation_members(conversation_id,user_id) values(room,account)
      on conflict(conversation_id,user_id) do update set removed_at=null,joined_at=now();
  else update public.conversation_members set removed_at=now() where conversation_id=room and user_id=account;
  end if;
  perform private.audit(case when add_member then 'space.member_added' else 'space.member_removed' end,room::text||'/'||account::text);
end $$;
create function public.start_conversation(recipient_ids uuid[], group_title text default null) returns uuid language plpgsql security definer set search_path='' as $$
declare ids uuid[]; target uuid; pair text; mode text;
begin
  if not private.active() then raise exception 'Membership required' using errcode='42501'; end if;
  select array_agg(distinct u order by u) into ids from unnest(recipient_ids||array[auth.uid()]) u where u is not null;
  if cardinality(ids)<2 or cardinality(ids)>10 or (select count(*) from private.accounts where id=any(ids) and disabled_at is null)<>cardinality(ids) then raise exception 'Choose active members'; end if;
  mode := case when cardinality(ids)=2 and nullif(btrim(group_title),'') is null then 'direct' else 'group' end;
  if mode='direct' then
    pair := array_to_string(ids,':');
    perform pg_advisory_xact_lock(hashtextextended(pair,98213));
    select id into target from public.conversations where direct_key=pair;
    if target is not null then
      update public.conversation_members set removed_at=null,joined_at=now() where conversation_id=target and user_id=any(ids) and removed_at is not null;
      return target;
    end if;
  elsif nullif(btrim(group_title),'') is null then raise exception 'Enter a group name'; end if;
  insert into public.conversations(kind,title,direct_key,created_by) values(mode,case when mode='group' then btrim(group_title) end,pair,auth.uid()) returning id into target;
  insert into public.conversation_members(conversation_id,user_id) select target,unnest(ids);
  return target;
end $$;
create function public.conversation_preferences(room uuid, mute boolean default null, pin boolean default null) returns void language sql security definer set search_path='' as $$
  update public.conversation_members set muted=coalesce(mute,muted),pinned=coalesce(pin,pinned)
  where conversation_id=room and user_id=auth.uid() and private.in_conversation(room)
$$;

create function public.send_message(message uuid, room uuid, content text, parent uuid default null, attachment_ids uuid[] default '{}', mentions uuid[] default '{}') returns public.messages language plpgsql security definer set search_path='' as $$
declare result public.messages; allowed integer; attachment_count integer := coalesce(cardinality(attachment_ids),0);
begin
  if not private.writable(room) then raise exception 'Conversation unavailable' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text,3217));
  select * into result from public.messages where id=message;
  if found then
    if result.sender_id=auth.uid() and result.conversation_id=room and result.parent_id is not distinct from parent then return result; end if;
    raise exception 'Message identifier unavailable';
  end if;
  if (select count(*) from public.messages where sender_id=auth.uid() and created_at>now()-interval '1 minute')>=40 then raise exception 'Message rate limit reached'; end if;
  if parent is not null and not exists(select from public.messages where id=parent and conversation_id=room and parent_id is null and deleted_at is null) then raise exception 'Thread unavailable'; end if;
  select attachments_per_message into allowed from public.app_settings where id;
  if attachment_count>allowed or (nullif(btrim(content),'') is null and attachment_count=0) then raise exception 'Enter a message or attach a file'; end if;
  perform id from public.message_attachments where id=any(attachment_ids) order by id for update;
  if attachment_count<>(select count(*) from public.message_attachments where id=any(attachment_ids) and uploader_id=auth.uid() and conversation_id=room and message_id is null and uploaded_at is not null and removed_at is null and expiry>now()) then raise exception 'One or more attachments are unavailable'; end if;
  insert into public.messages(id,conversation_id,sender_id,parent_id,body,mention_ids)
    values(message,room,auth.uid(),parent,btrim(coalesce(content,'')),array(select distinct user_id from public.conversation_members where conversation_id=room and removed_at is null and user_id=any(mentions)))
    returning * into result;
  update public.message_attachments set message_id=message where id=any(attachment_ids);
  return result;
end $$;
create function public.edit_message(message uuid, content text, mentions uuid[] default '{}') returns void language plpgsql security definer set search_path='' as $$
begin
  update public.messages m set body=btrim(content),edited_at=now(),mention_ids=array(select distinct user_id from public.conversation_members where conversation_id=m.conversation_id and removed_at is null and user_id=any(mentions))
  where m.id=message and m.sender_id=auth.uid() and m.deleted_at is null and private.writable(m.conversation_id)
    and (btrim(content)<>'' or exists(select from public.message_attachments where message_id=m.id and removed_at is null));
  if not found then raise exception 'Message cannot be edited' using errcode='42501'; end if;
end $$;
create function public.remove_message(message uuid) returns void language plpgsql security definer set search_path='' as $$
declare target public.messages; moderator boolean;
begin
  select * into target from public.messages where id=message and deleted_at is null for update;
  if not found then return; end if;
  moderator := private.admin() and exists(select from public.spaces where id=target.conversation_id) and private.in_conversation(target.conversation_id);
  if (target.sender_id<>auth.uid() or not private.in_conversation(target.conversation_id)) and not moderator then raise exception 'Message cannot be removed' using errcode='42501'; end if;
  update public.messages set body='',mention_ids='{}',deleted_at=now() where id=message;
  update public.message_attachments set removed_at=now() where message_id=message and removed_at is null;
  if moderator and target.sender_id<>auth.uid() then perform private.audit('message.moderated',message::text); end if;
end $$;
create function public.set_reaction(message uuid, symbol text, enabled boolean) returns void language plpgsql security definer set search_path='' as $$
declare room uuid;
begin
  select conversation_id into room from public.messages where id=message and deleted_at is null;
  if not coalesce(private.writable(room),false) then raise exception 'Conversation unavailable' using errcode='42501'; end if;
  if symbol not in ('👍','❤️','😂','🎉','😮','😢','🔥','👀','🙌','✨') then raise exception 'Unsupported reaction'; end if;
  insert into public.message_reactions(message_id,conversation_id,user_id,emoji,active) values(message,room,auth.uid(),symbol,enabled)
    on conflict(message_id,user_id,emoji) do update set active=excluded.active;
end $$;
create function public.set_message_star(message uuid, enabled boolean) returns void language plpgsql security definer set search_path='' as $$
begin
  if not private.can_see_message(message) then raise exception 'Message unavailable' using errcode='42501'; end if;
  if enabled then insert into public.starred_messages(message_id,user_id) values(message,auth.uid()) on conflict do nothing;
  else delete from public.starred_messages where message_id=message and user_id=auth.uid(); end if;
end $$;
create function public.set_message_pin(message uuid, enabled boolean) returns void language plpgsql security definer set search_path='' as $$
declare room uuid;
begin
  select conversation_id into room from public.messages where id=message and deleted_at is null;
  if not coalesce(private.writable(room),false) then raise exception 'Conversation unavailable' using errcode='42501'; end if;
  insert into public.pinned_messages(message_id,conversation_id,user_id,active) values(message,room,auth.uid(),enabled)
    on conflict(message_id) do update set active=excluded.active,user_id=excluded.user_id;
end $$;
create function public.mark_read(room uuid, through_message uuid) returns void language plpgsql security definer set search_path='' as $$
declare stamp timestamptz;
begin
  if not private.in_conversation(room) then return; end if;
  select created_at into stamp from public.messages where id=through_message and conversation_id=room;
  if stamp is null then return; end if;
  insert into public.message_reads values(room,auth.uid(),stamp)
    on conflict(conversation_id,user_id) do update set read_at=greatest(public.message_reads.read_at,excluded.read_at);
end $$;
create function public.room_summary() returns table(conversation_id uuid, unread bigint, last_message timestamptz, read_at timestamptz) language sql stable security invoker set search_path='' as $$
  select c.id,count(m.id) filter(where m.sender_id<>auth.uid() and m.created_at>coalesce(r.read_at,'-infinity')),max(m.created_at),r.read_at
  from public.conversation_members cm join public.conversations c on c.id=cm.conversation_id
  left join public.message_reads r on r.conversation_id=c.id and r.user_id=auth.uid()
  left join public.messages m on m.conversation_id=c.id and m.parent_id is null and m.deleted_at is null
  where cm.user_id=auth.uid() and cm.removed_at is null and c.deleted_at is null
  group by c.id,r.read_at
$$;
create function public.message_page(room uuid, parent uuid default null, before_time timestamptz default null, before_id uuid default null) returns setof public.messages language sql stable security invoker set search_path='' as $$
 select m.* from public.messages m where m.conversation_id=room and m.parent_id is not distinct from parent
 and (before_time is null or (m.created_at,m.id)<(before_time,before_id)) order by m.created_at desc,m.id desc limit 40
$$;
create function public.search_messages(query text default '', room uuid default null, mode text default 'search', before_time timestamptz default null, before_id uuid default null) returns setof public.messages language sql stable security invoker set search_path='' as $$
  select m.* from public.messages m where m.deleted_at is null and (room is null or m.conversation_id=room)
    and (before_time is null or (m.created_at,m.id)<(before_time,before_id))
    and case mode
      when 'mentions' then m.mention_ids @> array[auth.uid()]
      when 'starred' then exists(select from public.starred_messages s where s.message_id=m.id and s.user_id=auth.uid())
      when 'pinned' then exists(select from public.pinned_messages p where p.message_id=m.id and p.active)
      when 'links' then exists(select from regexp_matches(m.body,'https?://[^[:space:]<>"'']+','gi') link where query='' or strpos(lower(link[1]),lower(query))>0)
      else char_length(query) between 1 and 200 and m.search_vector @@ websearch_to_tsquery('simple',query)
    end order by m.created_at desc,m.id desc limit 40
$$;
create function public.thread_counts(message_ids uuid[]) returns table(parent_id uuid,replies bigint) language sql stable security invoker set search_path='' as $$
  select m.parent_id,count(*) from public.messages m where m.parent_id=any(message_ids) and m.deleted_at is null group by m.parent_id
$$;

with defaults(name,description,icon) as (values('General','The place for everyday conversations.','#'),('Projects','Share ideas and work in progress.','✦')),
rooms as (insert into public.conversations(kind,title) select 'space',name from defaults returning id,title)
insert into public.spaces select rooms.id,defaults.name,defaults.description,defaults.icon,true from rooms join defaults on defaults.name=rooms.title;

do $$ declare f record;
begin
  for f in select oid::regprocedure as signature,pronamespace from pg_proc where (pronamespace='private'::regnamespace and proname=any(array['active','admin','in_conversation','writable','can_see_message','audit','google_identity','enroll','bootstrap_admin']))
    or (pronamespace='public'::regnamespace and proname=any(array[
      'membership','redeem_invite','create_invite','revoke_invite','admin_member','admin_members','update_profile','touch_activity',
      'set_notification_preference','manage_space','change_space_member','start_conversation','conversation_preferences','send_message',
      'edit_message','remove_message','set_reaction','set_message_star','set_message_pin','mark_read','room_summary','message_page','search_messages','thread_counts'
    ]))
  loop
    execute format('revoke all on function %s from public,anon,authenticated',f.signature);
    if f.pronamespace='public'::regnamespace then execute format('grant execute on function %s to authenticated',f.signature); end if;
  end loop;
end $$;
grant execute on function private.active(),private.admin(),private.in_conversation(uuid),private.can_see_message(uuid) to authenticated;

alter publication supabase_realtime add table public.conversation_members,public.conversations,public.messages,public.message_reactions,public.message_attachments,public.pinned_messages,public.profiles;
