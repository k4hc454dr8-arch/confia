-- Nouvelles catégories (22/12/2026). La règle photo / code est dans photo_category, à garder identique à PHOTO_CATS dans web/app.js
alter table public.missions drop constraint missions_category_check;
alter table public.missions add constraint missions_category_check check (category in (
  'menage','repassage','repas','courses','grand_menage','vitres','rangement','absence',
  'travaux','bricolage','peinture','montage','pose','reparation',
  'jardin','tonte','haies','feuilles','terrasse','lavage_auto',
  'demenagement','porter','livraison','dechetterie',
  'compagnie','sortie','rdv','lecture','visite',
  'animaux','chien','garde_animaux','nourrir',
  'info','ordinateur','internet','demarches',
  'cours','administratif','autre'));

create or replace function public.photo_category(c text) returns boolean
language sql immutable set search_path = public as $$
  select c in ('menage','repassage','grand_menage','vitres','rangement','absence',
    'travaux','bricolage','peinture','montage','pose','reparation',
    'jardin','tonte','haies','feuilles','terrasse','lavage_auto',
    'demenagement','porter','dechetterie','garde_animaux','nourrir')
$$;
revoke execute on function public.photo_category(text) from public, anon, authenticated;

create or replace function public.accept_offer(p_offer bigint) returns bigint
language plpgsql security definer set search_path = public as $$
declare o offers; m missions; j bigint;
begin
  select * into o from offers where id = p_offer for update;
  if not found or o.status <> 'pending' then raise exception 'Offre indisponible'; end if;
  select * into m from missions where id = o.mission_id for update;
  if m.requester <> auth.uid() then raise exception 'Cette mission ne vous appartient pas'; end if;
  if m.status <> 'open' then raise exception 'Mission déjà attribuée'; end if;
  if not public.is_verified(auth.uid()) then raise exception 'Compte non vérifié'; end if;
  -- verrou sur l'intervenant : deux demandeurs ne peuvent pas l'accepter en même temps sur des créneaux proches
  perform pg_advisory_xact_lock(hashtext(o.worker::text));
  if public.worker_busy(o.worker, m.slot_start, m.slot_end) then
    update offers set status = 'withdrawn' where id = o.id;
    raise exception 'Ce prestataire vient d''accepter une autre mission sur ce créneau. Choisissez un autre candidat.';
  end if;

  insert into jobs(mission_id, offer_id, requester, worker, validation, price_cents, fee_cents)
  values (m.id, o.id, m.requester, o.worker,
          case when public.photo_category(m.category) then 'photo' else 'code' end,
          o.price_cents, round(o.price_cents * 0.15))
  returning id into j;

  insert into job_secrets(job_id, code) values (j, lpad(((get_byte(extensions.gen_random_bytes(2),0)*256 + get_byte(extensions.gen_random_bytes(2),1)) % 10000)::text, 4, '0'));
  update offers set status = case when id = o.id then 'accepted' else 'refused' end
    where mission_id = m.id and status = 'pending';
  update missions set status = 'assigned' where id = m.id;

  -- ses autres candidatures sur un créneau qui chevauche (ou à moins de 20 min) sont retirées
  update offers set status = 'withdrawn'
  where worker = o.worker and status = 'pending' and id <> o.id
    and mission_id in (select id from missions
                       where slot_start < m.slot_end + interval '20 minutes'
                         and slot_end > m.slot_start - interval '20 minutes');
  return j;
end $$;
revoke execute on function public.accept_offer(bigint) from public, anon;
grant execute on function public.accept_offer(bigint) to authenticated;
