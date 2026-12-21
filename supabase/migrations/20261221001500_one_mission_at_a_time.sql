-- Un intervenant : une seule mission à la fois, et au moins 20 minutes libres entre deux missions.
-- Missions qui comptent : acceptées (attente de paiement) ou payées (à réaliser).

create or replace function public.worker_busy(p_worker uuid, p_start timestamptz, p_end timestamptz, p_except bigint default null)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from jobs j join missions m on m.id = j.mission_id
    where j.worker = p_worker
      and j.status in ('awaiting_payment', 'paid')
      and m.id is distinct from p_except
      and m.slot_start < p_end + interval '20 minutes'
      and m.slot_end > p_start - interval '20 minutes'
  )
$$;
revoke execute on function public.worker_busy(uuid, timestamptz, timestamptz, bigint) from public, anon, authenticated;

-- Postuler : refusé si le créneau touche une mission déjà acceptée (moins de 20 min d'écart)
create or replace function public.check_offer_slot() returns trigger
language plpgsql security definer set search_path = public as $$
declare m missions;
begin
  select * into m from missions where id = new.mission_id;
  if public.worker_busy(new.worker, m.slot_start, m.slot_end) then
    raise exception 'Vous avez déjà une mission sur ce créneau. Il faut au moins 20 minutes libres entre deux missions.';
  end if;
  return new;
end $$;
drop trigger if exists offers_slot_check on public.offers;
create trigger offers_slot_check before insert on public.offers for each row execute function public.check_offer_slot();

-- Accepter un intervenant : on revérifie, puis ses autres candidatures en conflit sont retirées automatiquement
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
          case when m.category in ('menage','repassage','bricolage','peinture','montage','demenagement','jardin','travaux')
               then 'photo' else 'code' end,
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
