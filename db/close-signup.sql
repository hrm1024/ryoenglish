-- Run on this application's dedicated Supabase project, after creating its two users
-- and adding both IDs to public.app_users.
create or replace function public.block_new_app_accounts()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Public account registration is disabled for this project';
end;
$$;
revoke all on function public.block_new_app_accounts() from public, anon, authenticated;
drop trigger if exists ryo_require_app_account on auth.users;
create trigger ryo_require_app_account
  before insert on auth.users
  for each row execute function public.block_new_app_accounts();
