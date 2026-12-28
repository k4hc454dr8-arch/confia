-- Déclaration annuelle aux impôts (DAC7) : ce que chaque intervenant a reçu, par trimestre.
-- Un compte fermé perd ses données personnelles, mais ses gains doivent quand même être déclarés :
-- on garde à part l'identité de ceux qui ont été payés, 10 ans, lisible par l'administrateur seulement.
create table if not exists public.fiscal_fermes (
  user_id uuid primary key, first_name text, last_name text, birthdate date, birth_city text, birth_country text,
  postal_address text, stripe_account_id text, closed_at timestamptz not null default now());
alter table public.fiscal_fermes enable row level security;
revoke all on public.fiscal_fermes from public, anon, authenticated;

create or replace function public.fiscal_garder() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from jobs where worker = old.id and transfer_id like 'tr%') then
    insert into fiscal_fermes(user_id, first_name, last_name, birthdate, birth_city, birth_country, postal_address, stripe_account_id)
      select old.id, old.first_name, last_name, birthdate, birth_city, birth_country, postal_address, stripe_account_id from profiles_private where id = old.id
      on conflict (user_id) do nothing;
  end if;
  delete from fiscal_fermes where closed_at < now() - interval '10 years';
  return new;
end $$;
revoke execute on function public.fiscal_garder() from public, anon, authenticated;
drop trigger if exists fiscal_garder on public.profiles;
create trigger fiscal_garder before update on public.profiles for each row
  when (old.closed_at is null and new.closed_at is not null) execute function public.fiscal_garder();

-- Une ligne par somme arrivée dans un porte-monnaie : mêmes calculs que common.ts. L'année est celle du jour où la personne peut en disposer.
create or replace function public.gains_annee(p_annee int, p_user uuid default null)
returns table(worker uuid, trimestre int, net bigint, frais bigint, contestee boolean) language sql stable security definer set search_path = public as $$
  select j.worker, extract(quarter from j.closed_at at time zone 'Europe/Paris')::int, x.net, x.frais, coalesce(j.banque = 'perdue', false)
  from jobs j cross join lateral (select case j.status when 'released' then j.price_cents - j.fee_cents
        when 'split' then j.price_cents / 2 - round(j.price_cents / 2 * 0.15) else round(j.price_cents * 0.15) end::bigint net,
      case j.status when 'released' then j.fee_cents when 'split' then round(j.price_cents / 2 * 0.15)
        else j.cancel_fee_cents - round(j.price_cents * 0.15) end::bigint frais) x
  where j.transfer_id like 'tr%' and (j.status in ('released', 'split') or (j.status = 'cancelled' and coalesce(j.cancel_fee_cents, 0) > 0))
    and extract(year from j.closed_at at time zone 'Europe/Paris') = p_annee and (p_user is null or j.worker = p_user)
$$;
revoke execute on function public.gains_annee(int, uuid) from public, anon, authenticated;

create or replace function public.recap_fiscal(p_annee int) returns json language plpgsql stable security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Admin uniquement'; end if;
  return coalesce((select json_agg(l order by l.nom, l.prenom) from (
    select g.worker id, coalesce(f.last_name, pp.last_name) nom, coalesce(f.first_name, p.first_name) prenom,
      coalesce(f.birthdate, pp.birthdate) naissance, coalesce(f.birth_city, pp.birth_city) ville, coalesce(f.birth_country, pp.birth_country) pays,
      coalesce(f.postal_address, pp.postal_address) adresse, coalesce(f.stripe_account_id, pp.stripe_account_id) compte, f.user_id is not null ferme,
      count(*) nombre, sum(g.net) net, sum(g.frais) frais, count(*) filter (where g.contestee) contestees,
      (select json_agg(json_build_object('n', coalesce(q.n, 0), 'net', coalesce(q.net, 0), 'frais', coalesce(q.frais, 0)) order by t)
        from generate_series(1, 4) t left join lateral (select count(*) n, sum(h.net) net, sum(h.frais) frais from gains_annee(p_annee, g.worker) h where h.trimestre = t) q on true) trimestres
    from gains_annee(p_annee) g join profiles p on p.id = g.worker join profiles_private pp on pp.id = g.worker left join fiscal_fermes f on f.user_id = g.worker
    group by g.worker, f.user_id, p.id, pp.id) l), '[]');
end $$;
revoke execute on function public.recap_fiscal(int) from public, anon;
grant execute on function public.recap_fiscal(int) to authenticated;

create or replace function public.mes_gains(p_annee int) returns json language sql stable security definer set search_path = public as $$
  select json_build_object('nombre', count(*), 'net', coalesce(sum(net), 0), 'frais', coalesce(sum(frais), 0),
    'trimestres', (select json_agg(coalesce(q.s, 0) order by t) from generate_series(1, 4) t left join lateral (select sum(h.net) s from gains_annee(p_annee, auth.uid()) h where h.trimestre = t) q on true))
  from gains_annee(p_annee, coalesce(auth.uid(), '00000000-0000-0000-0000-000000000000'))
$$;
revoke execute on function public.mes_gains(int) from public, anon;
grant execute on function public.mes_gains(int) to authenticated;
