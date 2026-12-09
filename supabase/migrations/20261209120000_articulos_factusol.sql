-- Catálogo General ICSA España · el catálogo enseña los artículos tal cual están en FactuSOL
--
-- precios_catalogo() devuelve todos los artículos ICSA (55/) leídos de DELSOL, enlazados o no con el catálogo, con su
-- descripción de FactuSOL, el precio de la tarifa configurada (DELSOL_TARIFA, ahora la 2) y el stock tal cual.
-- La web los usa en las tablas del catálogo, en el pedido y en el apartado «Stock ICSA». Solo para cuentas activas.

create or replace function public.precios_catalogo()
returns json
language sql
stable
security definer
set search_path = ''
as $$
  select case when public.cuenta_lista() then coalesce((
    select json_agg(json_build_object('ref', a.ref_catalogo, 'codigo', a.codigo, 'descripcion', a.descripcion,
                                      'precio', a.precio, 'stock', a.stock, 'leido', a.leido) order by a.codigo)
    from public.articulos_delsol a
  ), '[]'::json) end;
$$;

revoke all on function public.precios_catalogo() from public, anon;
grant execute on function public.precios_catalogo() to authenticated;
