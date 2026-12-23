-- La règle « on ne peut redemander que quelqu'un qui a déjà terminé une mission chez soi »
-- n'existait que dans l'écran : la fonction qui la vérifie était écrite mais jamais appelée.
create or replace function public.check_wanted() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.wanted_worker is null then
    new.wanted_until := null;
    return new;
  end if;
  if new.wanted_worker = new.requester then
    raise exception 'Vous ne pouvez pas vous redemander vous-même';
  end if;
  if not public.deja_intervenu(new.wanted_worker, new.requester) then
    raise exception 'Vous ne pouvez redemander qu''une personne ayant déjà terminé une mission chez vous';
  end if;
  if exists (select 1 from profiles p where p.id = new.wanted_worker
             and (p.excluded or p.closed_at is not null)) then
    raise exception 'Cette personne n''est plus disponible sur Confia';
  end if;
  -- La durée de réservation n'est pas au choix de celui qui publie : 24 h, pas plus.
  new.wanted_until := least(coalesce(new.wanted_until, now() + interval '24 hours'),
                            now() + interval '24 hours');
  if new.wanted_until <= now() then new.wanted_until := now() + interval '24 hours'; end if;
  return new;
end $$;
revoke execute on function public.check_wanted() from public, anon, authenticated;

create trigger check_wanted_on_mission before insert on public.missions
  for each row execute function public.check_wanted();
