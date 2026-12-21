-- Restreint qui peut appeler les fonctions internes (audit de sécurité Supabase)
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.accept_offer(bigint) from public, anon;
revoke execute on function public.leave_review(bigint, int, text) from public, anon;
revoke execute on function public.review_address(uuid, boolean) from public, anon;
revoke execute on function public.submit_address(text) from public, anon;
revoke execute on function public.can_work(uuid) from public, anon;
revoke execute on function public.is_verified(uuid) from public, anon;
grant execute on function public.accept_offer(bigint), public.leave_review(bigint, int, text),
  public.review_address(uuid, boolean), public.submit_address(text),
  public.can_work(uuid), public.is_verified(uuid), public.is_admin(uuid) to authenticated;
grant execute on function public.is_admin(uuid) to anon;
