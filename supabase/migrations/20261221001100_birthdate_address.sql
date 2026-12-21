-- Date de naissance (18 ans minimum) et adresse postale, privées
alter table public.profiles_private add column birthdate date, add column postal_address text;
grant update (birthdate, postal_address) on public.profiles_private to authenticated;
-- is_verified exige aussi : majeur + adresse postale renseignée (voir la base)
