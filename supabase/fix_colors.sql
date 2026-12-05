-- Чыгунка 1.19: гость при входе в комнату получает свободный цвет (раньше мог совпасть с цветом хозяина).
-- Запустить один раз в Supabase → SQL Editor. Повторный запуск безопасен.

-- Войти в комнату по коду: занять свободное место «человек».
create or replace function public.join_room(p_code text, p_name text) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid(); r public.rooms; v_seat int; v_ret text;
begin
  if v_uid is null then raise exception 'Нужен вход (анонимный)'; end if;
  if char_length(coalesce(trim(p_name), '')) = 0 or char_length(p_name) > 20 then raise exception 'Имя — от 1 до 20 символов'; end if;
  select * into r from public.rooms where code = upper(trim(p_code));
  if not found then raise exception 'Комната не найдена'; end if;
  select seat into v_seat from public.seats where room_id = r.id and uid = v_uid;
  if found then
    return jsonb_build_object('room_id', r.id, 'code', r.code, 'seat', v_seat, 'return_code', null, 'status', r.status);
  end if;
  if r.status <> 'lobby' then raise exception 'Партия уже идёт. Чтобы вернуться на своё место, введите код возврата'; end if;
  select seat into v_seat from public.seats where room_id = r.id and kind = 'human' and uid is null order by seat limit 1 for update;
  if not found then raise exception 'Свободных мест нет'; end if;
  -- Цвет: свой прежний, если он свободен, иначе первый свободный (не совпадающий с другими занятыми местами).
  update public.seats st set uid = v_uid, name = trim(p_name),
    color = (select c from unnest(array[st.color, 'pink','cyan','lime','pumpkin','violet']) with ordinality u(c, i)
              where c is not null and not exists (select 1 from public.seats o where o.room_id = r.id and o.seat <> v_seat
                                                     and o.kind <> 'closed' and o.color = u.c)
              order by i limit 1)
   where st.room_id = r.id and st.seat = v_seat;
  v_ret := public.gen_code(8, 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789');
  insert into public.seat_secrets values (r.id, v_seat, public.hash_code(v_ret))
    on conflict (room_id, seat) do update set return_hash = excluded.return_hash;
  update public.rooms set updated_at = now() where id = r.id;
  return jsonb_build_object('room_id', r.id, 'code', r.code, 'seat', v_seat, 'return_code', v_ret, 'status', r.status);
end $$;

