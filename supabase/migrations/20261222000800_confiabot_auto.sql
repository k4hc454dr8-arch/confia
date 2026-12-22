-- ConfiaBot lit chaque message du chat public et répond de lui-même (la fonction décide s'il doit se taire)
drop trigger if exists confiabot_called on public.chat_messages;
create trigger confiabot_called after insert on public.chat_messages for each row
  when (new.author is not null) execute function public.call_confiabot();
