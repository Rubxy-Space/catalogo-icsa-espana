-- Catálogo General ICSA España · clientes de DELSOL para elegir el cliente del pedido
--
-- La función «sincronizar-delsol» lee los clientes de DELSOL (solo lectura) y guarda aquí lo justo para el pedido:
-- nombre, nombre comercial, contacto, teléfono, correo, población, provincia y agente. Ni NIF ni datos bancarios.
-- Cada cuenta solo encuentra los que le tocan: CEO y comercial, todos; representante, los de su código de agente;
-- cliente, solo a sí mismo.

create table public.clientes_delsol (
  codigo text primary key check (codigo ~ '^[0-9]{1,10}$'),
  nombre text not null default '' check (char_length(nombre) <= 120),
  comercial text not null default '' check (char_length(comercial) <= 120),  -- nombre comercial
  contacto text not null default '' check (char_length(contacto) <= 120),
  telefono text not null default '' check (char_length(telefono) <= 60),
  email text not null default '' check (char_length(email) <= 120),
  poblacion text not null default '' check (char_length(poblacion) <= 80),
  provincia text not null default '' check (char_length(provincia) <= 80),
  agente text not null default '' check (agente ~ '^[0-9]{0,10}$'),
  busca text not null default '',  -- nombre, código y población en minúsculas y sin tildes, para buscar
  leido timestamptz not null default now()
);
create index clientes_delsol_agente on public.clientes_delsol (agente);

alter table public.clientes_delsol enable row level security;
revoke all on table public.clientes_delsol from anon, authenticated;
grant select, insert, update, delete on table public.clientes_delsol to service_role;

create or replace function public.normalizar(t text)
returns text
language sql
immutable
set search_path = ''
as $$
  select translate(lower(coalesce(t, '')), 'áàäâéèëêíìïîóòöôúùüûñç', 'aaaaeeeeiiiioooouuuunc');
$$;

-- hasta 20 clientes que contienen el texto buscado, de los que puede ver quien busca
create or replace function public.buscar_clientes(p_q text)
returns json
language sql
stable
security definer
set search_path = ''
as $$
  with yo as (
    select c.rol, c.agente, c.cliente_delsol from public.cuentas c
    where c.id = auth.uid() and c.estado = 'activa' and not c.clave_provisional
  ), q as (
    select replace(replace(public.normalizar(btrim(left(coalesce(p_q, ''), 60))), '%', ''), '_', '') as t
  )
  select case when exists (select 1 from yo) then coalesce((
    select json_agg(x order by x.nombre) from (
      select d.codigo, d.nombre, d.comercial, d.contacto, d.telefono, d.email, d.poblacion, d.provincia
      from public.clientes_delsol d, yo, q
      where (yo.rol in ('ceo', 'comercial')
             or (yo.rol = 'representante' and yo.agente <> '' and d.agente = yo.agente)
             or (yo.rol = 'cliente' and yo.cliente_delsol <> '' and d.codigo = yo.cliente_delsol))
        and (q.t = '' or d.busca like '%' || q.t || '%')
      order by d.nombre
      limit 20
    ) x
  ), '[]'::json) end;
$$;

revoke all on function public.buscar_clientes(text) from public, anon;
grant execute on function public.buscar_clientes(text) to authenticated;
