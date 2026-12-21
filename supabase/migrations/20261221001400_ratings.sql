-- Notes : chacun note l'autre après une mission terminée (versée ou partagée), une seule fois par mission.
-- Note moyenne + nombre d'avis visibles par tous sur la fiche.
alter table public.profiles add column if not exists rating_count int not null default 0;

create or replace function public.leave_review(p_job bigint, p_stars int, p_comment text) returns void
language plpgsql security definer set search_path = public as $$
declare jb jobs; tgt uuid;
begin
  select * into jb from jobs where id = p_job;
  if jb.id is null or jb.status not in ('released','split') then raise exception 'Vous pourrez noter une fois la mission terminée et payée.'; end if;
  if auth.uid() = jb.requester then tgt := jb.worker;
  elsif auth.uid() = jb.worker then tgt := jb.requester;
  else raise exception 'Non autorisé'; end if;
  if p_stars not between 1 and 5 then raise exception 'Note entre 1 et 5 étoiles.'; end if;
  if exists (select 1 from reviews where job_id = p_job and author = auth.uid()) then raise exception 'Vous avez déjà noté cette mission.'; end if;
  insert into reviews(job_id, author, target, stars, comment) values (p_job, auth.uid(), tgt, p_stars, nullif(trim(p_comment), ''));
  update profiles set
    rating = (select round(avg(stars)::numeric, 1) from reviews where target = tgt),
    rating_count = (select count(*) from reviews where target = tgt)
  where id = tgt;
end $$;
revoke execute on function public.leave_review(bigint, int, text) from public, anon;
grant execute on function public.leave_review(bigint, int, text) to authenticated;
