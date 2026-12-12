create table if not exists public.weak_word_seeds (
  learner uuid not null references public.app_users(id) on delete cascade,
  number integer not null references public.entries(number) on delete cascade,
  source text not null default 'spreadsheet',
  added_at timestamptz not null default clock_timestamp(),
  primary key (learner, number)
);
alter table public.weak_word_seeds enable row level security;
revoke all on public.weak_word_seeds from anon, authenticated;
grant select, insert, delete on public.weak_word_seeds to service_role;

insert into public.weak_word_seeds (learner, number, source)
select u.id, seed.number, 'spreadsheet'
from public.app_users as u
cross join (values
  (8),(11),(15),(17),(18),(23),(24),(29),(31),(33),(34),(35),(36),(38),(40),(43),(44),(47),(49),(53),
  (57),(61),(65),(67),(70),(72),(74),(77),(81),(86),(91),(96),(97),(103),(105),(107),(108),(121),(126),(127),
  (128),(130),(131),(133),(135),(136),(138),(139),(142),(145),(146),(147),(148),(150),(151),(152),(153),(154),(155),(156),
  (157),(160),(161),(164),(168),(169),(170),(171),(172),(173),(175),(177),(178),(179),(180),(181),(182),(184),(185),(187),
  (188),(189),(193),(194),(196),(198),(208),(227),(230),(237),(242),(244),(248),(250),(258),(260),(261),(268),(270),(280),
  (282),(287),(290),(293),(295),(297),(301),(302),(307),(308),(309),(311),(315),(316),(325),(327),(330),(331),(335),(337),
  (341),(342),(346),(347),(348),(358),(362),(363),(365),(374),(375),(377),(378),(381),(388),(389),(394),(395),(401),(406),
  (408),(416),(426),(429),(432),(438),(439),(442),(443),(449)
) as seed(number)
where u.role = 'learner'
on conflict (learner, number) do nothing;
