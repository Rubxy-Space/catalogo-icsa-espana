-- Catálogo General ICSA España · el CEO revisa cada pedido antes de que vaya a DELSOL
--
-- Un pedido entra como «recibido» (pendiente de revisar). El CEO lo confirma («aprobado») o lo rechaza («rechazado», con
-- un motivo que ve quien lo hizo) y puede cambiar de idea mientras no esté en DELSOL. Solo los confirmados se pasarán a
-- DELSOL como pedido de cliente («en-delsol»); eso llega en otro paso. En DELSOL no se toca nada desde aquí.

alter table public.pedidos drop constraint if exists pedidos_estado_check;
alter table public.pedidos add constraint pedidos_estado_check
  check (estado in ('recibido', 'aprobado', 'rechazado', 'en-delsol', 'error', 'anulado'));
alter table public.pedidos
  add column revisado timestamptz,
  add column revisado_por text not null default '' check (char_length(revisado_por) <= 120),
  add column motivo text not null default '' check (char_length(motivo) <= 300);

-- artículos del pedido que no tienen artículo 55/ enlazado en DELSOL (no se podrán pasar a DELSOL tal cual)
create or replace function public.sin_delsol(p_lineas jsonb)
returns int
language sql
stable
set search_path = ''
as $$
  select count(*)::int from jsonb_array_elements(coalesce(p_lineas, '[]'::jsonb)) l
  where not exists (select 1 from public.articulos_delsol a where a.ref_catalogo <> '' and a.ref_catalogo = l->>0);
$$;
revoke all on function public.sin_delsol(jsonb) from public, anon, authenticated;

-- el CEO confirma, rechaza o devuelve a pendiente un pedido
create or replace function public.revisar_pedido(p_numero text, p_estado text, p_motivo text default '')
returns json
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_quien text;
  v_p public.pedidos;
  v_motivo text := btrim(coalesce(p_motivo, ''));
begin
  if not public.es_ceo() then raise exception 'permiso' using errcode = '42501'; end if;
  if p_estado is null or p_estado not in ('recibido', 'aprobado', 'rechazado') then
    raise exception 'estado' using errcode = '22023';
  end if;
  if char_length(v_motivo) > 300 then raise exception 'motivo' using errcode = '22023'; end if;
  select coalesce(nullif(c.nombre, ''), c.email) into v_quien from public.cuentas c where c.id = auth.uid();
  select * into v_p from public.pedidos p where p.numero = p_numero for update;
  if not found then raise exception 'no-existe' using errcode = 'P0002'; end if;
  -- lo que ya está en DELSOL (o se está pasando) no se cambia desde aquí
  if v_p.estado not in ('recibido', 'aprobado', 'rechazado') then raise exception 'cerrado' using errcode = '22023'; end if;
  update public.pedidos p set
    estado = p_estado,
    motivo = case when p_estado = 'rechazado' then v_motivo else '' end,
    revisado = case when p_estado = 'recibido' then null else now() end,
    revisado_por = case when p_estado = 'recibido' then '' else left(coalesce(v_quien, ''), 120) end
  where p.numero = p_numero
  returning * into v_p;
  return json_build_object('numero', v_p.numero, 'estado', v_p.estado, 'revisado', v_p.revisado,
                           'revisado_por', v_p.revisado_por, 'motivo', v_p.motivo);
end;
$$;
revoke all on function public.revisar_pedido(text, text, text) from public, anon;
grant execute on function public.revisar_pedido(text, text, text) to authenticated;

-- quien hizo el pedido ve si está pendiente, confirmado o rechazado (y por qué)
create or replace function public.mis_pedidos()
returns json
language sql
stable
security definer
set search_path = ''
as $$
  select case when public.cuenta_lista() then coalesce((
    select json_agg(x order by x.creado desc) from (
      select p.numero, p.creado, p.cliente, p.cliente_delsol, p.referencias, p.unidades, p.estado, p.revisado, p.motivo,
             p.delsol_numero, p.datos, p.control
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
             p.estado, p.revisado, p.revisado_por, p.motivo, public.sin_delsol(p.lineas) as sin_delsol,
             p.delsol_numero, p.delsol_error, p.datos, p.control
      from public.pedidos p order by p.creado desc limit 2000
    ) x
  ), '[]'::json) end;
$$;
