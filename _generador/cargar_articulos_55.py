"""Prepara la carga de los artículos ICSA (códigos 55/) en Supabase, con su equivalencia en el catálogo.

Lee el emparejamiento de _factusol/ (datos internos de Sebalcab, no se suben a GitHub) y escribe en la misma carpeta un
SQL que crea o pone al día cada artículo en public.articulos_delsol sin tocar su precio ni su stock.
Solo pasan los códigos que empiezan por 55/.

Uso, desde la carpeta del catálogo:
    python3 _generador/cargar_articulos_55.py
    supabase db query --linked -f _factusol/cargar-articulos-55.sql
"""
import csv
import re
import sys
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent
ENTRADA = RAIZ / "_factusol" / "emparejamiento_55.csv"
SALIDA = RAIZ / "_factusol" / "cargar-articulos-55.sql"
RE_ICSA = re.compile(r"^55/[A-Za-z0-9./-]{1,37}$")


def q(txt):
    return "'" + txt.replace("'", "''") + "'"


def main():
    filas = list(csv.DictReader(ENTRADA.open(encoding="utf-8-sig"), delimiter=";"))
    valores, fuera = [], []
    vistos = set()
    for f in filas:
        cod = f["CODIGO_FACTUSOL"].strip()
        if not RE_ICSA.match(cod) or cod in vistos:
            fuera.append(cod)
            continue
        vistos.add(cod)
        ref = f["CODIGO_CATALOGO"].strip()[:40]
        des = " ".join(f["DESCRIPCION_FACTUSOL"].split())[:120]
        valores.append(f"  ({q(cod)}, {q(ref)}, {q(des)})")
    sql = (
        "-- Generado por _generador/cargar_articulos_55.py desde _factusol/emparejamiento_55.csv. No se sube a GitHub.\n"
        "insert into public.articulos_delsol (codigo, ref_catalogo, descripcion) values\n"
        + ",\n".join(valores)
        + "\non conflict (codigo) do update set ref_catalogo = excluded.ref_catalogo, descripcion = excluded.descripcion;\n"
    )
    SALIDA.write_text(sql, encoding="utf-8")
    con_ref = sum(1 for v in valores if not v.split(", ")[1].startswith("''"))
    print(f"{len(valores)} artículos 55/ ({con_ref} con ficha en el catálogo) -> {SALIDA.relative_to(RAIZ)}")
    if fuera:
        print(f"Descartados (no son 55/ o repetidos): {len(fuera)}", file=sys.stderr)


if __name__ == "__main__":
    main()
