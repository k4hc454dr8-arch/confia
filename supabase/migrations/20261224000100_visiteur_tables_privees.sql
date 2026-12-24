-- Défense en profondeur. Les règles d'accès bloquaient déjà ces tables pour un visiteur
-- non inscrit, mais le droit de lecture existait encore au niveau de la table.
-- Une seule règle mal écrite un jour, et les codes de validation, les adresses exactes,
-- les coordonnées des proches ou les positions GPS devenaient lisibles.
revoke select on public.job_secrets from anon;
revoke select on public.profiles_private from anon;
revoke select on public.mission_private from anon;
revoke select on public.proches from anon;
revoke select on public.job_locations from anon;
revoke select on public.code_attempts from anon;
revoke select on public.disputes from anon;
