-- 1. Plafond de prix : protège surtout de la faute de frappe (1500 tapé 150000).
alter table public.missions add constraint missions_prix_max check (price_cents <= 500000);
alter table public.offers   add constraint offers_prix_max   check (price_cents <= 500000);

-- 2. Créneau dans une fenêtre raisonnable.
alter table public.missions add constraint missions_creneau_raisonnable
  check (slot_start > created_at - interval '1 day' and slot_start < created_at + interval '1 year');

-- 3. L'annonce ne peut plus changer dès qu'une personne a postulé.
create or replace function public.freeze_mission() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (new.title, new.description, new.price_cents, new.category, new.city, new.slot_start, new.slot_end)
     is distinct from
     (old.title, old.description, old.price_cents, old.category, old.city, old.slot_start, old.slot_end)
     and exists (select 1 from offers o where o.mission_id = old.id and o.status in ('pending','accepted'))
  then
    raise exception 'Des personnes ont déjà postulé : annulez cette demande et republiez-la si vous voulez la modifier.';
  end if;
  return new;
end $$;
revoke execute on function public.freeze_mission() from public, anon, authenticated;

create trigger freeze_mission_after_offers
  before update on public.missions
  for each row execute function public.freeze_mission();

-- 4. Limites de taille et de type sur les fichiers déposés (appliqué via storage.buckets).
