// Catálogo General ICSA España · función del servidor «sincronizar-delsol»
//
// Lee de DELSOL (API DELSOL, empresas en la nube) el precio y el stock de los artículos ICSA, los que tienen el
// código 55/, y los guarda en public.articulos_delsol. Solo lee esos artículos: la lista sale de la propia tabla, que se
// carga con _generador/cargar_articulos_55.py, y cualquier código que no empiece por 55/ se descarta antes de llamar.
//
// La lanza el CEO desde su panel. Acciones:
//   · estado: si están las credenciales, cuántos artículos hay y la última actualización;
//   · probar: entra en DELSOL y lee un artículo, para ver que todo responde y qué columnas trae;
//   · sincronizar: lee precio y stock de un tramo de artículos (desde, cuantos) y dice por dónde seguir;
//   · clientes: lee los clientes de DELSOL (F_CLI, solo lectura) por orden de código y guarda lo justo para el pedido;
//   · nuevos: busca en DELSOL artículos 55/ que no estén en la lista y los añade (salen en «Novedades ICSA»);
//   · automatico: la llama pg_cron cada 5 minutos con la cabecera x-cron-clave (migración 20261209100000). Precios y
//     stock una vez por hora de lunes a viernes de 7 a 20 h, clientes cada noche de 1 a 5 h (hora de Madrid); lo que no
//     cabe en una llamada sigue en la siguiente.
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
  cliente: { tabla: "F_CLI", codigo: "CODCLI", nombre: "NOFCLI", comercial: "NOCCLI", contacto: "PCOCLI", telefono: "TELCLI",
    email: "EMACLI", poblacion: "POBCLI", provincia: "PROCLI", agente: "AGECLI" },
};
function plano(t: unknown) { return String(t ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase(); }
function texto(v: unknown, max: number) { return String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max); }
const EN_PARALELO = 4;
const HUECOS_MAX = 400;
const MAX_CODIGO = 999999999; // leyendo clientes de uno en uno: tantos números seguidos sin cliente = se acabó la lista
const TIEMPO_MAX = 110_000;
// lectura automática (hora de Madrid)
export const AUTO = {
  precios: { dias: [1, 2, 3, 4, 5], desde: 7, hasta: 20, cada: 55 * 60_000 },
  clientes: { dias: [0, 1, 2, 3, 4, 5, 6], desde: 1, hasta: 5, cada: 20 * 3600_000 },
  nuevos: { dias: [1, 2, 3, 4, 5], desde: 7, hasta: 20, cada: 2 * 3600_000 },
  ocupada: 4 * 60_000,     // una llamada que lleva más de esto se da por muerta
  reintento: 30 * 60_000,  // tras un error, se espera esto antes de volver a probar
};
export function horaMadrid(d: Date) {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Madrid", weekday: "short", hour: "2-digit", hourCycle: "h23" }).formatToParts(d);
  const dia = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.find((x) => x.type === "weekday")!.value);
  return { dia, hora: Number(p.find((x) => x.type === "hour")!.value) };
}
// ¿toca empezar una lectura nueva de esta tarea?
export function tocaEmpezar(tarea: "precios" | "clientes" | "nuevos", terminada: string | null, ahora: Date) {
  const a = AUTO[tarea], m = horaMadrid(ahora);
  if (!a.dias.includes(m.dia) || m.hora < a.desde || m.hora >= a.hasta) return false;
  return !terminada || ahora.getTime() - Date.parse(terminada) >= a.cada;
} // antes del límite de la función: lo que falte se pide en otra llamada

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
  comparar: boolean; // DELSOL_COMPARAR=1: lee también la tarifa 1 para comparar (solo para revisar, es más lento)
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
    comparar: env("DELSOL_COMPARAR") === "1",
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

// ---- artículos 55/ nuevos en DELSOL
// La API devuelve un registro por consulta, no admite «>», «<» ni «%» en la dirección, corta los filtros de más de unos
// 229 caracteres (probado el 10/12/2026: 223 pasa, 231 da error 400) y desde mediados de diciembre de 2026 tampoco
// acepta «/» dentro del filtro. Por eso se compara el código sin barras: REPLACE(CODART,CHAR(47),'') («55101E33»).
// Se pregunta por grupos de prefijo: «uno que empiece por 55C5 y no sea ninguno de estos». Si la lista no cabe, el
// grupo se parte por el carácter siguiente, y los que empiezan por el prefijo pero por ningún subgrupo conocido se
// buscan aparte (con NOT IN si cabe y, si no, letra a letra). Cada registro nuevo se suma a los conocidos y se vuelve
// a preguntar. Los que empiezan por «55» sin barra (no son ICSA) se apuntan como conocidos pero no se devuelven.
const LIM_FILTRO = 220; // la dirección entera («/admin/LeerRegistro/2026/F_ART/» + filtro) no puede pasar de unos 260
const ALFABETO = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ.-";
const sqlTxt = (t: string) => "'" + t.replace(/'/g, "''") + "'";
export const sinBarra = (c: string) => c.toUpperCase().replace(/\//g, "");
export async function buscarNuevos(
  leer: (filtro: string) => Promise<Fila | null>, conocidos: string[], limiteMs = TIEMPO_MAX, maxNuevos = 200, enParalelo = EN_PARALELO,
): Promise<{ nuevos: Fila[]; consultas: number; cortado: boolean; avisos: string[] }> {
  const C = T.articulo.codigo, t0 = Date.now();
  const N = "REPLACE(" + C + ",CHAR(47),'')";
  const sabe = new Set(conocidos.map(sinBarra));
  const nuevos: Fila[] = [], avisos: string[] = [];
  let consultas = 0, cortado = false;
  const izq = (n: number) => "LEFT(" + N + "," + n + ")";
  const lista = (l: string[]) => "(" + l.map(sqlTxt).join(",") + ")";
  const prefijo = (p: string) => izq(p.length) + " = " + sqlTxt(p);
  async function vaciar(filtro: () => string, alEncontrar: (k: string) => void) {
    for (;;) {
      if (Date.now() - t0 > limiteMs || nuevos.length >= maxNuevos) { cortado = true; return; }
      const f0 = filtro();
      if (f0.length > LIM_FILTRO) return; // ha crecido con lo encontrado: el resto lo sigue el subgrupo
      consultas++;
      const f = await leer(f0);
      if (!f) return;
      const cod = String(f[C] ?? "").trim(), k = sinBarra(cod);
      if (!cod || !k.startsWith("55") || sabe.has(k)) {
        avisos.push("respuesta inesperada con " + f0.slice(0, 80) + ": " + cod);
        return; // DELSOL devuelve algo que no cuadra con el filtro: se deja este grupo para no dar vueltas
      }
      sabe.add(k);
      if (cod.toUpperCase().startsWith("55/")) nuevos.push(f);
      alEncontrar(k);
    }
  }
  const pila: string[] = ["55"];
  async function grupo(p: string) {
    const n = p.length;
    const dentro = [...sabe].filter((c) => c.startsWith(p));
    const simple = () => prefijo(p) + (dentro.length ? " AND " + N + " NOT IN " + lista(dentro) : "");
    if (simple().length <= LIM_FILTRO || n >= 40) {
      await vaciar(simple, (c) => { dentro.push(c); if (simple().length > LIM_FILTRO) pila.push(p); });
      return;
    }
    const hijos = [...new Set(dentro.filter((c) => c.length > n).map((c) => c.slice(0, n + 1)))];
    const exactos = dentro.filter((c) => c.length === n);
    hijos.forEach((h) => pila.push(h));
    if (!exactos.length) await vaciar(() => N + " = " + sqlTxt(p), (c) => exactos.push(c));
    const otros = () => prefijo(p) + " AND " + izq(n + 1) + " NOT IN " + lista(hijos) + (exactos.length ? " AND " + N + " NOT IN " + lista(exactos) : "");
    const nuevoHijo = (c: string) => { if (c.length > n && !hijos.includes(c.slice(0, n + 1))) { hijos.push(c.slice(0, n + 1)); pila.push(c.slice(0, n + 1)); } };
    if (otros().length <= LIM_FILTRO) await vaciar(otros, nuevoHijo);
    else {
      for (const ch of ALFABETO) {
        const h = p + ch;
        if (hijos.includes(h)) continue;
        await vaciar(() => prefijo(h), (c) => { nuevoHijo(c); });
      }
    }
  }
  let activos = 0;
  async function trabajador() {
    for (;;) {
      if (cortado) return;
      const p = pila.pop();
      if (p === undefined) {
        if (!activos) return;
        await new Promise((r) => setTimeout(r, 20));
        continue;
      }
      activos++;
      try { await grupo(p); } finally { activos--; }
    }
  }
  await Promise.all(Array.from({ length: enParalelo }, trabajador));
  return { nuevos, consultas, cortado, avisos };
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
      const txt = await r.text().catch(() => "");
      let d: Datos | null = null;
      try { d = JSON.parse(txt); } catch { d = null; }
      const respuesta = String((d && d.respuesta) || "");
      if (r.status === 401 || /unauthorized/i.test(respuesta)) { token = ""; continue; } // token caducado: se pide otro
      if (r.ok && d && respuesta === "OK" && Array.isArray(d.resultado)) {
        if (!d.resultado.length) return null; // DELSOL contesta OK con la lista vacía cuando no hay ninguno
        const fila: Fila = {};
        for (const c of d.resultado as { columna: string; dato: unknown }[]) fila[String(c.columna)] = c.dato;
        return fila;
      }
      if (r.ok || r.status === 404) return null; // sin registro con ese filtro
      // lo que diga DELSOL, para saber por qué (es un mensaje de error, no lleva datos)
      throw new Fallo("delsol", 502, tabla + ": " + (respuesta || r.status + " " + txt.replace(/\s+/g, " ").slice(0, 160)));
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
    // la descripción tal cual está en la ficha del artículo de FactuSOL
    const a = await buscar(T.articulo.tabla, T.articulo.codigo, codigo);
    const t1 = cfg.comparar && cfg.tarifa !== "1" ? await buscar(T.tarifa.tabla, T.tarifa.codigo, codigo, T.tarifa.tarifa + " = 1") : null;
    return {
      descripcion: a ? texto(a[T.articulo.descripcion], 120) : "",
      // la tarifa que trae de verdad la fila leída (por si DELSOL no respetara el filtro) y, al comparar, la tarifa 1
      tarifaLeida: t ? String(t[T.tarifa.tarifa] ?? "") : "",
      precioT1: t1 ? numero(t1[T.tarifa.precio]) : null,
      precio: t ? numero(t[T.tarifa.precio]) : null,
      stock: s ? numero(s[T.stock.disponible] ?? s[T.stock.actual]) : null,
      filas: { tarifa: t, stock: s },
    };
  }
  return { api, buscar, precioYStock, variante: () => variante };
}

// deno-lint-ignore no-explicit-any
export function crearManejador(admin: any, cfg: ConfigDelsol, origenes: string[], pedir: typeof fetch = fetch, claveSecreta = "") {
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
      const { data, error } = await admin.from("sincronizaciones").select("*").not("mensaje", "like", "clientes%").order("id", { ascending: false }).limit(1);
      if (error) throw error;
      const cl = await admin.from("clientes_delsol").select("codigo", { count: "exact", head: true });
      if (cl.error) throw cl.error;
      const uc = await admin.from("sincronizaciones").select("*").like("mensaje", "clientes%").order("id", { ascending: false }).limit(1);
      if (uc.error) throw uc.error;
      return {
        configurada: configurada(cfg),
        clientes: cl.count || 0,
        ultimaClientes: (uc.data && uc.data[0]) || null,
        articulos: await contar(),
        conPareja: await contar((q) => q.neq("ref_catalogo", "")),
        leidos: await contar((q) => q.not("leido", "is", null)),
        ultima: (data && data[0]) || null,
        novedades: (await admin.from("articulos_delsol").select("codigo", { count: "exact", head: true }).not("detectado", "is", null).eq("ref_catalogo", "").eq("novedad", "")).count || 0,
        auto: ((await admin.from("sincronizacion_auto").select("tarea, terminada, siguiente, error, fallo")).data || []),
      };
    },
    async probar(b) {
      sinConfig();
      const codigo = typeof b.codigo === "string" && b.codigo ? b.codigo : (await codigos(0, 1))[0];
      if (!codigo) throw new Fallo("delsol-sin-articulos", 409);
      if (!RE_ICSA.test(codigo)) throw new Fallo("datos");
      // para revisar: se puede probar otro ejercicio sin cambiar la configuración
      const lector = crearLector(/^\d{4}$/.test(String(b.ejercicio ?? "")) ? { ...cfg, ejercicio: String(b.ejercicio) } : cfg, pedir);
      await lector.api.autenticar();
      const art = await lector.buscar(T.articulo.tabla, T.articulo.codigo, codigo);
      const ps = await lector.precioYStock(codigo);
      // clientes: qué formas de pedir «el siguiente» admite DELSOL y si cada agente de las cuentas tiene clientes
      // (solo números de cliente y de agente, sin datos de los clientes)
      const C = T.cliente;
      const formas: Record<string, string> = {};
      for (const f of [C.codigo + " > 0", C.codigo + ">0", C.codigo + " >= 1", C.codigo + " BETWEEN 578 AND 99999999"]) {
        try { const x = await lector.api.leer(C.tabla, f); formas[f] = x ? "sí (nº " + x[C.codigo] + ")" : "no hay ninguno"; }
        catch (e) { formas[f] = "no: " + (e instanceof Fallo ? e.detalle : (e as Error).message).slice(0, 120); }
      }
      const { data: ags } = await admin.from("cuentas").select("agente").neq("agente", "");
      const porAgente: Record<string, string> = {};
      for (const a of [...new Set(((ags || []) as Fila[]).map((x) => String(x.agente)))].filter((a) => /^\d{1,8}$/.test(a)).sort()) {
        try { const x = await lector.api.leer(C.tabla, C.agente + " = " + a); porAgente[a] = x && x[C.codigo] != null ? "sí, por ejemplo el cliente nº " + x[C.codigo] : "ninguno"; }
        catch (e) { porAgente[a] = "no se ha podido mirar: " + (e instanceof Fallo ? e.detalle : (e as Error).message).slice(0, 100); }
      }
      // respuestas de DELSOL para este artículo con distintos filtros (para ver por qué no llega precio o stock)
      const crudo: Record<string, unknown> = {};
      const fsT = filtros(T.tarifa.codigo, codigo), fsS = filtros(T.stock.codigo, codigo), fsA = filtros(T.articulo.codigo, codigo);
      for (const [n, tabla, f] of [["tarifa", T.tarifa.tabla, fsT[0]], ["tarifa LIKE", T.tarifa.tabla, fsT[1]], ["tarifa 1", T.tarifa.tabla, fsT[0] + " AND " + T.tarifa.tarifa + " = 1"],
        ["tarifa 2", T.tarifa.tabla, fsT[0] + " AND " + T.tarifa.tarifa + " = 2"], ["stock", T.stock.tabla, fsS[0]], ["stock LIKE", T.stock.tabla, fsS[1]], ["artículo", T.articulo.tabla, fsA[0]]] as const) {
        try { crudo[n] = await lector.api.leer(tabla, f); } catch (e) { crudo[n] = "error: " + (e instanceof Fallo ? e.codigo + " " + e.detalle : (e as Error).message); }
      }
      // solo nombres de columnas y lo justo de ese artículo 55/: nada de clientes ni de otras marcas
      return {
        crudo, tarifa: cfg.tarifa, ejercicio: cfg.ejercicio, almacen: cfg.almacen,
        clientes: { formas, porAgente },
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
      let i = 0, leidos = 0, errores = 0, vacios = 0, cortado = false;
      async function trabajador() {
        while (i < lista.length) {
          if (Date.now() - inicio > TIEMPO_MAX) { cortado = true; return; }
          const codigo = lista[i++];
          let cambios: Fila;
          try {
            const ps = await lector.precioYStock(codigo);
            if (ps.precio === null && ps.stock === null) {
              // DELSOL no ha devuelto nada: se conserva el último precio y stock buenos, solo se apunta el aviso
              cambios = { error: "DELSOL no ha devuelto precio ni stock; se mantiene el último leído" };
              vacios++;
            } else {
              cambios = { precio: ps.precio, stock: ps.stock, leido: new Date().toISOString(), error: "" };
              if (ps.descripcion) cambios.descripcion = ps.descripcion;
              cambios.tarifa_leida = ps.tarifaLeida.slice(0, 10);
              if (cfg.comparar) cambios.precio_t1 = ps.precioT1;
            }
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
      // si DELSOL no devuelve nada de ningún artículo, algo pasa allí: se para y se reintenta más tarde
      if (i >= 10 && vacios === i) {
        await admin.from("sincronizaciones").insert({ fin: new Date().toISOString(), por: String(ceo.email), leidos: 0, errores: i,
          mensaje: "artículos: DELSOL no devuelve datos (no se ha cambiado nada)" });
        throw new Fallo("delsol-vacio", 502, "DELSOL contesta sin datos a todos los artículos");
      }
      const quedan = (cortado && i < lista.length) || lista.length === cuantos;
      await admin.from("sincronizaciones").insert({
        fin: new Date().toISOString(), por: String(ceo.email), leidos, errores,
        mensaje: "artículos " + (desde + 1) + "–" + siguiente + (quedan ? " (sigue)" : ""),
      });
      return { leidos, errores, siguiente: quedan ? siguiente : null };
    },
  };

  // artículos 55/ que están en DELSOL y no en la lista: se añaden con su descripción y la fecha en que se vieron
  ACCIONES.nuevos = async function (_b, ceo) {
    sinConfig();
    const api = clienteDelsol(cfg, pedir);
    await api.autenticar();
    const { data, error } = await admin.from("articulos_delsol").select("codigo");
    if (error) throw error;
    const conocidos = ((data || []) as Fila[]).map((x) => String(x.codigo));
    let r;
    try {
      r = await buscarNuevos((f) => api.leer(T.articulo.tabla, f), conocidos);
    } catch (e) {
      if (e instanceof Fallo && e.codigo === "delsol") throw new Fallo("delsol-nuevos", 502, e.detalle);
      throw e;
    }
    const ahora = new Date().toISOString(), guardados: string[] = [], raros: string[] = [];
    for (const f of r.nuevos) {
      const codigo = String(f[T.articulo.codigo]).trim();
      if (!RE_ICSA.test(codigo)) { raros.push(codigo); continue; }
      const { error: e2 } = await admin.from("articulos_delsol").upsert({
        codigo, descripcion: texto(f[T.articulo.descripcion], 120), detectado: ahora, novedad: "",
      }, { onConflict: "codigo", ignoreDuplicates: true });
      if (e2) throw e2;
      guardados.push(codigo);
    }
    await admin.from("sincronizaciones").insert({
      fin: new Date().toISOString(), por: String(ceo.email), leidos: guardados.length, errores: raros.length,
      mensaje: "nuevos: " + (guardados.length ? guardados.join(", ").slice(0, 400) : "ninguno") + " (" + r.consultas + " consultas" + (r.cortado ? ", cortado" : "") + ")",
    });
    return { nuevos: guardados, raros, consultas: r.consultas, cortado: r.cortado, avisos: r.avisos.slice(0, 5) };
  };

  // clientes de DELSOL, de código en código («CODCLI > último»), en tramos si no da tiempo
  ACCIONES.clientes = async function (b, ceo) {
    sinConfig();
    const desde = /^\d{1,10}$/.test(String(b.desde ?? "")) ? Number(b.desde) : 0;
    const inicio = typeof b.inicio === "string" && !isNaN(Date.parse(b.inicio)) ? b.inicio : new Date().toISOString();
    const t0 = Date.now();
    const api = clienteDelsol(cfg, pedir);
    await api.autenticar();
    const C = T.cliente;
    // «mayor»: el siguiente cliente con «CODCLI BETWEEN último+1 AND máximo» (DELSOL rechaza «>» en la dirección) y, si
    // hay un salto de números, se comprueba que en el hueco no hay ninguno, para no saltarse clientes aunque DELSOL no
    // los devuelva en orden. Si no admite BETWEEN, «igual»: CODCLI = n de uno en uno (en grupos), hasta HUECOS_MAX
    // números seguidos sin cliente.
    let modo = b.modo === "igual" ? "igual" : "mayor", huecos = Math.max(0, Number(b.huecos) || 0);
    // se comprueban todos los huecos (en DELSOL de Sebalcab son unos 80: apenas 80 consultas más); «enOrden» solo cuenta
    // los que estaban vacíos, y pasa a negativo si DELSOL devolvió alguno desordenado
    let enOrden = Math.max(0, Number(b.enOrden) || 0);
    let ultimo = desde, leidos = 0, fin = false, lote: Fila[] = [];
    async function guardar() {
      if (!lote.length) return;
      const { error } = await admin.from("clientes_delsol").upsert(lote, { onConflict: "codigo" });
      if (error) throw error;
      lote = [];
    }
    function aFila(f: Fila, cod: number): Fila {
      const fila = {
        codigo: String(cod), nombre: texto(f[C.nombre], 120), comercial: texto(f[C.comercial], 120), contacto: texto(f[C.contacto], 120),
        telefono: texto(f[C.telefono], 60), email: texto(f[C.email], 120), poblacion: texto(f[C.poblacion], 80), provincia: texto(f[C.provincia], 80),
        agente: /^\d{1,10}$/.test(String(f[C.agente] ?? "")) && Number(f[C.agente]) > 0 ? String(Number(f[C.agente])) : "", leido: inicio,
      } as Fila;
      fila.busca = plano([fila.nombre, fila.comercial, fila.codigo, fila.poblacion, fila.provincia].join(" "));
      return fila;
    }
    while (Date.now() - t0 < TIEMPO_MAX) {
      if (modo === "mayor") {
        let f: Fila | null;
        const entre = (a: number, z: number) => api.leer(C.tabla, C.codigo + " BETWEEN " + a + " AND " + z);
        try {
          f = await entre(ultimo + 1, MAX_CODIGO);
        } catch (e) {
          if (e instanceof Fallo && e.codigo === "delsol" && leidos === 0 && ultimo === desde) { modo = "igual"; continue; }
          throw e;
        }
        if (!f) { fin = true; break; }
        let cod = Number(f[C.codigo]);
        if (!Number.isInteger(cod) || cod <= ultimo) { modo = "igual"; continue; } // respuesta rara: de uno en uno
        // ¿hay alguno más bajo en el hueco? (si DELSOL los diera desordenados, se toma el más bajo)
        for (let vueltas = 0; cod - ultimo > 1 && vueltas < 40; vueltas++) {
          const g = await entre(ultimo + 1, cod - 1);
          const c2 = g ? Number(g[C.codigo]) : NaN;
          if (!g || !Number.isInteger(c2) || c2 <= ultimo || c2 >= cod) { if (vueltas === 0) enOrden++; break; }
          f = g; cod = c2; enOrden = -1000; // desordenados: se sigue comprobando siempre
        }
        lote.push(aFila(f, cod)); ultimo = cod; leidos++;
      } else {
        const nums = Array.from({ length: EN_PARALELO * 2 }, (_, i) => ultimo + 1 + i);
        const filas = await Promise.all(nums.map((n) => api.leer(C.tabla, C.codigo + " = " + n)));
        for (let i = 0; i < nums.length; i++) {
          const f = filas[i];
          if (f && Number(f[C.codigo]) === nums[i]) { lote.push(aFila(f, nums[i])); leidos++; huecos = 0; } else huecos++;
          ultimo = nums[i];
          if (huecos >= HUECOS_MAX) { fin = true; break; }
        }
        if (fin) break;
      }
      if (lote.length >= 50) await guardar();
    }
    await guardar();
    if (fin) {
      // los que ya no están en DELSOL se quitan, solo al terminar una lectura completa y si esta ha traído al menos el 90 %
      // de los que había (si DELSOL contesta vacío o a medias, no se borra nada)
      const tot = await admin.from("clientes_delsol").select("codigo", { count: "exact", head: true });
      const nuevos = await admin.from("clientes_delsol").select("codigo", { count: "exact", head: true }).gte("leido", inicio);
      if (tot.error || nuevos.error) throw tot.error || nuevos.error;
      if ((nuevos.count || 0) < 0.9 * (tot.count || 0)) {
        await admin.from("sincronizaciones").insert({ fin: new Date().toISOString(), por: String(ceo.email), leidos, errores: 0,
          mensaje: "clientes: DELSOL solo ha devuelto " + (nuevos.count || 0) + " de " + (tot.count || 0) + " (no se ha borrado ninguno)" });
        throw new Fallo("delsol-vacio", 502, "DELSOL ha devuelto muy pocos clientes");
      }
      const { error } = await admin.from("clientes_delsol").delete().lt("leido", inicio);
      if (error) throw error;
    }
    await admin.from("sincronizaciones").insert({
      fin: new Date().toISOString(), por: String(ceo.email), leidos, errores: 0,
      mensaje: "clientes" + (fin ? "" : " (sigue desde el " + ultimo + ")"),
    });
    return { leidos, siguiente: fin ? null : ultimo, inicio, modo, huecos, enOrden };
  };

  // lectura automática: sigue la que quedó a medias o empieza la que toque; una tarea por llamada
  const SISTEMA: Fila = { email: "automático", rol: "ceo" };
  ACCIONES.automatico = async function () {
    if (!configurada(cfg)) return { hecho: "sin credenciales" };
    const { data, error } = await admin.from("sincronizacion_auto").select("*");
    if (error) throw error;
    const filas = (data || []) as Fila[];
    const ahora = new Date();
    const de = (t: string) => filas.find((f) => f.tarea === t);
    const enCurso = filas.find((f) => f.siguiente);
    const tarea = enCurso ? String(enCurso.tarea)
      : (["nuevos", "precios", "clientes"] as const).find((t) => de(t) && tocaEmpezar(t, (de(t)!.terminada as string) || null, ahora));
    if (!tarea) return { hecho: "nada" };
    const f = de(tarea)!;
    if (f.fallo && ahora.getTime() - Date.parse(String(f.fallo)) < AUTO.reintento) return { hecho: "esperando tras un error" };
    // se reserva la tarea: si otra llamada la tiene (y no está muerta), esta no hace nada
    const libre = new Date(ahora.getTime() - AUTO.ocupada).toISOString();
    const r = await admin.from("sincronizacion_auto").update({ ocupada: ahora.toISOString() }).eq("tarea", tarea)
      .or("ocupada.is.null,ocupada.lt." + libre).select("tarea");
    if (r.error) throw r.error;
    if (!r.data || !r.data.length) return { hecho: "ocupada" };
    const seguir = (f.siguiente || null) as Datos | null;
    try {
      let siguiente: Datos | null;
      if (tarea === "nuevos") {
        await ACCIONES.nuevos({}, SISTEMA);
        siguiente = null;
      } else if (tarea === "precios") {
        const x = await ACCIONES.sincronizar({ desde: seguir ? seguir.desde : 0, cuantos: 500 }, SISTEMA) as { siguiente: number | null };
        siguiente = x.siguiente === null ? null : { desde: x.siguiente };
      } else {
        const x = await ACCIONES.clientes(seguir ? { ...seguir } : {}, SISTEMA) as Datos;
        siguiente = x.siguiente === null ? null : { desde: x.siguiente, inicio: x.inicio, modo: x.modo, huecos: x.huecos, enOrden: x.enOrden };
      }
      const cambios: Fila = { siguiente: siguiente as unknown as string, ocupada: null, fallo: null, error: "" };
      if (!seguir) cambios.empezada = ahora.toISOString();
      if (!siguiente) cambios.terminada = new Date().toISOString();
      await admin.from("sincronizacion_auto").update(cambios).eq("tarea", tarea);
      return { hecho: tarea, sigue: !!siguiente };
    } catch (e) {
      const txt = e instanceof Fallo ? (e.codigo + " " + e.detalle).trim() : String((e as Error).message || e);
      await admin.from("sincronizacion_auto").update({ ocupada: null, fallo: new Date().toISOString(), error: txt.slice(0, 300) }).eq("tarea", tarea);
      throw e;
    }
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
      // llamada de pg_cron: solo la acción automática, con la clave guardada en Vault
      const claveCron = req.headers.get("x-cron-clave");
      if (claveCron !== null) {
        const { data: valida, error: e2 } = await admin.rpc("clave_cron_valida", { p_clave: claveCron });
        if (e2 || valida !== true) throw new Fallo("permiso", 401);
        return responder({ ok: true, datos: await ACCIONES.automatico({}, SISTEMA) });
      }
      const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
      let b: Datos;
      if (claveSecreta && token === claveSecreta) {
        try { b = await req.json(); } catch { throw new Fallo("datos"); }
        if (b.accion === "consulta") {
          // solo lectura de F_ART con un filtro, para ver qué admite DELSOL
          sinConfig();
          const api = clienteDelsol(cfg, pedir); await api.autenticar();
          try { return responder({ ok: true, datos: await api.leer(T.articulo.tabla, String(b.filtro || "")) }); }
          catch (e) { return responder({ ok: false, codigo: e instanceof Fallo ? e.codigo : "error", detalle: e instanceof Fallo ? e.detalle.slice(0, 120) : String(e) }); }
        }
        if (b.accion !== "probar" && b.accion !== "estado" && b.accion !== "nuevos") throw new Fallo("permiso", 403);
        return responder({ ok: true, datos: await ACCIONES[String(b.accion)](b, SISTEMA) });
      }
      const { data: u, error } = token ? await admin.auth.getUser(token) : { data: null, error: true };
      if (error || !u?.user) throw new Fallo("permiso", 401);
      const { data: ceo } = await admin.from("cuentas").select("*").eq("id", u.user.id).maybeSingle();
      if (!ceo || ceo.rol !== "ceo" || ceo.estado !== "activa") throw new Fallo("permiso", 403);
      try { b = await req.json(); } catch { throw new Fallo("datos"); }
      const accion = b.accion === "automatico" ? null : ACCIONES[String(b.accion)];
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
  Deno.serve(crearManejador(admin, configDesdeEntorno((k) => Deno.env.get(k)), origenes, fetch, Deno.env.get("CLAVE_DIAGNOSTICO") || ""));
}
