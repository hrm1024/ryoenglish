alter table public.entries
  add column if not exists example_translation_targets text[] not null default '{}';
