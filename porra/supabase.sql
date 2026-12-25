-- La Porra: base de datos completa.
-- Pega este archivo entero en Supabase > SQL Editor y pulsa Run.
-- Se puede ejecutar más de una vez sin perder datos.
--
-- Las tablas no son accesibles desde el navegador: todo pasa por las
-- funciones de abajo, que comprueban quién eres, tu saldo y los cierres.
-- El saldo nunca se guarda: se calcula a partir de las apuestas, y por eso
-- deshacer un resultado siempre deja las cuentas cuadradas.

create table if not exists leagues (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  coin text not null,
  initial bigint not null,
  finished boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists players (
  id uuid primary key default gen_random_uuid(),
  league_id uuid not null references leagues on delete cascade,
  name text not null,
  pin_hash text not null,
  token uuid not null unique default gen_random_uuid(),
  is_admin boolean not null default false,
  fails int not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists players_name on players (league_id, lower(name));

create table if not exists markets (
  id uuid primary key default gen_random_uuid(),
  league_id uuid not null references leagues on delete cascade,
  created_by uuid references players on delete set null,
  question text not null,
  kind text not null check (kind in ('yesno', 'single', 'overunder', 'multi')),
  status text not null default 'open' check (status in ('open', 'closed', 'resolved', 'void')),
  closes_at timestamptz,
  resolved_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists markets_league on markets (league_id);

create table if not exists options (
  id uuid primary key default gen_random_uuid(),
  market_id uuid not null references markets on delete cascade,
  pos int not null,
  label text not null,
  odds numeric(6, 2) not null check (odds between 1.01 and 50),
  won boolean
);
create index if not exists options_market on options (market_id);

create table if not exists bets (
  id uuid primary key default gen_random_uuid(),
  player_id uuid not null references players on delete cascade,
  option_id uuid not null references options on delete cascade,
  stake bigint not null check (stake > 0),
  created_at timestamptz not null default now()
);
create index if not exists bets_player on bets (player_id);
create index if not exists bets_option on bets (option_id);

alter table leagues enable row level security;
alter table players enable row level security;
alter table markets enable row level security;
alter table options enable row level security;
alter table bets enable row level security;
revoke all on leagues, players, markets, options, bets from public, anon, authenticated;

-- ---------- Funciones internas ----------

create or replace function porra_hash(p_salt uuid, p_pin text) returns text
language sql immutable set search_path = public as $$
  select encode(sha256(convert_to(p_salt::text || ':' || p_pin, 'UTF8')), 'hex')
$$;

create or replace function porra_me(p_token uuid) returns players
language plpgsql stable set search_path = public as $$
declare me players;
begin
  select * into me from players where token = p_token;
  if me.id is null then raise exception 'SESION'; end if;
  return me;
end $$;

create or replace function porra_balance(p_player uuid) returns bigint
language sql stable set search_path = public as $$
  select l.initial + coalesce((
    select sum(case
      when m.status = 'void' then 0
      when m.status = 'resolved' and o.won then floor(b.stake * o.odds) - b.stake
      else -b.stake end)
    from bets b join options o on o.id = b.option_id join markets m on m.id = o.market_id
    where b.player_id = p.id), 0)::bigint
  from players p join leagues l on l.id = p.league_id where p.id = p_player
$$;

create or replace function porra_clean(p_text text, p_max int, p_what text) returns text
language plpgsql immutable set search_path = public as $$
declare t text := regexp_replace(trim(coalesce(p_text, '')), '\s+', ' ', 'g');
begin
  if t = '' then raise exception 'Falta %', p_what; end if;
  if length(t) > p_max then raise exception 'Demasiado largo: % (máximo % letras)', p_what, p_max; end if;
  return t;
end $$;

-- ---------- Funciones que usa la app ----------

create or replace function create_league(p_name text, p_player text, p_pin text, p_coin text, p_initial bigint)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  abc constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v_code text; v_league uuid; v_id uuid := gen_random_uuid(); v_token uuid;
begin
  if coalesce(p_pin, '') !~ '^\d{4}$' then raise exception 'El PIN son 4 números'; end if;
  if p_initial is null or p_initial not between 10 and 1000000 then
    raise exception 'El saldo inicial debe estar entre 10 y 1.000.000'; end if;
  loop
    select string_agg(substr(abc, 1 + floor(random() * length(abc))::int, 1), '') into v_code
      from generate_series(1, 5);
    exit when not exists (select 1 from leagues where code = v_code);
  end loop;
  insert into leagues (code, name, coin, initial)
    values (v_code, porra_clean(p_name, 40, 'el nombre de la liga'),
            porra_clean(p_coin, 15, 'la moneda'), p_initial)
    returning id into v_league;
  insert into players (id, league_id, name, pin_hash, is_admin)
    values (v_id, v_league, porra_clean(p_player, 20, 'tu nombre'), porra_hash(v_id, p_pin), true)
    returning token into v_token;
  return jsonb_build_object('token', v_token, 'code', v_code);
end $$;

-- Entrar: si el nombre es nuevo te apunta; si ya existe, pide su PIN.
create or replace function join_league(p_code text, p_player text, p_pin text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare l leagues; p players; v_name text; v_id uuid := gen_random_uuid(); v_token uuid;
begin
  if coalesce(p_pin, '') !~ '^\d{4}$' then raise exception 'El PIN son 4 números'; end if;
  v_name := porra_clean(p_player, 20, 'tu nombre');
  select * into l from leagues where code = upper(trim(p_code));
  if l.id is null then raise exception 'No hay ninguna liga con ese código'; end if;
  select * into p from players where league_id = l.id and lower(name) = lower(v_name) for update;
  if p.id is not null then
    if p.locked_until > now() then
      return jsonb_build_object('error', 'Demasiados intentos. Espera 5 minutos.'); end if;
    if p.pin_hash <> porra_hash(p.id, p_pin) then
      -- Se devuelve el error en vez de lanzarlo para que el contador se guarde.
      update players set
        fails = case when fails >= 4 then 0 else fails + 1 end,
        locked_until = case when fails >= 4 then now() + interval '5 minutes' end
        where id = p.id;
      return jsonb_build_object('error', 'Ya hay alguien con ese nombre y el PIN no coincide');
    end if;
    update players set fails = 0, locked_until = null where id = p.id;
    return jsonb_build_object('token', p.token, 'code', l.code);
  end if;
  if l.finished then raise exception 'Esta liga ya ha terminado'; end if;
  insert into players (id, league_id, name, pin_hash)
    values (v_id, l.id, v_name, porra_hash(v_id, p_pin)) returning token into v_token;
  return jsonb_build_object('token', v_token, 'code', l.code);
exception when unique_violation then
  raise exception 'Ese nombre se acaba de ocupar, prueba otra vez';
end $$;

create or replace function get_state(p_token uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare me players := porra_me(p_token);
begin
  return jsonb_build_object(
    'me', me.id,
    'league', (select jsonb_build_object('name', name, 'code', code, 'coin', coin,
        'initial', initial, 'finished', finished) from leagues where id = me.league_id),
    'players', (select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'admin', p.is_admin,
        'balance', porra_balance(p.id),
        'inplay', (select coalesce(sum(b.stake), 0) from bets b
          join options o on o.id = b.option_id join markets m on m.id = o.market_id
          where b.player_id = p.id and m.status in ('open', 'closed'))) order by p.created_at)
      from players p where p.league_id = me.league_id),
    'markets', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'by', m.created_by,
        'question', m.question, 'kind', m.kind, 'closes_at', m.closes_at,
        'status', case when m.status = 'open' and m.closes_at <= now() then 'closed' else m.status end,
        'options', (select jsonb_agg(jsonb_build_object('id', o.id, 'label', o.label,
            'odds', o.odds, 'won', o.won) order by o.pos) from options o where o.market_id = m.id)
        ) order by m.created_at desc), '[]') from markets m where m.league_id = me.league_id),
    'bets', (select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'player', b.player_id,
        'option', b.option_id, 'stake', b.stake) order by b.created_at desc), '[]')
      from bets b join players p on p.id = b.player_id where p.league_id = me.league_id));
end $$;

create or replace function create_market(p_token uuid, p_question text, p_kind text, p_options jsonb, p_closes_at timestamptz)
returns uuid language plpgsql security definer set search_path = public as $$
declare me players := porra_me(p_token); v_id uuid; n int; o record;
begin
  if (select finished from leagues where id = me.league_id) then raise exception 'La liga ya ha terminado'; end if;
  if p_kind is null or p_kind not in ('yesno', 'single', 'overunder', 'multi') then
    raise exception 'Tipo de apuesta no válido'; end if;
  if p_closes_at <= now() then raise exception 'La hora de cierre ya ha pasado'; end if;
  if p_options is null or jsonb_typeof(p_options) <> 'array' then raise exception 'Faltan las opciones'; end if;
  n := jsonb_array_length(p_options);
  if n < 2 or n > 20 then raise exception 'Pon entre 2 y 20 opciones'; end if;
  if p_kind in ('yesno', 'overunder') and n <> 2 then raise exception 'Este tipo lleva dos opciones'; end if;
  insert into markets (league_id, created_by, question, kind, closes_at)
    values (me.league_id, me.id, porra_clean(p_question, 140, 'la pregunta'), p_kind, p_closes_at)
    returning id into v_id;
  for o in select value, ordinality from jsonb_array_elements(p_options) with ordinality loop
    if coalesce(o.value->>'odds', '') !~ '^\d{1,3}(\.\d+)?$'
       or round((o.value->>'odds')::numeric, 2) not between 1.01 and 50 then
      raise exception 'Las cuotas van de 1,01 a 50'; end if;
    insert into options (market_id, pos, label, odds)
      values (v_id, o.ordinality, porra_clean(o.value->>'label', 40, 'el nombre de una opción'),
              round((o.value->>'odds')::numeric, 2));
  end loop;
  if (select count(distinct lower(label)) from options where market_id = v_id) < n then
    raise exception 'Hay dos opciones iguales'; end if;
  return v_id;
end $$;

create or replace function place_bet(p_token uuid, p_option uuid, p_stake bigint)
returns void language plpgsql security definer set search_path = public as $$
declare me players := porra_me(p_token); m markets;
begin
  -- Los bloqueos evitan gastar dos veces el mismo saldo o apostar mientras se cierra.
  perform 1 from players where id = me.id for update;
  select * into m from markets where id = (select market_id from options where id = p_option) for share;
  if m.id is null or m.league_id <> me.league_id then raise exception 'Esa apuesta no existe'; end if;
  if m.status <> 'open' or m.closes_at <= now() then raise exception 'Esta apuesta ya está cerrada'; end if;
  if p_stake is null or p_stake < 1 then raise exception 'Apuesta al menos 1'; end if;
  if p_stake > porra_balance(me.id) then raise exception 'No tienes tanto saldo'; end if;
  insert into bets (player_id, option_id, stake) values (me.id, p_option, p_stake);
end $$;

-- p_action: close | open | resolve | undo | void
create or replace function set_market(p_token uuid, p_market uuid, p_action text, p_winners uuid[] default '{}')
returns void language plpgsql security definer set search_path = public as $$
declare me players := porra_me(p_token); m markets; n int := coalesce(cardinality(p_winners), 0);
begin
  select * into m from markets where id = p_market and league_id = me.league_id for update;
  if m.id is null then raise exception 'Esa apuesta no existe'; end if;
  if not me.is_admin and not (p_action = 'close' and m.created_by = me.id) then
    raise exception 'Solo los árbitros pueden hacer eso'; end if;
  if (select finished from leagues where id = me.league_id) then
    raise exception 'La liga ha terminado. Reábrela para cambiar resultados.'; end if;

  if p_action = 'close' and m.status = 'open' then
    update markets set status = 'closed' where id = m.id;
  elsif p_action = 'open' and m.status in ('open', 'closed') then
    update markets set status = 'open', closes_at = null where id = m.id;
  elsif p_action = 'void' and m.status in ('open', 'closed') then
    update markets set status = 'void', resolved_at = now() where id = m.id;
  elsif p_action = 'undo' and m.status in ('resolved', 'void') then
    update options set won = null where market_id = m.id;
    update markets set status = 'closed', resolved_at = null where id = m.id;
  elsif p_action = 'resolve' and m.status in ('open', 'closed') then
    if m.kind <> 'multi' and n <> 1 then raise exception 'Marca una opción ganadora'; end if;
    if (select count(*) from options where market_id = m.id and id = any(p_winners)) <> n then
      raise exception 'Esa opción no es de esta apuesta'; end if;
    update options set won = id = any(coalesce(p_winners, '{}')) where market_id = m.id;
    update markets set status = 'resolved', resolved_at = now() where id = m.id;
  else
    raise exception 'La apuesta ha cambiado mientras tanto. Vuelve a mirarla.';
  end if;
end $$;

-- p_action: promote | demote | kick | reset_pin
create or replace function set_player(p_token uuid, p_player uuid, p_action text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare me players := porra_me(p_token); p players; v_pin text;
begin
  if not me.is_admin then raise exception 'Solo los árbitros pueden hacer eso'; end if;
  select * into p from players where id = p_player and league_id = me.league_id for update;
  if p.id is null then raise exception 'Ese jugador ya no está'; end if;
  if p.id = me.id then raise exception 'No puedes hacerte eso a ti mismo'; end if;
  if p_action = 'promote' then update players set is_admin = true where id = p.id;
  elsif p_action = 'demote' then update players set is_admin = false where id = p.id;
  elsif p_action = 'kick' then delete from players where id = p.id;
  elsif p_action = 'reset_pin' then
    v_pin := lpad(floor(random() * 10000)::int::text, 4, '0');
    update players set pin_hash = porra_hash(p.id, v_pin), fails = 0, locked_until = null where id = p.id;
    return jsonb_build_object('pin', v_pin);
  else raise exception 'Acción no válida'; end if;
  return '{}';
end $$;

-- Terminar anula (y devuelve) lo que quede sin resolver.
create or replace function finish_league(p_token uuid, p_finished boolean)
returns void language plpgsql security definer set search_path = public as $$
declare me players := porra_me(p_token);
begin
  if not me.is_admin then raise exception 'Solo los árbitros pueden hacer eso'; end if;
  if p_finished then
    update markets set status = 'void', resolved_at = now()
      where league_id = me.league_id and status in ('open', 'closed');
  end if;
  update leagues set finished = p_finished where id = me.league_id;
end $$;

-- ---------- Permisos ----------

revoke all on function porra_hash(uuid, text), porra_me(uuid), porra_balance(uuid), porra_clean(text, int, text)
  from public, anon, authenticated;
grant usage on schema public to anon;
grant execute on function
  create_league(text, text, text, text, bigint), join_league(text, text, text), get_state(uuid),
  create_market(uuid, text, text, jsonb, timestamptz), place_bet(uuid, uuid, bigint),
  set_market(uuid, uuid, text, uuid[]), set_player(uuid, uuid, text), finish_league(uuid, boolean)
  to anon;

notify pgrst, 'reload schema';
