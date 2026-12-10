-- Catálogo General ICSA España · comprobar la tarifa que se lee de DELSOL
-- tarifa_leida: la tarifa que trae la fila de F_LTA leída (tiene que coincidir con DELSOL_TARIFA).
-- precio_t1: precio de la tarifa 1, solo cuando se lanza la comparación (secreto DELSOL_COMPARAR=1).
alter table public.articulos_delsol
  add column if not exists tarifa_leida text not null default '' check (char_length(tarifa_leida) <= 10),
  add column if not exists precio_t1 numeric(12, 4);
