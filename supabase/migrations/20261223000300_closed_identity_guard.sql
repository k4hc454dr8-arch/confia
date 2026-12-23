-- Garde-fou dans la base : une identité fermée après un carton ne peut plus revenir,
-- quelle que soit la fonction qui écrit l'empreinte.
-- Les deux tables ne nomment pas leur colonne de la même façon.
create or replace function public.block_closed_identity() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.identity_hash is not null
     and exists (select 1 from public.closed_identities c where c.identity_hash = new.identity_hash) then
    new.identity_hash := null;
    if tg_table_name = 'signups' then new.status := 'duplicate';
    else new.identity_status := 'duplicate';
    end if;
  end if;
  return new;
end $$;

create trigger block_closed_identity_private
  before insert or update of identity_hash on public.profiles_private
  for each row execute function public.block_closed_identity();

create trigger block_closed_identity_signup
  before insert or update of identity_hash on public.signups
  for each row execute function public.block_closed_identity();
