-- 1. Retirer un proche chez qui une mission a déjà eu lieu échouait.
--    La mission garde son historique, le lien vers la personne disparaît.
alter table public.missions drop constraint if exists missions_proche_id_fkey;
alter table public.missions add constraint missions_proche_id_fkey
  foreign key (proche_id) references public.proches(id) on delete set null;

-- 2. Fermer son compte n'effaçait pas les proches : l'adresse et le téléphone
--    d'une personne qui n'a jamais eu de compte seraient restés dans la base.
--    Voir 20261223000200_close_account.sql : close_account_do se termine désormais par
--    delete from proches where owner = uid;
