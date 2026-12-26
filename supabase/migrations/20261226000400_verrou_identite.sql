-- GRAVE : un compte vérifié (ou exclu) pouvait refaire le contrôle avec la pièce d'un ami. Son identité changeait,
-- l'ancienne était libérée, et une personne exclue pouvait se réinscrire. Une identité vérifiée ne change plus,
-- et ne s'efface qu'à la fermeture du compte (closed_identities prend alors le relais).
create function public.verrou_identite() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.identity_hash is not null and new.identity_hash is distinct from old.identity_hash
     and exists (select 1 from profiles where id = old.id and closed_at is null) then
    raise exception 'Identité déjà vérifiée : elle ne peut pas être remplacée.'; end if;
  return new;
end $$;
create trigger verrou_identite before update on public.profiles_private for each row execute function public.verrou_identite();
revoke execute on function public.verrou_identite() from public, anon, authenticated;
