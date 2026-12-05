begin;

alter table public.user_settings add column notification_sounds boolean not null default true;

create function public.set_notification_sounds(enabled boolean) returns void
language sql security definer set search_path='' as $$
  update public.user_settings set notification_sounds=enabled
  where user_id=auth.uid() and private.active() and enabled is not null
$$;
revoke all on function public.set_notification_sounds(boolean) from public,anon,authenticated;
grant execute on function public.set_notification_sounds(boolean) to authenticated;

-- Both tables already have self-only SELECT policies. Publish changes so other
-- sessions see preference and unread updates without exposing them to peers.
alter publication supabase_realtime add table public.user_settings, public.message_reads;

create or replace function public.set_reaction(message uuid, symbol text, enabled boolean) returns void language plpgsql security definer set search_path='' as $$
declare room uuid;
begin
  select conversation_id into room from public.messages where id=message and deleted_at is null;
  if not coalesce(private.writable(room),false) then raise exception 'Conversation unavailable' using errcode='42501'; end if;
  if symbol is null or symbol not in (
    '😀','😃','😄','😁','😂','🤣','😊','🙂','🙃','😉',
    '😍','🥰','😘','😎','🤩','🥳','🤔','🤨','😐','🙄',
    '😏','😬','😮','😱','😢','😭','😤','😡','💀','🤡',
    '👍','👎','👏','🙌','🙏','✌️','🤝','💪','👀','❤️',
    '💔','🔥','💯','🎉','✨','✅','❌','🚀','🎮','🗿'
  ) then raise exception 'Unsupported reaction'; end if;
  insert into public.message_reactions(message_id,conversation_id,user_id,emoji,active) values(message,room,auth.uid(),symbol,enabled)
    on conflict(message_id,user_id,emoji) do update set active=excluded.active;
end $$;

commit;
