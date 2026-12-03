-- Catálogo General ICSA España · seguridad de los pedidos
--
-- 1. El código de cliente de DELSOL que llega en el pedido se comprueba aquí, no solo en la web:
--    · representante: solo clientes de DELSOL con su código de agente;
--    · comercial y CEO: cualquier cliente que exista en DELSOL;
--    · cliente: siempre el suyo (ya era así).
--    Antes, un representante que manipulara la petición podía poner un pedido a nombre de un cliente que no es suyo.
-- 2. Tope de pedidos por cuenta: 30 en una hora. Frena el envío masivo si alguien se hace con una contraseña.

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
  elsif v_cod <> '' then
    -- el cliente elegido tiene que existir en DELSOL y, para un representante, ser de su código de agente
    if not exists (
      select 1 from public.clientes_delsol d
      where d.codigo = v_cod
        and (v_c.rol in ('ceo', 'comercial') or (v_c.rol = 'representante' and v_c.agente <> '' and d.agente = v_c.agente))
    ) then
      raise exception 'cliente-ajeno' using errcode = '42501';
    end if;
  end if;
  -- el mismo pedido enviado otra vez (por ejemplo, al reintentar) no se duplica
  select * into v_ya from public.pedidos p where p.numero = v_o ->> 'n';
  if found then
    if v_ya.cuenta_id is distinct from v_c.id or v_ya.datos <> p_datos then
      raise exception 'existe' using errcode = '23505';
    end if;
    return json_build_object('numero', v_ya.numero, 'creado', v_ya.creado, 'estado', v_ya.estado);
  end if;
  -- tope: 30 pedidos nuevos por cuenta en la última hora
  if (select count(*) from public.pedidos p where p.cuenta_id = v_c.id and p.creado > now() - interval '1 hour') >= 30 then
    raise exception 'muchos-pedidos' using errcode = '54000';
  end if;
  insert into public.pedidos (numero, cuenta_id, comercial, usuario, agente, rol, cliente, cliente_delsol, lineas, referencias, unidades, datos, control)
  values (v_o ->> 'n', v_c.id, v_c.nombre, v_c.email, v_c.agente, v_c.rol, v_cli, v_cod, v_o -> 'i', v_ref, v_uds, p_datos, p_control)
  returning * into v_ya;
  return json_build_object('numero', v_ya.numero, 'creado', v_ya.creado, 'estado', v_ya.estado);
end;
$$;

revoke all on function public.registrar_pedido(text, text) from public, anon;
grant execute on function public.registrar_pedido(text, text) to authenticated;
