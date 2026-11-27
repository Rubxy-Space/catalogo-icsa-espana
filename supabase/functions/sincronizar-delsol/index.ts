// Catálogo General ICSA España · función del servidor «sincronizar-delsol»
//
// Lee de DELSOL (API DELSOL, empresas en la nube) el precio y el stock de los artículos ICSA, los que tienen el
// código 55/, y los guarda en public.articulos_delsol. Solo lee esos artículos: la lista sale de la propia tabla, que se
// carga con _generador/cargar_articulos_55.py, y cualquier código que no empiece por 55/ se descarta antes de llamar.
//
// La lanza el CEO desde su panel. Acciones:
//   · estado: si están las credenciales, cuántos artículos hay y la última actualización;
//   · probar: entra en DELSOL y lee un artículo, para ver que todo responde y qué columnas trae;
//   · sincronizar: lee precio y stock de un tramo de artículos (desde, cuantos) y dice por dónde seguir.
// Responde { ok: true, datos } o { ok: false, codigo, detalle }.
//
// La API pública documentada (https://apidoc.sdelsol.com) solo tiene Autenticar y LeerRegistro, que devuelve un
// registro por llamada: por eso se lee artículo a artículo. Las tablas y columnas son las de FactuSOL (F_LTA tarifas,
// F_STO stock) y se comprueban con «probar» la primera vez.
//
// Credenciales (secretos de Supabase, nunca en el código): DELSOL_FABRICANTE, DELSOL_CLIENTE, DELSOL_BASE_DATOS,
// DELSOL_CLAVE. Opcionales: DELSOL_EJERCICIO (año; por defecto el actual), DELSOL_TARIFA (por defecto 1),
// DELSOL_ALMACEN (por defecto, el primero que devuelva DELSOL). Se guardan con supabase/guardar-credenciales-delsol.sh.
//
// Se despliega con: supabase functions deploy sincronizar-delsol --no-verify-jwt --use-api

import { createClient } from "jsr:@supabase/supabase-js@2";

type Datos = Record<string, unknown>;
type Fila = Record<string, unknown>;

export const RE_ICSA = /^55\/[A-Za-z0-9.\/-]{1,37}$/;
// tablas y columnas de DELSOL que se usan (esquema de FactuSOL)
export const T = {
  articulo: { tabla: "F_ART", codigo: "CODART", descripcion: "DESART" },
  tarifa: { tabla: "F_LTA", codigo: "ARTLTA", tarifa: "TARLTA", precio: "PRELTA" },
  stock: { tabla: "F_STO", codigo: "ARTSTO", almacen: "ALMSTO", disponible: "DISSTO", actual: "ACTSTO" },
};
const EN_PARALELO = 4;
const TIEMPO_MAX = 110_000; // antes del límite de la función: lo que falte se pide en otra llamada

class Fallo extends Error {
  codigo: string;
  estado: number;
  detalle: string;
  constructor(codigo: string, estado = 400, detalle = "") { super(codigo); this.codigo = codigo; this.estado = estado; this.detalle = detalle; }
}

export interface ConfigDelsol {
  url: string;
  fabricante: string;
  cliente: string;
  baseDatos: string;
  clave: string;
  ejercicio: string;
  tarifa: string;
  almacen: string;
}

export function configDesdeEntorno(env: (k: string) => string | undefined): ConfigDelsol {
  return {
    url: (env("DELSOL_URL") || "https://api.sdelsol.com").replace(/\/+$/, ""),
    fabricante: env("DELSOL_FABRICANTE") || "",
    cliente: env("DELSOL_CLIENTE") || "",
    baseDatos: env("DELSOL_BASE_DATOS") || "",
    clave: env("DELSOL_CLAVE") || "",
    ejercicio: env("DELSOL_EJERCICIO") || String(new Date().getFullYear()),
    tarifa: env("DELSOL_TARIFA") || "1",
    almacen: env("DELSOL_ALMACEN") || "",
  };
}
export function configurada(c: ConfigDelsol) {
  return !!(c.fabricante && c.cliente && c.baseDatos && c.clave);
}

function base64(txt: string) {
  let b = "";
  for (const x of new TextEncoder().encode(txt)) b += String.fromCharCode(x);
  return btoa(b);
}
// caducidad del token de DELSOL (dura unos 3 minutos): se lee del propio token
function caducidad(token: string) {
  try {
    const p = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    if (p.exp) return p.exp * 1000 - 20_000;
  } catch { /* token sin fecha legible */ }
  return Date.now() + 60_000;
}
function numero(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

// cliente mínimo de la API DELSOL: Autenticar y LeerRegistro, con el token renovado cuando caduca
export function clienteDelsol(cfg: ConfigDelsol, pedir: typeof fetch = fetch) {
  let token = "", vence = 0, entrando: Promise<void> | null = null;
  // la documentación pide la contraseña en BASE64; si DELSOL la rechaza así, se prueba tal cual y se recuerda la buena
  let formaClave: "" | "base64" | "tal cual" = "";
  async function autenticar() {
    let ultima = "";
    for (const forma of formaClave ? [formaClave] : (["base64", "tal cual"] as const)) {
      const r = await pedir(cfg.url + "/login/Autenticar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          codigoFabricante: Number(cfg.fabricante), codigoCliente: Number(cfg.cliente),
          baseDatosCliente: cfg.baseDatos.trim(), password: forma === "base64" ? base64(cfg.clave.trim()) : cfg.clave.trim(),
        }),
      });
      const d = await r.json().catch(() => null);
      if (r.ok && d && d.respuesta === "OK" && typeof d.resultado === "string" && d.resultado) {
        token = d.resultado;
        vence = caducidad(token);
        formaClave = forma;
        return;
      }
      ultima = String((d && d.respuesta) || r.status);
      if (!/pass|clave|contrase/i.test(ultima)) break; // otro fallo (código de cliente, fabricante...): no se insiste
    }
    throw new Fallo("delsol-login", 502, ultima);
  }
  function asegurar() {
    if (token && Date.now() < vence) return Promise.resolve();
    if (!entrando) entrando = autenticar().finally(() => { entrando = null; });
    return entrando;
  }
  // un registro de la tabla que cumple el filtro (null si no hay)
  async function leer(tabla: string, filtro: string): Promise<Fila | null> {
    for (let intento = 0; intento < 2; intento++) {
      await asegurar();
      const r = await pedir(cfg.url + "/admin/LeerRegistro/" + encodeURIComponent(cfg.ejercicio) + "/" + tabla + "/" + encodeURIComponent(filtro), {
        headers: { Authorization: "Bearer " + token },
      });
      const d = await r.json().catch(() => null);
      const respuesta = String((d && d.respuesta) || "");
      if (r.status === 401 || /unauthorized/i.test(respuesta)) { token = ""; continue; } // token caducado: se pide otro
      if (r.ok && respuesta === "OK" && Array.isArray(d.resultado)) {
        const fila: Fila = {};
        for (const c of d.resultado) fila[String(c.columna)] = c.dato;
        return fila;
      }
      if (r.ok || r.status === 404) return null; // sin registro con ese filtro
      throw new Fallo("delsol", 502, tabla + ": " + (respuesta || r.status));
    }
    throw new Fallo("delsol-login", 502, "token rechazado");
  }
  return { autenticar, leer, formaClave: () => formaClave };
}

// filtro por código: los «/» del código van en la dirección de la llamada; si DELSOL no lo acepta así, se prueba con LIKE
// y «_» en su lugar (cualquier carácter), que da el mismo artículo porque todos los códigos empiezan por 55/
export function filtros(columna: string, codigo: string, extra = "") {
  if (!RE_ICSA.test(codigo)) throw new Fallo("datos");
  const y = extra ? " AND " + extra : "";
  return [columna + " = '" + codigo + "'" + y, columna + " LIKE '" + codigo.replace(/\//g, "_") + "'" + y];
}

export function crearLector(cfg: ConfigDelsol, pedir: typeof fetch = fetch) {
  const api = clienteDelsol(cfg, pedir);
  let variante = -1; // qué forma de filtro acepta DELSOL (se averigua con el primer artículo)
  async function buscar(tabla: string, columna: string, codigo: string, extra = "") {
    const fs = filtros(columna, codigo, extra);
    const orden = variante >= 0 ? [variante] : [0, 1];
    let ultimo: unknown = null, vacio = false;
    for (const i of orden) {
      try {
        const fila = await api.leer(tabla, fs[i]);
        if (fila) { variante = i; return fila; }
        vacio = true;
      } catch (e) { ultimo = e; if (e instanceof Fallo && e.codigo === "delsol-login") throw e; }
    }
    if (ultimo && !vacio) throw ultimo;
    return null;
  }
  async function precioYStock(codigo: string) {
    if (!/^\d{1,3}$/.test(cfg.tarifa) || (cfg.almacen && !/^[A-Za-z0-9]{1,5}$/.test(cfg.almacen))) throw new Fallo("delsol-config");
    const t = await buscar(T.tarifa.tabla, T.tarifa.codigo, codigo, T.tarifa.tarifa + " = " + cfg.tarifa);
    const s = await buscar(T.stock.tabla, T.stock.codigo, codigo, cfg.almacen ? T.stock.almacen + " = '" + cfg.almacen + "'" : "");
    return {
      precio: t ? numero(t[T.tarifa.precio]) : null,
      stock: s ? numero(s[T.stock.disponible] ?? s[T.stock.actual]) : null,
      filas: { tarifa: t, stock: s },
    };
  }
  return { api, buscar, precioYStock, variante: () => variante };
}

// deno-lint-ignore no-explicit-any
export function crearManejador(admin: any, cfg: ConfigDelsol, origenes: string[], pedir: typeof fetch = fetch) {
  async function codigos(desde: number, cuantos: number): Promise<string[]> {
    const { data, error } = await admin.from("articulos_delsol").select("codigo").order("codigo").range(desde, desde + cuantos - 1);
    if (error) throw error;
    return (data || []).map((x: Fila) => String(x.codigo)).filter((c: string) => RE_ICSA.test(c));
  }
  // deno-lint-ignore no-explicit-any
  async function contar(filtro?: (q: any) => any) {
    let q = admin.from("articulos_delsol").select("codigo", { count: "exact", head: true });
    if (filtro) q = filtro(q);
    const { count, error } = await q;
    if (error) throw error;
    return count || 0;
  }
  function sinConfig() { if (!configurada(cfg)) throw new Fallo("delsol-sin-configurar", 409); }

  const ACCIONES: Record<string, (b: Datos, ceo: Fila) => Promise<unknown>> = {
    async estado() {
      const { data, error } = await admin.from("sincronizaciones").select("*").order("id", { ascending: false }).limit(1);
      if (error) throw error;
      return {
        configurada: configurada(cfg),
        articulos: await contar(),
        conPareja: await contar((q) => q.neq("ref_catalogo", "")),
        leidos: await contar((q) => q.not("leido", "is", null)),
        ultima: (data && data[0]) || null,
      };
    },
    async probar(b) {
      sinConfig();
      const codigo = typeof b.codigo === "string" && b.codigo ? b.codigo : (await codigos(0, 1))[0];
      if (!codigo) throw new Fallo("delsol-sin-articulos", 409);
      if (!RE_ICSA.test(codigo)) throw new Fallo("datos");
      const lector = crearLector(cfg, pedir);
      await lector.api.autenticar();
      const art = await lector.buscar(T.articulo.tabla, T.articulo.codigo, codigo);
      const ps = await lector.precioYStock(codigo);
      // solo nombres de columnas y lo justo de ese artículo 55/: nada de clientes ni de otras marcas
      return {
        codigo,
        encontrado: !!art,
        descripcion: art ? String(art[T.articulo.descripcion] ?? "") : "",
        precio: ps.precio,
        stock: ps.stock,
        filtro: lector.variante() === 1 ? "LIKE" : "igual",
        clave: lector.api.formaClave(),
        columnas: {
          articulo: art ? Object.keys(art) : [],
          tarifa: ps.filas.tarifa ? Object.keys(ps.filas.tarifa) : [],
          stock: ps.filas.stock ? Object.keys(ps.filas.stock) : [],
        },
      };
    },
    async sincronizar(b, ceo) {
      sinConfig();
      const desde = Math.max(0, Math.floor(Number(b.desde) || 0));
      const cuantos = Math.min(500, Math.max(1, Math.floor(Number(b.cuantos) || 500)));
      const lista = await codigos(desde, cuantos);
      const inicio = Date.now();
      const lector = crearLector(cfg, pedir);
      await lector.api.autenticar(); // si las credenciales fallan, se para aquí sin tocar nada
      let i = 0, leidos = 0, errores = 0, cortado = false;
      async function trabajador() {
        while (i < lista.length) {
          if (Date.now() - inicio > TIEMPO_MAX) { cortado = true; return; }
          const codigo = lista[i++];
          let cambios: Fila;
          try {
            const ps = await lector.precioYStock(codigo);
            cambios = { precio: ps.precio, stock: ps.stock, leido: new Date().toISOString(), error: ps.precio === null && ps.stock === null ? "sin precio ni stock en DELSOL" : "" };
            leidos++;
          } catch (e) {
            if (e instanceof Fallo && e.codigo === "delsol-login") throw e;
            cambios = { error: String(e instanceof Fallo ? e.codigo + " " + e.detalle : (e as Error).message).slice(0, 300) };
            errores++;
          }
          const { error } = await admin.from("articulos_delsol").update(cambios).eq("codigo", codigo);
          if (error) throw error;
        }
      }
      // cada trabajador termina el artículo que tiene antes de parar, así que los «i» primeros están hechos
      await Promise.all(Array.from({ length: EN_PARALELO }, trabajador));
      const siguiente = desde + i;
      const quedan = (cortado && i < lista.length) || lista.length === cuantos;
      await admin.from("sincronizaciones").insert({
        fin: new Date().toISOString(), por: String(ceo.email), leidos, errores,
        mensaje: "artículos " + (desde + 1) + "–" + siguiente + (quedan ? " (sigue)" : ""),
      });
      return { leidos, errores, siguiente: quedan ? siguiente : null };
    },
  };

  return async function (req: Request): Promise<Response> {
    const origen = req.headers.get("origin") || "";
    const cabeceras: Record<string, string> = {
      "Access-Control-Allow-Origin": origenes.includes(origen) ? origen : origenes[0],
      "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Content-Type": "application/json; charset=utf-8",
      "Vary": "Origin",
    };
    const responder = (cuerpo: unknown, estado = 200) => new Response(JSON.stringify(cuerpo), { status: estado, headers: cabeceras });
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cabeceras });
    try {
      if (req.method !== "POST") throw new Fallo("datos", 405);
      const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
      const { data: u, error } = token ? await admin.auth.getUser(token) : { data: null, error: true };
      if (error || !u?.user) throw new Fallo("permiso", 401);
      const { data: ceo } = await admin.from("cuentas").select("*").eq("id", u.user.id).maybeSingle();
      if (!ceo || ceo.rol !== "ceo" || ceo.estado !== "activa") throw new Fallo("permiso", 403);
      let b: Datos;
      try { b = await req.json(); } catch { throw new Fallo("datos"); }
      const accion = ACCIONES[String(b.accion)];
      if (!accion) throw new Fallo("datos");
      return responder({ ok: true, datos: await accion(b, ceo) });
    } catch (e) {
      if (e instanceof Fallo) return responder({ ok: false, codigo: e.codigo, detalle: e.detalle }, e.estado);
      console.error(e);
      return responder({ ok: false, codigo: "servidor" }, 500);
    }
  };
}

if (typeof Deno !== "undefined" && Deno.env.get("SUPABASE_URL")) {
  const secreta = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("CLAVE_SECRETA") || "";
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, secreta, { auth: { persistSession: false, autoRefreshToken: false } });
  const origenes = (Deno.env.get("ORIGENES") || "https://rubxy-space.github.io,http://localhost:8125").split(",").map((s) => s.trim());
  Deno.serve(crearManejador(admin, configDesdeEntorno((k) => Deno.env.get(k)), origenes));
}
