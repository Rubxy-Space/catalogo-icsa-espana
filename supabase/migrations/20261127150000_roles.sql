-- Catálogo General ICSA España · roles de las cuentas
--
-- comercial: de Sebalcab; representante: agencia externa que vende para Sebalcab; cliente: compra solo para sí mismo
-- (sus pedidos van siempre a su nombre y a su código de cliente en DELSOL); ceo: lleva el panel.
-- Los pedidos guardan el rol de quien los hizo y el código de cliente en DELSOL al que irán.

alter table public.cuentas drop constraint cuentas_rol_check;
alter table public.cuentas add constraint cuentas_rol_check check (rol in ('comercial', 'representante', 'cliente', 'ceo'));
alter table public.cuentas add column cliente_delsol text not null default '' check (cliente_delsol ~ '^[0-9]{0,10}$');
comment on column public.cuentas.cliente_delsol is 'Código del cliente en DELSOL de una cuenta de cliente: sus pedidos van siempre a ese cliente.';

alter table public.pedidos add column rol text not null default '';
alter table public.pedidos add column cliente_delsol text not null default '' check (cliente_delsol ~ '^[0-9]{0,10}$');

create or replace function public.mi_cuenta()
returns json
language sql
stable
security definer
set search_path = ''
as $$
  select json_build_object(
    'id', c.id, 'email', c.email, 'rol', c.rol, 'estado', c.estado, 'nombre', c.nombre, 'telefono', c.telefono,
    'zona', c.zona, 'agente', c.agente, 'creada', c.creada, 'ultimoAcceso', c.ultimo_acceso,
    'claveProvisional', c.clave_provisional, 'clienteDelsol', c.cliente_delsol
  )
  from public.cuentas c
  where c.id = auth.uid() and c.estado = 'activa';
$$;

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
  v_cod text := '';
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
  -- k: código del cliente en DELSOL elegido al hacer el pedido (solo números)
  if coalesce(v_o -> 'c' ->> 'k', '') ~ '^[0-9]{1,10}$' then v_cod := v_o -> 'c' ->> 'k'; end if;
  foreach k in array array['e', 'p', 't', 'm', 'o'] loop
    if v_o -> 'c' ? k then
      if char_length(v_o -> 'c' ->> k) > 300 then raise exception 'datos' using errcode = '22023'; end if;
      v_cli := v_cli || jsonb_build_object(k, v_o -> 'c' ->> k);
    end if;
  end loop;
  -- una cuenta de cliente compra siempre para sí misma: su nombre y su código de DELSOL, diga lo que diga el pedido
  if v_c.rol = 'cliente' then
    v_cli := v_cli || jsonb_build_object('e', v_c.nombre);
    v_cod := v_c.cliente_delsol;
  end if;
  -- el mismo pedido enviado otra vez (por ejemplo, al reintentar) no se duplica
  select * into v_ya from public.pedidos p where p.numero = v_o ->> 'n';
  if found then
    if v_ya.cuenta_id is distinct from v_c.id or v_ya.datos <> p_datos then
      raise exception 'existe' using errcode = '23505';
    end if;
    return json_build_object('numero', v_ya.numero, 'creado', v_ya.creado, 'estado', v_ya.estado);
  end if;
  insert into public.pedidos (numero, cuenta_id, comercial, usuario, agente, rol, cliente, cliente_delsol, lineas, referencias, unidades, datos, control)
  values (v_o ->> 'n', v_c.id, v_c.nombre, v_c.email, v_c.agente, v_c.rol, v_cli, v_cod, v_o -> 'i', v_ref, v_uds, p_datos, p_control)
  returning * into v_ya;
  return json_build_object('numero', v_ya.numero, 'creado', v_ya.creado, 'estado', v_ya.estado);
end;
$$;

create or replace function public.mis_pedidos()
returns json
language sql
stable
security definer
set search_path = ''
as $$
  select case when public.cuenta_lista() then coalesce((
    select json_agg(x order by x.creado desc) from (
      select p.numero, p.creado, p.cliente, p.cliente_delsol, p.referencias, p.unidades, p.estado, p.datos, p.control
      from public.pedidos p where p.cuenta_id = auth.uid() order by p.creado desc limit 200
    ) x
  ), '[]'::json) end;
$$;

create or replace function public.pedidos_ceo()
returns json
language sql
stable
security definer
set search_path = ''
as $$
  select case when public.es_ceo() then coalesce((
    select json_agg(x order by x.creado desc) from (
      select p.numero, p.creado, p.comercial, p.usuario, p.agente, p.rol, p.cliente, p.cliente_delsol, p.lineas, p.referencias, p.unidades,
             p.estado, p.delsol_numero, p.delsol_error, p.datos, p.control
      from public.pedidos p order by p.creado desc limit 2000
    ) x
  ), '[]'::json) end;
$$;
