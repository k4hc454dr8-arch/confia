-- « Je veux que ce soit la même personne qui revienne. »
-- La demande lui est réservée 24 h : lui seul la voit. Il accepte, refuse, ou propose un autre tarif.
alter table public.missions
  add column if not exists wanted_worker uuid references public.profiles(id),
  add column if not exists wanted_until timestamptz,
  add column if not exists wanted_answer text
    check (wanted_answer is null or wanted_answer in ('refuse','autre_prix'));

create index if not exists missions_wanted_worker_idx on public.missions(wanted_worker)
  where wanted_worker is not null;

create or replace function public.deja_intervenu(p_worker uuid, p_requester uuid default auth.uid())
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from jobs j
    where j.worker = p_worker and j.requester = p_requester and j.status = 'released')
$$;
revoke execute on function public.deja_intervenu(uuid, uuid) from public, anon;
grant execute on function public.deja_intervenu(uuid, uuid) to authenticated;

alter policy "missions lisibles" on public.missions using (
  wanted_worker is null or wanted_until is null or wanted_until < now()
  or requester = (select auth.uid()) or wanted_worker = (select auth.uid()));

alter policy "postuler" on public.offers with check (
  worker = (select auth.uid()) and can_work() and status = 'pending'
  and exists (select 1 from missions m where m.id = offers.mission_id and m.status = 'open'
      and m.requester <> (select auth.uid())
      and (m.wanted_worker is null or m.wanted_until is null or m.wanted_until < now()
           or m.wanted_worker = (select auth.uid()))));

create or replace function public.notify_wanted() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.wanted_worker is not null and new.wanted_until > now() then
    perform notify_call(jsonb_build_object('type', 'wanted', 'id', new.id));
  end if;
  return new;
end $$;
revoke execute on function public.notify_wanted() from public, anon, authenticated;

create trigger notify_wanted_on_insert after insert on public.missions
  for each row execute function public.notify_wanted();

create or replace function public.wanted_refuse(p_mission bigint, p_raison text default null)
returns void language plpgsql security definer set search_path = public as $$
declare m missions;
begin
  select * into m from missions where id = p_mission for update;
  if not found or m.wanted_worker <> auth.uid() then raise exception 'Demande introuvable'; end if;
  if m.wanted_until < now() then return; end if;
  update missions set wanted_until = now() - interval '1 second', wanted_answer = 'refuse' where id = p_mission;
  perform notify_call(jsonb_build_object('type', 'wanted_refuse', 'id', p_mission,
    'raison', left(coalesce(p_raison, ''), 200)));
end $$;
revoke execute on function public.wanted_refuse(bigint, text) from public, anon;
grant execute on function public.wanted_refuse(bigint, text) to authenticated;
