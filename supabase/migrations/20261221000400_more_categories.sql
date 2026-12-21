-- Plus de types de missions ; validation par photos pour les tâches matérielles, par code pour le reste
alter table public.missions drop constraint if exists missions_category_check;
alter table public.missions add constraint missions_category_check check (category in (
  'menage','repassage','repas','courses',
  'bricolage','peinture','montage','demenagement','jardin','travaux',
  'compagnie','sortie','rdv','animaux',
  'info','administratif','cours','autre'));
-- accept_offer : voir la base (même logique, liste « photo » élargie)
