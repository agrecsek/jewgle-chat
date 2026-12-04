begin;

-- Storage probes INSERT/UPSERT permissions in a transaction that it rolls
-- back. Probe metadata describes the request, not the bytes written to Storage.
-- Check at commit so only the final, persisted object can complete a reservation.
create or replace function private.verify_storage_write() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  reservation public.message_attachments;
  actual_size bigint;
  actual_type text := lower(new.metadata->>'mimetype');
  previous_size bigint := 0;
begin
  if tg_op='UPDATE' then
    if old.bucket_id is distinct from new.bucket_id or old.name is distinct from new.name then
      raise exception 'Jewgle storage objects cannot be moved';
    end if;
    if new.bucket_id='jewgle-media' then raise exception 'Media objects are immutable'; end if;
    previous_size := coalesce((old.metadata->>'size')::bigint,0);
  end if;

  -- A replacement can schedule removal of the prior bytes before commit.
  -- Validate real replacements early. Their permission probe has neither field.
  if tg_when='BEFORE' and not coalesce(new.metadata ?| array['size','eTag'],false) then return new; end if;

  if (new.metadata->>'size') ~ '^[0-9]{1,12}$' then
    actual_size := (new.metadata->>'size')::bigint;
  end if;

  if new.bucket_id='jewgle-media' then
    select * into reservation from public.message_attachments where object_path=new.name for update;
    if not found or reservation.removed_at is not null or reservation.expiry<=clock_timestamp()
      or reservation.uploaded_at is not null then
      raise exception 'Object does not match an active upload reservation'
        using detail='Reservation missing, expired, cancelled, or already used.';
    end if;
    if actual_size is distinct from reservation.bytes or actual_type is distinct from reservation.media_type then
      raise exception 'Object size or MIME type does not match its upload reservation';
    end if;
    if not exists(
      select from public.conversation_members cm join private.accounts account on account.id=cm.user_id
      join public.conversations c on c.id=cm.conversation_id
      where cm.user_id=reservation.uploader_id and cm.conversation_id=reservation.conversation_id
        and cm.removed_at is null and account.disabled_at is null
        and c.archived_at is null and c.deleted_at is null
    ) then
      raise exception 'Upload access revoked';
    end if;
    if tg_when='BEFORE' then return new; end if;
    update public.message_attachments set uploaded_at=clock_timestamp() where id=reservation.id;
  elsif new.bucket_id='jewgle-avatars' then
    perform pg_advisory_xact_lock(917335);
    if tg_when='BEFORE' and tg_op='INSERT' then
      -- Storage's final upsert runs BEFORE INSERT even when it updates an avatar.
      select coalesce((select (o.metadata->>'size')::bigint from storage.objects o
        where o.bucket_id=new.bucket_id and o.name=new.name),0) into previous_size;
    end if;
    if actual_size is null or actual_size<1 or actual_size>131072
      or actual_type is distinct from 'image/webp'
      or new.name !~ '^[0-9a-f-]{36}\.webp$'
      or not exists(select from private.accounts where id::text=split_part(new.name,'.',1) and disabled_at is null) then
      raise exception 'Invalid avatar';
    end if;
    -- BEFORE still sees the previous avatar size. AFTER sees the new size.
    if actual_size>previous_size and private.storage_consumption() +
      (case when tg_when='BEFORE' then actual_size-previous_size else 0 end)
      >(select storage_budget from public.app_settings where id) then
      raise exception 'Application storage budget reached';
    end if;
    if tg_when='BEFORE' then return new; end if;
    update public.profiles set avatar_path=new.name,avatar_revision=clock_timestamp()
    where id::text=split_part(new.name,'.',1);
  end if;
  return null;
end $$;

-- Keep the existing BEFORE trigger to reject bad final metadata promptly.
-- The deferred triggers require verified metadata even if the probe shape commits.
create constraint trigger jewgle_storage_commit_guard
after insert on storage.objects deferrable initially deferred for each row
when (new.bucket_id in ('jewgle-media','jewgle-avatars'))
execute function private.verify_storage_write();

create trigger jewgle_storage_identity_guard
before update of bucket_id, name on storage.objects for each row
when (old.bucket_id in ('jewgle-media','jewgle-avatars') or new.bucket_id in ('jewgle-media','jewgle-avatars'))
execute function private.verify_storage_write();

create constraint trigger jewgle_storage_update_guard
after update of metadata, bucket_id, name on storage.objects deferrable initially deferred for each row
when (old.bucket_id in ('jewgle-media','jewgle-avatars') or new.bucket_id in ('jewgle-media','jewgle-avatars'))
execute function private.verify_storage_write();

-- Some Storage API versions can return success even if a deferred check
-- rolls back the final write. The Edge Function confirms the committed row.
create function public.confirm_media_upload(actor uuid, file_id uuid) returns timestamptz
language sql stable security definer set search_path='' as $$
  select a.uploaded_at
  from public.message_attachments a
  join storage.objects o on o.bucket_id='jewgle-media' and o.name=a.object_path
  join public.conversation_members cm on cm.conversation_id=a.conversation_id and cm.user_id=a.uploader_id
  join private.accounts account on account.id=a.uploader_id
  join public.conversations c on c.id=a.conversation_id
  where a.id=file_id and a.uploader_id=actor and a.removed_at is null and a.expiry>now()
    and a.uploaded_at is not null and a.message_id is null
    and cm.removed_at is null and account.disabled_at is null
    and c.archived_at is null and c.deleted_at is null
$$;
revoke all on function public.confirm_media_upload(uuid,uuid) from public,anon,authenticated;
grant execute on function public.confirm_media_upload(uuid,uuid) to service_role;

commit;
