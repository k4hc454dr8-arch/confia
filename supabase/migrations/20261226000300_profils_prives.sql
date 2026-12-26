-- Les cartons, les exclusions et le rôle d'un membre ne regardent que lui (mon_profil) et l'administrateur (admin_user_info).
-- À appliquer après la mise en ligne du site qui utilise mon_profil().
revoke select on public.profiles from anon, authenticated;
grant select (id, first_name, last_initial, avatar_url, id_verified, address_ok, rating, rating_count, score, missions_done, quiz, created_at) on public.profiles to anon, authenticated;
