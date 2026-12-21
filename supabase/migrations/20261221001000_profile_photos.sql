-- Photo de profil obligatoire (stockage public « avatars »), retrait possible par l'admin
alter table public.profiles add column avatar_url text;
grant update (avatar_url) on public.profiles to authenticated;
insert into storage.buckets (id, name, public) values ('avatars', 'avatars', true) on conflict do nothing;
create policy "photo profil dépôt" on storage.objects for insert to authenticated
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);
create or replace function public.admin_remove_avatar(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Admin uniquement'; end if;
  update profiles set avatar_url = null where id = p_user;
end $$;
revoke execute on function public.admin_remove_avatar(uuid) from public, anon;
grant execute on function public.admin_remove_avatar(uuid) to authenticated;
-- admin_user_info renvoie aussi avatar_url
