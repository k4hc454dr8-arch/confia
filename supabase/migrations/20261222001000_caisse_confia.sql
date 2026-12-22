-- Caisse de Confia : ce que la plateforme gagne, réservé à l'administrateur (avant les frais Stripe)
create function public.admin_caisse() returns json language plpgsql stable security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Admin uniquement'; end if;
  return (with l as (
    select j.id, m.title, j.status, j.price_cents as prix, j.closed_at as le,
      case j.status
        when 'released' then j.fee_cents
        when 'split' then j.price_cents - j.price_cents / 2 - (j.price_cents / 2 - round(j.price_cents / 2 * 0.15)::int)
        when 'cancelled' then case when coalesce(j.cancel_fee_cents, 0) > 0 then j.cancel_fee_cents - round(j.price_cents * 0.15)::int else 0 end
        else 0 end as gain
    from jobs j join missions m on m.id = j.mission_id)
  select json_build_object(
    'total', coalesce(sum(gain), 0),
    'mois', coalesce(sum(gain) filter (where le >= date_trunc('month', now() at time zone 'Europe/Paris') at time zone 'Europe/Paris'), 0),
    'bloque', coalesce(sum(prix) filter (where status in ('paid', 'in_review', 'disputed')), 0),
    'missions', count(*) filter (where status = 'released'),
    'lignes', (select coalesce(json_agg(x order by x.le desc nulls last), '[]') from (select id, title, status, prix, gain, le from l where gain > 0 order by le desc nulls last limit 100) x))
  from l);
end $$;
revoke execute on function public.admin_caisse() from public, anon;
grant execute on function public.admin_caisse() to authenticated;
