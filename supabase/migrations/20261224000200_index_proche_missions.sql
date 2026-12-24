-- Oubli de la veille : la colonne proche_id a été ajoutée sans index.
create index if not exists missions_proche_id_idx on public.missions(proche_id)
  where proche_id is not null;
