-- Audit de sécurité : trois fonctions étaient appelables par un visiteur non inscrit.
-- Deux sont des fonctions de déclencheur, qui n'ont rien à faire dans l'API publique.
revoke execute on function public.block_closed_identity() from public, anon, authenticated;
revoke execute on function public.check_offer_slot() from public, anon, authenticated;
-- is_admin répondait à un visiteur si tel identifiant est administrateur : réservé aux membres.
revoke execute on function public.is_admin(uuid) from public, anon;
grant execute on function public.is_admin(uuid) to authenticated;
