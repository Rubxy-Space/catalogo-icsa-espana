-- Catálogo General ICSA España · precio y stock de los artículos ICSA leídos de DELSOL
--
-- La función del servidor «sincronizar-delsol» lee de DELSOL (API DELSOL) los artículos cuyo código empieza por 55/
-- (son los de ICSA) y guarda aquí su precio y su stock. Nada más de DELSOL se guarda: ni otras marcas ni clientes.
-- La lista de artículos 55/ y su equivalencia con el catálogo se carga desde el Mac de Rubén con
-- _generador/cargar_articulos_55.py (los datos no se suben a GitHub).

create table public.articulos_delsol (
  codigo text primary key check (codigo ~ '^55/[A-Za-z0-9./-]{1,37}$'),
  ref_catalogo text not null default '' check (char_length(ref_catalogo) <= 40),  -- código del catálogo ICSA
  descripcion text not null default '' check (char_length(descripcion) <= 120),
  precio numeric(12, 4),          -- precio de venta de la tarifa elegida, sin IVA
  stock numeric(12, 3),
  leido timestamptz,              -- última lectura correcta desde DELSOL
  error text not null default '' check (char_length(error) <= 300)  -- último fallo al leerlo
);
create index articulos_delsol_ref on public.articulos_delsol (ref_catalogo);

comment on table public.articulos_delsol is 'Artículos ICSA (55/) de DELSOL con precio y stock. Los escribe la función sincronizar-delsol.';

create table public.sincronizaciones (
  id bigint generated always as identity primary key,
  inicio timestamptz not null default now(),
  fin timestamptz,
  por text not null default '',
  leidos int not null default 0,
  errores int not null default 0,
  mensaje text not null default ''
);

-- cerradas con la clave pública; la función del servidor (service_role) necesita sus permisos explícitos
alter table public.articulos_delsol enable row level security;
alter table public.sincronizaciones enable row level security;
revoke all on table public.articulos_delsol, public.sincronizaciones from anon, authenticated;
grant select, insert, update, delete on table public.articulos_delsol, public.sincronizaciones to service_role;

-- precio y stock para el catálogo: solo con una cuenta activa que ya ha puesto su contraseña
create or replace function public.precios_catalogo()
returns json
language sql
stable
security definer
set search_path = ''
as $$
  select case when exists (
    select 1 from public.cuentas c where c.id = auth.uid() and c.estado = 'activa' and not c.clave_provisional
  ) then coalesce((
    select json_agg(json_build_object('ref', a.ref_catalogo, 'codigo', a.codigo, 'precio', a.precio, 'stock', a.stock, 'leido', a.leido))
    from public.articulos_delsol a
    where a.ref_catalogo <> '' and a.leido is not null
  ), '[]'::json) end;
$$;

revoke all on function public.precios_catalogo() from public, anon;
grant execute on function public.precios_catalogo() to authenticated;
