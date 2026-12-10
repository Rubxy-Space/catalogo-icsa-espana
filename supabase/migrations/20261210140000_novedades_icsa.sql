-- Catálogo General ICSA España · artículos ICSA nuevos en FactuSOL («Novedades ICSA»)
--
-- La función sincronizar-delsol busca en DELSOL artículos 55/ que no estén en la lista (acción «nuevos», también en la
-- lectura automática cada 2 horas de lunes a viernes de 7 a 20 h) y los añade con «detectado» = cuándo se vieron.
-- La web los enseña en «Novedades ICSA» hasta que el CEO los coloca en el catálogo (un producto del panel con ese código)
-- o los descarta (novedad = 'descartada', por ejemplo un recargo o un artículo que no es de catálogo).

alter table public.articulos_delsol
  add column if not exists detectado timestamptz,
  add column if not exists novedad text not null default '' check (novedad in ('', 'descartada'));

alter table public.sincronizacion_auto drop constraint if exists sincronizacion_auto_tarea_check;
alter table public.sincronizacion_auto add constraint sincronizacion_auto_tarea_check check (tarea in ('precios', 'clientes', 'nuevos'));
insert into public.sincronizacion_auto (tarea) values ('nuevos') on conflict do nothing;

create or replace function public.precios_catalogo()
returns json
language sql
stable
security definer
set search_path = ''
as $$
  select case when public.cuenta_lista() then coalesce((
    select json_agg(json_build_object('ref', a.ref_catalogo, 'codigo', a.codigo, 'descripcion', a.descripcion,
                                      'precio', a.precio, 'stock', a.stock, 'leido', a.leido,
                                      'detectado', a.detectado, 'novedad', a.novedad) order by a.codigo)
    from public.articulos_delsol a
  ), '[]'::json) end;
$$;
revoke all on function public.precios_catalogo() from public, anon;
grant execute on function public.precios_catalogo() to authenticated;

-- el CEO descarta una novedad (o la vuelve a poner)
create or replace function public.descartar_novedad(p_codigo text, p_descartar boolean)
returns json
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.es_ceo() then raise exception 'permiso' using errcode = '42501'; end if;
  update public.articulos_delsol set novedad = case when p_descartar then 'descartada' else '' end
  where codigo = p_codigo and detectado is not null;
  if not found then raise exception 'no-existe' using errcode = 'P0002'; end if;
  return json_build_object('codigo', p_codigo, 'novedad', case when p_descartar then 'descartada' else '' end);
end;
$$;
revoke all on function public.descartar_novedad(text, boolean) from public, anon;
grant execute on function public.descartar_novedad(text, boolean) to authenticated;
