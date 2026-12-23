-- 1. Index sur les colonnes les plus consultées.
create index if not exists jobs_requester_idx on public.jobs(requester);
create index if not exists jobs_worker_idx on public.jobs(worker);
create index if not exists jobs_offer_id_idx on public.jobs(offer_id);
create index if not exists missions_requester_idx on public.missions(requester);
create index if not exists offers_worker_idx on public.offers(worker);
create index if not exists reviews_target_idx on public.reviews(target);
create index if not exists reviews_author_idx on public.reviews(author);
create index if not exists chat_messages_author_idx on public.chat_messages(author);
create index if not exists chat_messages_mission_idx on public.chat_messages(mission_id);
create index if not exists dms_mission_idx on public.dms(mission_id);
create index if not exists blocks_blocked_idx on public.blocks(blocked);
create index if not exists reports_target_idx on public.reports(target);
create index if not exists disputes_opened_by_idx on public.disputes(opened_by);
create index if not exists disputes_decided_by_idx on public.disputes(decided_by);
create index if not exists code_attempts_job_idx on public.code_attempts(job_id);
create index if not exists invites_inviter_idx on public.invites(inviter);
create index if not exists bot_replies_user_idx on public.bot_replies(user_id);
create index if not exists team_msgs_by_user_idx on public.team_msgs(by_user);
create index if not exists jobs_cancelled_by_idx on public.jobs(cancelled_by);

-- 2. auth.uid() calculé une seule fois par requête au lieu d'une fois par ligne.
do $$
declare r record; q text; lu text; ec text;
begin
  for r in
    select n.nspname, c.relname, p.polname,
           pg_get_expr(p.polqual, p.polrelid) as using_expr,
           pg_get_expr(p.polwithcheck, p.polrelid) as check_expr
    from pg_policy p
    join pg_class c on c.oid = p.polrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and (pg_get_expr(p.polqual, p.polrelid) like '%auth.uid()%'
        or pg_get_expr(p.polwithcheck, p.polrelid) like '%auth.uid()%')
  loop
    lu := replace(coalesce(r.using_expr, ''), 'auth.uid()', '(select auth.uid())');
    ec := replace(coalesce(r.check_expr, ''), 'auth.uid()', '(select auth.uid())');
    q := format('alter policy %I on %I.%I', r.polname, r.nspname, r.relname)
      || case when r.using_expr is not null then ' using (' || lu || ')' else '' end
      || case when r.check_expr is not null then ' with check (' || ec || ')' else '' end;
    execute q;
  end loop;
end $$;

-- 3. is_admin() rendue aux visiteurs : la leur retirer faisait échouer en erreur
--    toute règle d'accès qui l'appelle, au lieu de simplement ne rien montrer.
grant execute on function public.is_admin(uuid) to anon;

-- 4. La vraie fuite : la colonne is_admin de profiles était lisible par les visiteurs,
--    qui pouvaient donc lister les comptes administrateurs.
revoke select on public.profiles from anon;
grant select (id, first_name, last_initial, quiz, id_verified, address_ok, rating,
              missions_done, created_at, yellow_cards, banned_until, excluded,
              excluded_at, avatar_url, rating_count, score, closed_at)
  on public.profiles to anon;
