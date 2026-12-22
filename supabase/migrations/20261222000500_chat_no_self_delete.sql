-- Un message envoyé dans le chat public ne peut plus être supprimé par son auteur ; la modération garde la main
create or replace function public.chat_delete(p_id bigint) returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Un message envoyé ne peut pas être supprimé.'; end if;
  update chat_messages set hidden = true where id = p_id;
end $$;
