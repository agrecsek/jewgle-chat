insert into storage.buckets(id,name,public,file_size_limit)
  values ('jewgle-media','jewgle-media',false,52428800),('jewgle-avatars','jewgle-avatars',false,131072);

alter table public.profiles add column avatar_revision timestamptz;
create function private.asset_read(path text) returns boolean language sql stable security definer set search_path='' as $$
  select exists(select from public.message_attachments a where a.object_path=path and a.uploaded_at is not null
    and a.removed_at is null and private.in_conversation(a.conversation_id)
    and ((a.message_id is null and a.uploader_id=auth.uid() and a.expiry>now()) or private.can_see_message(a.message_id)))
$$;
revoke all on function private.asset_read(text) from public,anon,authenticated;
grant execute on function private.asset_read(text) to authenticated;
create policy private_media_download on storage.objects for select to authenticated using (
  bucket_id='jewgle-media' and private.asset_read(name)
);
create policy private_avatar_download on storage.objects for select to authenticated using (
  bucket_id='jewgle-avatars' and (select private.active())
  and exists(select from public.profiles p where p.avatar_path=name)
);

create function private.storage_consumption() returns bigint language sql stable security definer set search_path='' as $$
  select coalesce((select sum(bytes) from public.message_attachments where purged_at is null),0)
    +coalesce((select sum((metadata->>'size')::bigint) from storage.objects where bucket_id='jewgle-avatars'),0)
$$;
create function public.reserve_upload(actor uuid, room uuid, original_name text, size_bytes integer, caption_text text default '', pixel_style boolean default false)
returns public.message_attachments language plpgsql security definer set search_path='' as $$
declare config public.app_settings; file_id uuid := gen_random_uuid(); original text; suffix text; media text; class text; max_bytes integer; result public.message_attachments;
begin
  if not exists(select from public.conversation_members cm join private.accounts account on account.id=cm.user_id
    join public.conversations c on c.id=cm.conversation_id where cm.user_id=actor and cm.conversation_id=room
    and cm.removed_at is null and account.disabled_at is null and c.archived_at is null and c.deleted_at is null) then
    raise exception 'Conversation unavailable' using errcode='42501';
  end if;
  original := btrim(regexp_replace(regexp_replace(original_name, '[[:cntrl:]/\\]', '_', 'g'),'[‪-‮⁦-⁩]','','g'));
  suffix := lower(substring(original from '\.([a-zA-Z0-9]{1,8})$'));
  perform pg_advisory_xact_lock(917335);
  select * into config from public.app_settings where id;
  if suffix is null or not (suffix=any(config.allowed_extensions)) then raise exception 'File type is not allowed'; end if;
  if char_length(original)>180 then original := left(original,179-char_length(suffix))||'.'||suffix; end if;
  media := case suffix
    when 'jpg' then 'image/jpeg' when 'jpeg' then 'image/jpeg' when 'png' then 'image/png'
    when 'webp' then 'image/webp' when 'gif' then 'image/gif'
    when 'mp4' then 'video/mp4' when 'mov' then 'video/quicktime' when 'webm' then 'video/webm'
    when 'mp3' then 'audio/mpeg' when 'wav' then 'audio/wav' when 'ogg' then 'audio/ogg'
    when 'm4a' then 'audio/mp4' when 'flac' then 'audio/flac' when 'pdf' then 'application/pdf'
    else 'application/octet-stream' end;
  class := case when media like 'image/%' then 'image' when media like 'video/%' then 'video' when media like 'audio/%' then 'audio'
    when suffix in ('pdf','doc','docx','xls','xlsx','ppt','pptx','txt','md','csv') then 'document' else 'file' end;
  max_bytes := case class when 'image' then config.image_bytes when 'video' then config.video_bytes else config.file_bytes end;
  if size_bytes is null or size_bytes<1 or size_bytes>max_bytes then raise exception 'File exceeds the configured size limit'; end if;
  if private.storage_consumption()+size_bytes>config.storage_budget then raise exception 'Application storage budget reached'; end if;
  if (select count(*) from public.message_attachments where uploader_id=actor and created_at>now()-interval '1 hour')>=50 then raise exception 'Upload rate limit reached'; end if;
  insert into public.message_attachments(id,conversation_id,uploader_id,object_path,filename,media_type,category,bytes,caption,pixelated)
    values(file_id,room,actor,room::text||'/'||file_id::text,original,media,class,size_bytes,coalesce(caption_text,''),pixel_style and class='image')
    returning * into result;
  return result;
end $$;
create function public.cancel_upload(file_id uuid) returns void language sql security definer set search_path='' as $$
  update public.message_attachments set removed_at=now() where id=file_id and uploader_id=auth.uid()
    and message_id is null and removed_at is null and private.active()
$$;
create function public.remove_attachment(file_id uuid) returns void language plpgsql security definer set search_path='' as $$
declare asset public.message_attachments; moderator boolean;
begin
  select * into asset from public.message_attachments where id=file_id and removed_at is null for update;
  if not found then return; end if;
  moderator := private.admin() and exists(select from public.spaces s where s.id=asset.conversation_id and private.in_conversation(s.id));
  if not ((asset.uploader_id=auth.uid() and private.in_conversation(asset.conversation_id)) or moderator) then raise exception 'Attachment cannot be removed' using errcode='42501'; end if;
  update public.message_attachments set removed_at=now() where id=file_id;
  if moderator then perform private.audit('attachment.removed',file_id::text); end if;
end $$;
create function public.media_page(room uuid, category_value text default 'all', query text default '', before_time timestamptz default null, before_id uuid default null, ascending boolean default false)
returns setof public.message_attachments language sql stable security invoker set search_path='' as $$
  select a.* from public.message_attachments a join public.messages m on m.id=a.message_id
    where a.conversation_id=room and a.removed_at is null and m.deleted_at is null
    and (category_value='all' or a.category=category_value)
    and (query='' or strpos(lower(a.filename||' '||a.caption),lower(query))>0)
    and (before_time is null or case when ascending then (a.created_at,a.id)>(before_time,before_id) else (a.created_at,a.id)<(before_time,before_id) end)
    order by case when ascending then a.created_at end,case when ascending then a.id end,
      case when not ascending then a.created_at end desc,case when not ascending then a.id end desc limit 40
$$;

create function public.admin_storage() returns table(used_bytes bigint,budget_bytes bigint,shared_files jsonb) language plpgsql stable security definer set search_path='' as $$
begin
  if not private.admin() then raise exception 'Administrator required' using errcode='42501'; end if;
  return query select private.storage_consumption(),storage_budget,coalesce((select jsonb_agg(to_jsonb(a)) from
    (select a.id,a.conversation_id,a.filename,a.bytes,s.name as room_name from public.message_attachments a
    join public.spaces s on s.id=a.conversation_id where private.in_conversation(s.id) and a.removed_at is null and a.message_id is not null
    order by a.bytes desc limit 25) a),'[]'::jsonb) from public.app_settings where id;
end $$;
create function public.update_app_settings(registrations boolean, image_limit integer, file_limit integer, video_limit integer, per_message integer, total_budget bigint, extensions_allowed text[])
returns void language plpgsql security definer set search_path='' as $$
begin
  if not private.admin() then raise exception 'Administrator required' using errcode='42501'; end if;
  if extensions_allowed is null or cardinality(extensions_allowed)=0 or not extensions_allowed <@ array['jpg','jpeg','png','webp','gif','mp4','webm','mov','mp3','wav','ogg','m4a','flac','pdf','doc','docx','xls','xlsx','ppt','pptx','zip','txt','md','csv','json','py','js','ts','tsx','jsx','css','html','svg','xml','sql','rs','go','java','c','cpp','sh','yaml','yml','toml','log'] then raise exception 'Unsupported file extension'; end if;
  perform pg_advisory_xact_lock(917335);
  update public.app_settings set registrations_open=registrations,image_bytes=image_limit,file_bytes=file_limit,video_bytes=video_limit,attachments_per_message=per_message,storage_budget=total_budget,allowed_extensions=extensions_allowed where id;
  perform private.audit('settings.updated',null);
end $$;
create function public.export_space(room uuid, before_time timestamptz default null, before_id uuid default null)
returns setof public.messages language plpgsql stable security definer set search_path='' as $$
begin
  if not private.admin() or not private.in_conversation(room) or not exists(select from public.spaces where id=room) then
    raise exception 'Shared-space administrator membership required' using errcode='42501';
  end if;
  return query select m.* from public.messages m where m.conversation_id=room and m.deleted_at is null
    and (before_time is null or (m.created_at,m.id)<(before_time,before_id)) order by m.created_at desc,m.id desc limit 200;
end $$;

-- Runs inside the trusted Storage transaction with the actual stored byte count.
create function private.verify_storage_write() returns trigger language plpgsql security definer set search_path='' as $$
declare record_row public.message_attachments; actual bigint := coalesce((new.metadata->>'size')::bigint,0); previous bigint := 0;
begin
  if new.bucket_id='jewgle-media' then
    if tg_op<>'INSERT' then raise exception 'Media objects are immutable'; end if;
    select * into record_row from public.message_attachments where object_path=new.name for update;
    if not found or record_row.removed_at is not null or record_row.expiry<=now() or record_row.uploaded_at is not null
      or actual<>record_row.bytes or lower(coalesce(new.metadata->>'mimetype',''))<>record_row.media_type then
      raise exception 'Object does not match an active upload reservation';
    end if;
    if not exists(select from public.conversation_members cm join private.accounts account on account.id=cm.user_id
      join public.conversations c on c.id=cm.conversation_id where cm.user_id=record_row.uploader_id and cm.conversation_id=record_row.conversation_id
      and cm.removed_at is null and account.disabled_at is null and c.archived_at is null and c.deleted_at is null) then raise exception 'Upload access revoked'; end if;
    update public.message_attachments set uploaded_at=now() where id=record_row.id;
  elsif new.bucket_id='jewgle-avatars' then
    perform pg_advisory_xact_lock(917335);
    if tg_op='UPDATE' then
      previous := coalesce((old.metadata->>'size')::bigint,0);
    else
      select coalesce((select (metadata->>'size')::bigint from storage.objects where bucket_id=new.bucket_id and name=new.name),0) into previous;
    end if;
    if actual<1 or actual>131072 or new.metadata->>'mimetype'<>'image/webp'
      or new.name !~ '^[0-9a-f-]{36}\.webp$'
      or not exists(select from private.accounts where id::text=split_part(new.name,'.',1) and disabled_at is null) then raise exception 'Invalid avatar'; end if;
    if actual>previous and private.storage_consumption()-previous+actual>(select storage_budget from public.app_settings where id) then raise exception 'Application storage budget reached'; end if;
    update public.profiles set avatar_path=new.name,avatar_revision=now() where id::text=split_part(new.name,'.',1);
  end if;
  return new;
end $$;
create trigger jewgle_storage_guard before insert or update of metadata on storage.objects for each row
  when (new.bucket_id in ('jewgle-media','jewgle-avatars')) execute function private.verify_storage_write();

create function public.claim_media_cleanup() returns table(id uuid,object_path text) language plpgsql security definer set search_path='' as $$
begin
  -- Reservations past expiry can never attach or create an object again. Grace protects in-flight uploads.
  return query select a.id,a.object_path from public.message_attachments a where a.purged_at is null
    and ((a.removed_at<now()-interval '10 minutes') or (a.message_id is null and a.expiry<now()-interval '10 minutes'))
    order by a.created_at limit 100;
end $$;
create function public.finish_media_cleanup(file_ids uuid[]) returns void language sql security definer set search_path='' as $$
  update public.message_attachments a set purged_at=now() where a.id=any(file_ids) and a.purged_at is null
    and ((a.removed_at<now()-interval '10 minutes') or (a.message_id is null and a.expiry<now()-interval '10 minutes'))
    and not exists(select from storage.objects where bucket_id='jewgle-media' and name=a.object_path)
$$;
revoke all on function private.storage_consumption(),private.verify_storage_write() from public,anon,authenticated;
revoke all on function public.claim_media_cleanup(),public.finish_media_cleanup(uuid[]) from public,anon,authenticated;
grant execute on function public.claim_media_cleanup(), public.finish_media_cleanup(uuid[]) to service_role;

do $$ declare f record;
begin
  for f in select oid::regprocedure as signature from pg_proc where pronamespace='public'::regnamespace
    and proname=any(array['cancel_upload','remove_attachment','media_page','admin_storage','update_app_settings','export_space'])
  loop
    execute format('revoke all on function %s from public,anon,authenticated',f.signature);
    execute format('grant execute on function %s to authenticated',f.signature);
  end loop;
end $$;

revoke all on function public.reserve_upload(uuid,uuid,text,integer,text,boolean) from public,anon,authenticated;
grant execute on function public.reserve_upload(uuid,uuid,text,integer,text,boolean) to service_role;
