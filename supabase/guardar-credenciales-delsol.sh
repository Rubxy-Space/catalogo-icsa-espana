#!/bin/bash
# Catálogo General ICSA España · guarda en Supabase las credenciales de la API DELSOL.
# Las pide aquí (la contraseña sin verse al escribirla), las pasa a Supabase con un archivo temporal que se borra al
# acabar y no quedan en el historial de Terminal ni en ningún archivo del catálogo.
# Uso, desde la carpeta del catálogo:  bash supabase/guardar-credenciales-delsol.sh
set -euo pipefail
REF=ketaoqjxsqeczsefqzhf
cd "$(dirname "$0")/.."

echo "Credenciales de la API DELSOL (las que te mandó DELSOL). La contraseña no se ve al escribirla."
read -r -p "Código de fabricante: " FAB
read -r -p "Código de cliente: " CLI
read -r -p "Base de datos del cliente: " BD
read -r -s -p "Contraseña de la API: " CLAVE; echo
read -r -p "Tarifa de precios que se enseña (Enter = 1): " TAR
read -r -p "Código del almacén para el stock (Enter = el primero que dé DELSOL): " ALM

for v in "$FAB" "$CLI"; do
  [[ "$v" =~ ^[0-9]+$ ]] || { echo "El código de fabricante y el de cliente son solo números."; exit 1; }
done
[ -n "$BD" ] && [ -n "$CLAVE" ] || { echo "Falta la base de datos o la contraseña."; exit 1; }

# valor para el archivo de variables: entre comillas simples, o dobles con lo necesario escapado
valor() {
  if [[ "$1" != *"'"* ]]; then printf "'%s'" "$1"
  else local x="${1//\\/\\\\}"; x="${x//\"/\\\"}"; x="${x//\$/\\\$}"; printf '"%s"' "$x"; fi
}

TMP=$(mktemp)
trap 'rm -f "$TMP"' EXIT
chmod 600 "$TMP"
{
  echo "DELSOL_FABRICANTE=$FAB"
  echo "DELSOL_CLIENTE=$CLI"
  echo "DELSOL_BASE_DATOS=$(valor "$BD")"
  echo "DELSOL_CLAVE=$(valor "$CLAVE")"
  echo "DELSOL_TARIFA=${TAR:-1}"
  if [ -n "$ALM" ]; then echo "DELSOL_ALMACEN=$(valor "$ALM")"; fi
} > "$TMP"

supabase secrets set --project-ref "$REF" --env-file "$TMP"
echo "Guardadas. Ahora, en el Panel CEO › «Precios y stock de DELSOL», pulsa «Probar la conexión»."
