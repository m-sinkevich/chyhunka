-- «Чыгунка» — обновление базы до 1.17 (повторный запуск безопасен). Входит и в schema.sql.
-- 1.16: общий рейтинг — итоги законченных партий хранятся на сервере.
-- 1.17: характер бота в уровне («expert.tourist»); архив полных партий game_logs для разбора стратегий
--       Ночная уборка больше не трогает законченные партии — удаляет только брошенные лобби и незаконченные партии.

alter table public.seats drop constraint if exists seats_bot_level_check;
alter table public.seats add constraint seats_bot_level_check check (bot_level ~ '^(easy|medium|mainline|strong|expert)(\.[a-z]+)?$');

create table if not exists public.game_results (
  room_id     uuid primary key,
  code        text,
  created_at  timestamptz,
  finished_at timestamptz not null default now(),
  n           int not null,
  rows        jsonb not null            -- [{name, total, bot}] по местам: 1-е, 2-е, …
);
alter table public.game_results enable row level security;
drop policy if exists game_results_read on public.game_results;
create policy game_results_read on public.game_results for select using (true);
revoke all on public.game_results from anon, authenticated;
grant select on public.game_results to authenticated;

-- Архив законченных партий: полное состояние и журнал. Читать можно только из SQL Editor (политик нет).
create table if not exists public.game_logs (
  room_id     uuid primary key,
  code        text,
  created_at  timestamptz,
  finished_at timestamptz not null default now(),
  state       jsonb not null,
  events      jsonb
);
alter table public.game_logs enable row level security;
revoke all on public.game_logs from anon, authenticated;

-- Итог берётся из состояния партии на сервере (клиент ничего не передаёт), записывается один раз.
create or replace function public.record_result(p_room uuid) returns void
language plpgsql volatile security definer set search_path = public as $$
declare st jsonb; r public.rooms;
begin
  if not public.is_member(p_room) then return; end if;
  select state into st from public.public_state where room_id = p_room;
  if st is null or st->>'phase' <> 'over' or st->'result' is null then return; end if;
  select * into r from public.rooms where id = p_room;
  insert into public.game_results (room_id, code, created_at, finished_at, n, rows)
  select p_room, r.code, r.created_at, coalesce(r.updated_at, now()), jsonb_array_length(st->'result'->'order'),
         (select jsonb_agg(jsonb_build_object(
                    'name', st->'result'->'rows'->(o.idx::text::int)->>'name',
                    'total', (st->'result'->'rows'->(o.idx::text::int)->>'total')::int,
                    'bot', coalesce(st->'result'->'rows'->(o.idx::text::int)->>'name', '') like '%(бот)%')
                  order by o.ord)
            from jsonb_array_elements(st->'result'->'order') with ordinality as o(idx, ord))
  on conflict (room_id) do nothing;
  -- архив для разбора: полное состояние хозяина и журнал событий
  insert into public.game_logs (room_id, code, created_at, finished_at, state, events)
  select p_room, r.code, r.created_at, coalesce(r.updated_at, now()), hs.state,
         (select jsonb_agg(jsonb_build_object('seq', e.seq, 'vis', e.visibility, 'text', e.text, 'data', e.data) order by e.id) from public.events e where e.room_id = p_room)
  from public.host_state hs where hs.room_id = p_room
  on conflict (room_id) do nothing;
end $$;
grant execute on function public.record_result(uuid) to authenticated;

-- Удаление партии «для всех» убирает её и из рейтинга.
create or replace function public.delete_room(p_room uuid) returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  if not public.is_host(p_room) then raise exception 'Удалить партию может только хозяин'; end if;
  delete from public.game_results where room_id = p_room;
  delete from public.rooms where id = p_room;
end $$;

-- Перенести уже сыгранные партии, которые ещё лежат на сервере.
insert into public.game_results (room_id, code, created_at, finished_at, n, rows)
select ps.room_id, r.code, r.created_at, r.updated_at, jsonb_array_length(ps.state->'result'->'order'),
       (select jsonb_agg(jsonb_build_object(
                  'name', ps.state->'result'->'rows'->(o.idx::text::int)->>'name',
                  'total', (ps.state->'result'->'rows'->(o.idx::text::int)->>'total')::int,
                  'bot', coalesce(ps.state->'result'->'rows'->(o.idx::text::int)->>'name', '') like '%(бот)%')
                order by o.ord)
          from jsonb_array_elements(ps.state->'result'->'order') with ordinality as o(idx, ord))
from public.public_state ps join public.rooms r on r.id = ps.room_id
where ps.state->>'phase' = 'over' and ps.state->'result' is not null
on conflict (room_id) do nothing;

-- В архив — все законченные партии, которые ещё лежат на сервере.
insert into public.game_logs (room_id, code, created_at, finished_at, state, events)
select r.id, r.code, r.created_at, r.updated_at, hs.state,
       (select jsonb_agg(jsonb_build_object('seq', e.seq, 'vis', e.visibility, 'text', e.text, 'data', e.data) order by e.id) from public.events e where e.room_id = r.id)
from public.rooms r join public.host_state hs on hs.room_id = r.id
where hs.state->>'phase' = 'over'
on conflict (room_id) do nothing;

-- ---------- уборка: брошенные комнаты (лобби и незаконченные партии) без активности 30 дней ----------
-- Законченные партии не удаляются никогда; итоги для рейтинга и архив хранятся отдельно (game_results, game_logs).
do $$
begin
  create extension if not exists pg_cron;
  perform cron.schedule('bnr-cleanup', '17 3 * * *',
    $c$delete from public.rooms r where r.updated_at < now() - interval '30 days'
         and r.status <> 'finished'
         and not exists (select 1 from public.public_state ps where ps.room_id = r.id and ps.state->>'phase' = 'over')$c$);
exception when others then
  raise notice 'pg_cron недоступен — включите его в Database → Extensions или удаляйте старые комнаты вручную: %', sqlerrm;
end $$;
