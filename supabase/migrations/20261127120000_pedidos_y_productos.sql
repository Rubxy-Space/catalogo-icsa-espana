-- Catálogo General ICSA España · registro de pedidos y productos que gestiona el CEO
--
-- Pedidos: cada pedido que un comercial envía desde el catálogo se guarda aquí (quién, cuándo, cliente, artículos).
--   El comercial ve los suyos y el CEO todos, siempre a través de las funciones de abajo. El campo «estado» queda
--   preparado para cuando los pedidos se manden a DELSOL.
-- Productos: el CEO puede quitar del catálogo un producto (y volver a ponerlo) y añadir productos nuevos con su foto.
--   El catálogo del PDF no se toca: la web aplica estos cambios al cargar.

-- ------------------------------------------------------------------------------------------------ quién es CEO
create or replace function public.es_ceo()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.cuentas c where c.id = auth.uid() and c.rol = 'ceo' and c.estado = 'activa');
$$;
create or replace function public.cuenta_lista()  -- activa y con su propia contraseña puesta
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.cuentas c where c.id = auth.uid() and c.estado = 'activa' and not c.clave_provisional);
$$;
revoke all on function public.es_ceo(), public.cuenta_lista() from public, anon;
grant execute on function public.es_ceo(), public.cuenta_lista() to authenticated;

-- ------------------------------------------------------------------------------------------------ pedidos
create table public.pedidos (
  id bigint generated always as identity primary key,
  numero text not null unique check (numero ~ '^P[0-9]{6}-[A-Z0-9]{4}$'),
  creado timestamptz not null default now(),
  cuenta_id uuid references public.cuentas (id) on delete set null,
  comercial text not null default '',   -- nombre, usuario y agente de la cuenta al hacerlo (los pone el servidor)
  usuario text not null default '',
  agente text not null default '',
  cliente jsonb not null default '{}',  -- e empresa, p contacto, t teléfono, m correo, o observaciones
  lineas jsonb not null default '[]',   -- [[código, cantidad, producto], ...]
  referencias int not null default 0,
  unidades int not null default 0,
  datos text not null check (char_length(datos) <= 30000),  -- el pedido tal cual se hizo (el del enlace del correo)
  control text not null default '' check (control ~ '^([0-9A-Z]{4}-[0-9A-Z]{4})?$'),
  estado text not null default 'recibido' check (estado in ('recibido', 'en-delsol', 'error', 'anulado')),
  delsol_numero text not null default '',
  delsol_error text not null default ''
);
create index pedidos_cuenta on public.pedidos (cuenta_id, creado desc);
create index pedidos_creado on public.pedidos (creado desc);

-- el comercial registra un pedido: se comprueba todo aquí y quién lo hace sale de su cuenta, no de lo que mande
create or replace function public.registrar_pedido(p_datos text, p_control text)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_c public.cuentas;
  v_o jsonb;
  v_l jsonb;
  v_cli jsonb := '{}';
  v_ref int := 0;
  v_uds int := 0;
  v_ya public.pedidos;
  k text;
begin
  select * into v_c from public.cuentas c where c.id = auth.uid() and c.estado = 'activa' and not c.clave_provisional;
  if not found then raise exception 'permiso' using errcode = '42501'; end if;
  if p_datos is null or char_length(p_datos) > 30000 or coalesce(p_control, '') !~ '^[0-9A-Z]{4}-[0-9A-Z]{4}$' then
    raise exception 'datos' using errcode = '22023';
  end if;
  begin
    v_o := p_datos::jsonb;
  exception when others then
    raise exception 'datos' using errcode = '22023';
  end;
  if jsonb_typeof(v_o) <> 'object' or coalesce(v_o ->> 'n', '') !~ '^P[0-9]{6}-[A-Z0-9]{4}$'
     or jsonb_typeof(v_o -> 'i') <> 'array' or jsonb_array_length(v_o -> 'i') not between 1 and 300
     or jsonb_typeof(v_o -> 'c') <> 'object' then
    raise exception 'datos' using errcode = '22023';
  end if;
  for v_l in select x from jsonb_array_elements(v_o -> 'i') x loop
    if jsonb_typeof(v_l) <> 'array' or jsonb_typeof(v_l -> 0) <> 'string' or char_length(v_l ->> 0) not between 1 and 40
       or jsonb_typeof(v_l -> 1) <> 'number' or (v_l ->> 1)::numeric not between 1 and 9999 or (v_l ->> 1)::numeric % 1 <> 0 then
      raise exception 'datos' using errcode = '22023';
    end if;
    v_ref := v_ref + 1;
    v_uds := v_uds + (v_l ->> 1)::numeric::int;
  end loop;
  foreach k in array array['e', 'p', 't', 'm', 'o'] loop
    if v_o -> 'c' ? k then
      if char_length(v_o -> 'c' ->> k) > 300 then raise exception 'datos' using errcode = '22023'; end if;
      v_cli := v_cli || jsonb_build_object(k, v_o -> 'c' ->> k);
    end if;
  end loop;
  -- el mismo pedido enviado otra vez (por ejemplo, al reintentar) no se duplica
  select * into v_ya from public.pedidos p where p.numero = v_o ->> 'n';
  if found then
    if v_ya.cuenta_id is distinct from v_c.id or v_ya.datos <> p_datos then
      raise exception 'existe' using errcode = '23505';
    end if;
    return json_build_object('numero', v_ya.numero, 'creado', v_ya.creado, 'estado', v_ya.estado);
  end if;
  insert into public.pedidos (numero, cuenta_id, comercial, usuario, agente, cliente, lineas, referencias, unidades, datos, control)
  values (v_o ->> 'n', v_c.id, v_c.nombre, v_c.email, v_c.agente, v_cli, v_o -> 'i', v_ref, v_uds, p_datos, p_control)
  returning * into v_ya;
  return json_build_object('numero', v_ya.numero, 'creado', v_ya.creado, 'estado', v_ya.estado);
end;
$$;

-- los pedidos del propio comercial (los últimos 200)
create or replace function public.mis_pedidos()
returns json
language sql
stable
security definer
set search_path = ''
as $$
  select case when public.cuenta_lista() then coalesce((
    select json_agg(x order by x.creado desc) from (
      select p.numero, p.creado, p.cliente, p.referencias, p.unidades, p.estado, p.datos, p.control
      from public.pedidos p where p.cuenta_id = auth.uid() order by p.creado desc limit 200
    ) x
  ), '[]'::json) end;
$$;

-- todos los pedidos, para el CEO (los últimos 2000)
create or replace function public.pedidos_ceo()
returns json
language sql
stable
security definer
set search_path = ''
as $$
  select case when public.es_ceo() then coalesce((
    select json_agg(x order by x.creado desc) from (
      select p.numero, p.creado, p.comercial, p.usuario, p.agente, p.cliente, p.lineas, p.referencias, p.unidades,
             p.estado, p.delsol_numero, p.delsol_error, p.datos, p.control
      from public.pedidos p order by p.creado desc limit 2000
    ) x
  ), '[]'::json) end;
$$;

-- ------------------------------------------------------------------------------------------------ productos
create table public.productos_ocultos (
  id text primary key check (id ~ '^[a-z0-9][a-z0-9-]{1,59}$'),
  oculto timestamptz not null default now(),
  por text not null default ''
);
create table public.productos_nuevos (
  id text primary key check (id ~ '^n-[a-z0-9-]{3,60}$'),
  fam text not null check (fam ~ '^[a-z]{3,20}$'),
  mod text not null check (char_length(mod) between 1 and 20),
  art text not null check (char_length(art) between 1 and 30),
  nombre text not null check (char_length(nombre) between 3 and 80),
  sub text not null default '' check (char_length(sub) <= 160),
  foto text not null check (foto ~ '^https://[a-z0-9]+\.supabase\.co/storage/v1/object/public/productos/' and char_length(foto) <= 300),
  foto_w int not null check (foto_w between 1 and 10000),
  foto_h int not null check (foto_h between 1 and 10000),
  filas jsonb not null check (jsonb_typeof(filas) = 'array' and jsonb_array_length(filas) between 1 and 300),
  creado timestamptz not null default now(),
  por text not null default ''
);

-- lo que la web aplica al catálogo: productos quitados y productos nuevos
create or replace function public.catalogo_extra()
returns json
language sql
stable
security definer
set search_path = ''
as $$
  select case when exists (select 1 from public.cuentas c where c.id = auth.uid() and c.estado = 'activa') then json_build_object(
    'ocultos', coalesce((select json_agg(o.id order by o.id) from public.productos_ocultos o), '[]'::json),
    'nuevos', coalesce((select json_agg(json_build_object('id', n.id, 'fam', n.fam, 'mod', n.mod, 'art', n.art, 'nombre', n.nombre,
        'sub', n.sub, 'foto', n.foto, 'foto_w', n.foto_w, 'foto_h', n.foto_h, 'filas', n.filas) order by n.creado, n.id)
      from public.productos_nuevos n), '[]'::json)
  ) end;
$$;

create or replace function public.ocultar_producto(p_id text, p_ocultar boolean)
returns json
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.es_ceo() then raise exception 'permiso' using errcode = '42501'; end if;
  if coalesce(p_id, '') !~ '^[a-z0-9][a-z0-9-]{1,59}$' then raise exception 'datos' using errcode = '22023'; end if;
  if p_ocultar then
    insert into public.productos_ocultos (id, por)
    select p_id, c.email from public.cuentas c where c.id = auth.uid()
    on conflict (id) do nothing;
  else
    delete from public.productos_ocultos where id = p_id;
  end if;
  return public.catalogo_extra();
end;
$$;

-- crea o cambia un producto nuevo; las filas son [[código, descripción], ...]
create or replace function public.guardar_producto(p jsonb)
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id text := coalesce(p ->> 'id', '');
  v_f jsonb;
  v_por text;
begin
  if not public.es_ceo() then raise exception 'permiso' using errcode = '42501'; end if;
  if jsonb_typeof(p -> 'filas') <> 'array' or jsonb_array_length(p -> 'filas') not between 1 and 300 then
    raise exception 'datos' using errcode = '22023';
  end if;
  for v_f in select x from jsonb_array_elements(p -> 'filas') x loop
    if jsonb_typeof(v_f) <> 'array' or jsonb_array_length(v_f) <> 2
       or char_length(coalesce(v_f ->> 0, '')) not between 1 and 40 or char_length(coalesce(v_f ->> 1, '')) > 120 then
      raise exception 'datos' using errcode = '22023';
    end if;
  end loop;
  select c.email into v_por from public.cuentas c where c.id = auth.uid();
  if v_id = '' then
    v_id := 'n-' || left(regexp_replace(regexp_replace(lower(coalesce(p ->> 'mod', '') || '-' || coalesce(p ->> 'art', '')), '[^a-z0-9]+', '-', 'g'), '(^-+|-+$)', '', 'g'), 40)
      || '-' || substr(md5(random()::text), 1, 5);
    insert into public.productos_nuevos (id, fam, mod, art, nombre, sub, foto, foto_w, foto_h, filas, por)
    values (v_id, p ->> 'fam', btrim(p ->> 'mod'), btrim(p ->> 'art'), btrim(p ->> 'nombre'), btrim(coalesce(p ->> 'sub', '')),
      p ->> 'foto', (p ->> 'foto_w')::int, (p ->> 'foto_h')::int, p -> 'filas', coalesce(v_por, ''));
  else
    update public.productos_nuevos set fam = p ->> 'fam', mod = btrim(p ->> 'mod'), art = btrim(p ->> 'art'),
      nombre = btrim(p ->> 'nombre'), sub = btrim(coalesce(p ->> 'sub', '')), foto = p ->> 'foto',
      foto_w = (p ->> 'foto_w')::int, foto_h = (p ->> 'foto_h')::int, filas = p -> 'filas'
    where id = v_id;
    if not found then raise exception 'no-existe' using errcode = 'P0002'; end if;
  end if;
  return json_build_object('id', v_id, 'extra', public.catalogo_extra());
exception
  when check_violation or not_null_violation or invalid_text_representation then
    raise exception 'datos' using errcode = '22023';
end;
$$;

-- borra un producto nuevo (los del PDF solo se pueden quitar, no borrar)
create or replace function public.eliminar_producto(p_id text)
returns json
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.es_ceo() then raise exception 'permiso' using errcode = '42501'; end if;
  delete from public.productos_nuevos where id = p_id;
  if not found then raise exception 'no-existe' using errcode = 'P0002'; end if;
  delete from public.productos_ocultos where id = p_id;
  return public.catalogo_extra();
end;
$$;

-- ------------------------------------------------------------------------------------------------ permisos
alter table public.pedidos enable row level security;
alter table public.productos_ocultos enable row level security;
alter table public.productos_nuevos enable row level security;
revoke all on table public.pedidos, public.productos_ocultos, public.productos_nuevos from anon, authenticated;
grant select, insert, update, delete on table public.pedidos, public.productos_ocultos, public.productos_nuevos to service_role;

revoke all on function public.registrar_pedido(text, text), public.mis_pedidos(), public.pedidos_ceo(), public.catalogo_extra(),
  public.ocultar_producto(text, boolean), public.guardar_producto(jsonb), public.eliminar_producto(text) from public, anon;
grant execute on function public.registrar_pedido(text, text), public.mis_pedidos(), public.pedidos_ceo(), public.catalogo_extra(),
  public.ocultar_producto(text, boolean), public.guardar_producto(jsonb), public.eliminar_producto(text) to authenticated;

-- ------------------------------------------------------------------------------------------------ fotos de los productos nuevos
-- almacén público (las fotos del catálogo ya lo son); solo el CEO sube, cambia o borra
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('productos', 'productos', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

create policy "productos: el CEO sube fotos" on storage.objects for insert to authenticated
  with check (bucket_id = 'productos' and public.es_ceo());
create policy "productos: el CEO cambia fotos" on storage.objects for update to authenticated
  using (bucket_id = 'productos' and public.es_ceo());
create policy "productos: el CEO borra fotos" on storage.objects for delete to authenticated
  using (bucket_id = 'productos' and public.es_ceo());
