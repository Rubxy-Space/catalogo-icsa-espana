-- Catálogo General ICSA España · lectura automática de DELSOL
--
-- Cada 5 minutos, pg_cron llama a la función «sincronizar-delsol» con la acción «automatico». La función decide qué toca
-- (hora de Madrid):
--   · precios y stock: de lunes a viernes, de 7:00 a 20:00, una vez por hora;
--   · clientes: cada noche, entre la 1:00 y las 5:00.
-- Si una lectura no cabe en una llamada, la siguiente sigue por donde se quedó (estado en sincronizacion_auto).
-- La llamada lleva una clave que se genera aquí dentro, se guarda cifrada en Vault y no aparece en ningún archivo.

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

create table public.sincronizacion_auto (
  tarea text primary key check (tarea in ('precios', 'clientes')),
  siguiente jsonb,               -- por dónde seguir si la última lectura quedó a medias (null = terminada)
  empezada timestamptz,          -- inicio de la lectura en curso o de la última
  terminada timestamptz,         -- fin de la última lectura completa
  ocupada timestamptz,           -- hay una llamada trabajando desde entonces (evita dos a la vez)
  fallo timestamptz,             -- último error; se espera media hora antes de reintentar
  error text not null default '' check (char_length(error) <= 300)
);
insert into public.sincronizacion_auto (tarea) values ('precios'), ('clientes') on conflict do nothing;

alter table public.sincronizacion_auto enable row level security;
revoke all on table public.sincronizacion_auto from anon, authenticated;
grant select, insert, update, delete on table public.sincronizacion_auto to service_role;

-- clave de las llamadas automáticas: aleatoria, creada en la propia base de datos
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'clave_cron_delsol') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'clave_cron_delsol',
      'Clave con la que pg_cron llama a sincronizar-delsol');
  end if;
end;
$$;

-- la función del servidor comprueba la clave que le llega (solo la puede llamar con la clave secreta)
create or replace function public.clave_cron_valida(p_clave text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(p_clave, '') <> '' and exists (
    select 1 from vault.decrypted_secrets s where s.name = 'clave_cron_delsol' and s.decrypted_secret = p_clave
  );
$$;
revoke all on function public.clave_cron_valida(text) from public, anon, authenticated;
grant execute on function public.clave_cron_valida(text) to service_role;

-- cada 5 minutos (la función decide si toca algo; si no, contesta enseguida)
select cron.unschedule(jobid) from cron.job where jobname = 'delsol-automatico';
select cron.schedule('delsol-automatico', '*/5 * * * *', $cron$
  select net.http_post(
    url := 'https://ketaoqjxsqeczsefqzhf.supabase.co/functions/v1/sincronizar-delsol',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-clave', (select decrypted_secret from vault.decrypted_secrets where name = 'clave_cron_delsol')
    ),
    body := '{"accion":"automatico"}'::jsonb,
    timeout_milliseconds := 150000
  );
$cron$);
