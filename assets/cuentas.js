/* Catálogo General ICSA España · cuentas del equipo comercial y panel CEO (capa de datos)

   Las cuentas son solo para los comerciales de Sebalcab: no hay solicitud de cuenta pública, las crea el CEO.
   Las pantallas solo hablan con window.ICSACuentas, que tiene dos modos con las mismas funciones y respuestas:
   · «supabase»: cuentas de verdad. Se activa al poner la dirección y la clave pública del proyecto en
     assets/config-cuentas.js. Contraseñas y permisos los comprueba Supabase (ver supabase/LEEME-supabase.md).
   · «demo»: guarda las cuentas en este navegador y solo se activa en el ordenador de desarrollo (localhost)
     cuando no hay proyecto configurado. No protege nada: sirve para ver y probar las pantallas.

   Cada comercial entra con un usuario («juanperez»): por dentro es el correo usuario@usuarios.sebalcab.es, que no
   existe ni recibe nada (Supabase pide un correo por cuenta). Quien tenga un correo de verdad, como el CEO, entra
   con él. Las cuentas nuevas o con la contraseña restablecida llevan claveProvisional: hasta que la cambian en
   «Mi cuenta», el catálogo no deja ver nada más.

   También guarda los pedidos que se envían (registro para el CEO y «Mis pedidos») y aplica al catálogo los productos
   que el CEO quita o añade: se guardan en este navegador y se aplican al cargar, antes de que app.js lea el catálogo;
   si en el servidor han cambiado, la página se recarga una vez.

   Todas las funciones devuelven una promesa. Los errores llevan e.codigo:
   credenciales, bloqueada, existe, permiso, no-existe, propia, datos, red, servidor, muchos-intentos,
   misma-clave, clave-debil; y los de DELSOL (delsol, delsol-login, delsol-sin-configurar...), con e.detalle. */
(function () {
  "use strict";

  var LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) || location.protocol === "file:";
  var CONFIG = window.ICSA_CUENTAS || {};
  var MODO = CONFIG.modo || (CONFIG.url && CONFIG.clave ? "supabase" : LOCAL ? "demo" : "");

  var API = { modo: MODO, disponible: !!MODO };
  window.ICSACuentas = API;

  // usuario <-> correo interno de Supabase (mismo dominio en los dos modos)
  var DOMINIO = "usuarios.sebalcab.es";
  var RE_USUARIO = /^[a-z0-9][a-z0-9._-]{1,39}$/;
  function plano(s) { return String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, ""); }
  // lo que se escribe en «Usuario»: «Juan Pérez» -> juanperez@usuarios.sebalcab.es; un correo se deja tal cual
  function aCorreo(txt) {
    var t = String(txt || "").trim().toLowerCase();
    return t.indexOf("@") >= 0 ? t : plano(t) + "@" + DOMINIO;
  }
  API.usuario = function (email) {
    var e = String(email || ""), fin = "@" + DOMINIO;
    return e.slice(-fin.length) === fin ? e.slice(0, -fin.length) : e;
  };
  API.usuarioValido = function (txt) {
    var t = String(txt || "").trim();
    return t.indexOf("@") >= 0 ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t) : RE_USUARIO.test(plano(t));
  };
  API.aCorreo = aCorreo;
  document.documentElement.classList.toggle("cuentas", !!MODO); // con cuentas, el catálogo pide entrar

  // ---- productos quitados y nuevos (los gestiona el CEO): se aplican a window.ICSA antes de que app.js lo lea
  var CLAVE_EXTRA = "icsa-catalogo-extra-" + MODO, extraAplicado = "", extraRevisado = false;
  function aplicarExtra() {
    var D = window.ICSA, x = null;
    if (!D || !MODO) return;
    D.ocultos = [];
    try { extraAplicado = localStorage.getItem(CLAVE_EXTRA) || ""; x = extraAplicado ? JSON.parse(extraAplicado) : null; } catch (e) { x = null; }
    if (!x) return;
    var fams = {}, oc = {};
    D.familias.forEach(function (f) { fams[f.id] = true; });
    (x.ocultos || []).forEach(function (id) { oc[id] = true; });
    D.productos = D.productos.filter(function (p) { if (oc[p.id]) { D.ocultos.push(p); return false; } return true; });
    (x.nuevos || []).forEach(function (n) {
      if (!fams[n.fam] || !n.filas || !n.filas.length) return;
      var p = {
        id: n.id, fam: n.fam, mod: n.mod, art: n.art, nombre: n.nombre, sub: n.sub || "", pag: null, destacado: "", nuevo: true,
        foto: { src: n.foto, mini: n.foto, w: n.foto_w, h: n.foto_h, orig: [n.foto_w, n.foto_h] }, fotos: [], ficha: [],
        variantes: [{ id: "v1", nombre: n.nombre, pag: null, cols: ["Código", "Descripción"], filas: n.filas, art: n.art }]
      };
      if (oc[p.id]) D.ocultos.push(p); else D.productos.push(p);
    });
  }
  aplicarExtra();
  // guarda lo que dice el servidor; true si cambia lo aplicado (entonces hay que recargar para verlo)
  function guardarExtra(x) {
    var txt = JSON.stringify({ ocultos: (x && x.ocultos) || [], nuevos: (x && x.nuevos) || [] });
    if (txt === extraAplicado || (!extraAplicado && txt === '{"ocultos":[],"nuevos":[]}')) return false;
    try { localStorage.setItem(CLAVE_EXTRA, txt); } catch (e) { return false; }
    return true;
  }
  // una vez por visita, con la sesión abierta: si el CEO ha cambiado productos, recarga para aplicarlo
  function revisarExtra() {
    if (extraRevisado || !API.catalogoExtra) return;
    extraRevisado = true;
    API.catalogoExtra().then(function (x) { if (x && guardarExtra(x)) location.reload(); }, function () { extraRevisado = false; });
  }
  API.recargarCatalogo = function () { location.reload(); };
  // foto reducida en el navegador antes de subirla: { blob, w, h }
  API.reducirFoto = function (archivo, max) {
    return new Promise(function (ok, mal) {
      var img = new Image(), url = URL.createObjectURL(archivo);
      img.onload = function () {
        var k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
        var w = Math.round(img.naturalWidth * k), h = Math.round(img.naturalHeight * k);
        var c = document.createElement("canvas"); c.width = w; c.height = h;
        var g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, w, h); g.drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        c.toBlob(function (b) { if (b) ok({ blob: b, w: w, h: h }); else mal(new Error("foto")); }, "image/jpeg", 0.86);
      };
      img.onerror = function () { URL.revokeObjectURL(url); var e = new Error("foto"); e.codigo = "foto"; mal(e); };
      img.src = url;
    });
  };
  if (MODO === "supabase") { modoSupabase(); return; }
  if (MODO !== "demo") return; // sin servidor configurado y fuera de local: las pantallas de cuentas no se muestran

  // v4: con representantes y clientes (las versiones anteriores se descartan)
  var CLAVE_DATOS = "icsa-cuentas-demo-v4", CLAVE_SESION = "icsa-sesion-demo-v4";
  try { ["v1", "v2", "v3"].forEach(function (v) { localStorage.removeItem("icsa-cuentas-demo-" + v); localStorage.removeItem("icsa-sesion-demo-" + v); }); } catch (e) { /* sin almacenamiento */ }
  var EDITABLES = ["nombre", "telefono", "email", "zona", "agente", "clienteDelsol", "notas", "rol", "estado"];
  var ROLES = ["comercial", "representante", "cliente", "ceo"];
  var PROPIOS = ["nombre", "telefono"]; // lo que un comercial puede cambiar de su propia cuenta

  function fallo(codigo, msg, detalle) { var e = new Error(msg || codigo); e.codigo = codigo; e.detalle = detalle || ""; return Promise.reject(e); }
  function espera(v) { return new Promise(function (r) { setTimeout(function () { r(v); }, 220); }); }
  function ahora() { return new Date().toISOString(); }
  function normEmail(s) { return aCorreo(s); }
  function copia(o) { return o ? JSON.parse(JSON.stringify(o)) : o; }
  function azar(n) {
    var a = new Uint8Array(n);
    if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(a);
    else for (var i = 0; i < n; i++) a[i] = Math.random() * 256;
    return a;
  }
  function nuevoId() { return "c" + Array.prototype.map.call(azar(8), function (b) { return ("0" + b.toString(16)).slice(-2); }).join(""); }
  function claveProvisional() {
    var A = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789", a = azar(10), r = "";
    for (var i = 0; i < a.length; i++) r += A[a[i] % A.length];
    return r.slice(0, 5) + "-" + r.slice(5);
  }
  // huella de la contraseña: en el modo real la guarda y la comprueba el servidor, nunca el navegador
  function huella(txt) {
    var t = "icsa-demo|" + txt;
    if (window.crypto && crypto.subtle && window.isSecureContext) {
      return crypto.subtle.digest("SHA-256", new TextEncoder().encode(t)).then(function (b) {
        return Array.prototype.map.call(new Uint8Array(b), function (x) { return ("0" + x.toString(16)).slice(-2); }).join("");
      });
    }
    var h = 2166136261;
    for (var i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    return Promise.resolve("f" + h.toString(16));
  }

  // ---- almacén del modo demo
  var datos = null;
  function leer() {
    if (datos) return Promise.resolve(datos);
    try { datos = JSON.parse(localStorage.getItem(CLAVE_DATOS)); } catch (e) { datos = null; }
    if (datos && datos.cuentas) return Promise.resolve(datos);
    return sembrar();
  }
  function guardar() { try { localStorage.setItem(CLAVE_DATOS, JSON.stringify(datos)); } catch (e) { /* almacenamiento no disponible */ } }
  // cuentas inventadas para probar; las claves de prueba están en LEEME.md (apartado «Modo de prueba»)
  var SEMILLA = [
    { email: "ceo@demo.local", clave: "ceo-demo-2026", rol: "ceo", estado: "activa", nombre: "Dirección (cuenta de prueba)", telefono: "985 016 946", zona: "Toda España", dias: 200 },
    { email: "comercial1@" + DOMINIO, clave: "comercial-demo-2026", rol: "comercial", estado: "activa", nombre: "Comercial de prueba 1", telefono: "600 000 001", zona: "Asturias", agente: "1", dias: 180, acceso: 0 },
    { email: "comercial2@" + DOMINIO, clave: "comercial-demo-2026", rol: "representante", estado: "activa", nombre: "Representante de prueba 2", telefono: "600 000 002", zona: "León y Zamora", agente: "2", dias: 150, acceso: 3 },
    { email: "comercial3@" + DOMINIO, clave: "comercial-demo-2026", rol: "comercial", estado: "activa", nombre: "Comercial de prueba 3", telefono: "600 000 003", zona: "Cantabria y País Vasco", agente: "3", dias: 90, acceso: 12 },
    { email: "comercial4@" + DOMINIO, clave: "comercial-demo-2026", rol: "cliente", estado: "activa", nombre: "Ferretería de prueba 4", telefono: "600 000 004", zona: "Galicia", clienteDelsol: "4321", dias: 2 },
    { email: "comercial5@" + DOMINIO, clave: "comercial-demo-2026", rol: "comercial", estado: "bloqueada", nombre: "Comercial de prueba 5", telefono: "600 000 005", zona: "Madrid", agente: "5", dias: 300, acceso: 60, notas: "Bloqueada de prueba: ya no trabaja con Sebalcab." }
  ];
  function haceDias(n) { return new Date(Date.now() - n * 864e5).toISOString(); }
  function sembrar() {
    datos = { cuentas: [], claves: {} };
    return Promise.all(SEMILLA.map(function (s) {
      var f = haceDias(s.dias);
      var c = {
        id: nuevoId(), email: s.email, rol: s.rol, estado: s.estado, nombre: s.nombre, telefono: s.telefono, zona: s.zona || "",
        agente: s.agente || "", clienteDelsol: s.clienteDelsol || "", notas: s.notas || "", creada: f, creadaPor: s.rol === "ceo" ? "" : "ceo@demo.local",
        revisada: s.estado === "bloqueada" ? haceDias(30) : "", revisadaPor: s.estado === "bloqueada" ? "ceo@demo.local" : "",
        ultimoAcceso: s.acceso != null ? haceDias(s.acceso) : ""
      };
      datos.cuentas.push(c);
      return huella(s.clave).then(function (h) { datos.claves[c.id] = h; });
    })).then(function () { guardar(); return datos; });
  }
  function porId(id) { return datos.cuentas.find(function (c) { return c.id === id; }); }
  function porEmail(e) { e = normEmail(e); return datos.cuentas.find(function (c) { return c.email === e; }); }

  // ---- sesión
  var oyentes = [];
  function idSesion() { try { return (JSON.parse(localStorage.getItem(CLAVE_SESION)) || {}).id || null; } catch (e) { return null; } }
  function avisarCambio() { API.sesion().then(function (c) { oyentes.forEach(function (f) { f(c); }); }); }
  function yo() {
    var id = idSesion(), c = id && porId(id);
    return c && c.estado === "activa" ? c : null;
  }
  function abrirSesion(c) {
    c.ultimoAcceso = ahora(); guardar(); revisarExtra();
    try { localStorage.setItem(CLAVE_SESION, JSON.stringify({ id: c.id })); } catch (e) { /* sin almacenamiento */ }
    avisarCambio();
    return espera(copia(c));
  }
  function soloCeo() {
    return leer().then(function () {
      var c = yo();
      return c && c.rol === "ceo" ? c : fallo("permiso", "Solo el CEO puede hacer esto.");
    });
  }
  window.addEventListener("storage", function (ev) {
    if (ev.key === CLAVE_SESION || ev.key === CLAVE_DATOS) { datos = null; avisarCambio(); }
  });

  API.alCambiar = function (f) { oyentes.push(f); };
  API.sesion = function () { return leer().then(function () { var c = yo(); if (c) revisarExtra(); return copia(c); }); };
  API.entrar = function (email, clave) {
    return leer().then(function () {
      var c = porEmail(email);
      return huella(clave).then(function (h) {
        if (!c || datos.claves[c.id] !== h) return espera().then(function () { return fallo("credenciales"); });
        if (c.estado !== "activa") return espera().then(function () { return fallo("bloqueada"); });
        return abrirSesion(c);
      });
    });
  };
  API.salir = function () {
    try { localStorage.removeItem(CLAVE_SESION); } catch (e) { /* sin almacenamiento */ }
    avisarCambio();
    return Promise.resolve();
  };
  API.actualizarPropia = function (cambios) {
    return leer().then(function () {
      var c = yo();
      if (!c) return fallo("permiso");
      PROPIOS.forEach(function (k) { if (k in cambios) c[k] = String(cambios[k]).trim(); });
      guardar(); avisarCambio();
      return espera(copia(c));
    });
  };
  API.cambiarClave = function (actual, nueva) {
    return leer().then(function () {
      var c = yo();
      if (!c) return fallo("permiso");
      return huella(actual).then(function (h) {
        if (datos.claves[c.id] !== h) return espera().then(function () { return fallo("credenciales"); });
        if (actual === nueva) return espera().then(function () { return fallo("misma-clave"); });
        return huella(nueva).then(function (h2) {
          datos.claves[c.id] = h2; c.claveProvisional = false; guardar(); avisarCambio();
          return espera(copia(c));
        });
      });
    });
  };

  // ---- panel CEO
  API.listar = function () { return soloCeo().then(function () { return espera(copia(datos.cuentas)); }); };
  API.obtener = function (id) {
    return soloCeo().then(function () { var c = porId(id); return c ? copia(c) : fallo("no-existe"); });
  };
  API.actualizar = function (id, cambios) {
    return soloCeo().then(function (ceo) {
      var c = porId(id);
      if (!c) return fallo("no-existe");
      if (c.id === ceo.id && (("estado" in cambios && cambios.estado !== "activa") || ("rol" in cambios && cambios.rol !== "ceo")))
        return fallo("propia", "No puedes bloquear ni quitar el rol de CEO a tu propia cuenta.");
      if ("email" in cambios) {
        var otro = porEmail(cambios.email);
        if (otro && otro.id !== c.id) return fallo("existe", "Ya hay una cuenta con ese usuario.");
        cambios.email = normEmail(cambios.email);
      }
      var antes = c.estado;
      EDITABLES.forEach(function (k) { if (k in cambios) c[k] = String(cambios[k] == null ? "" : cambios[k]).trim(); });
      if (ROLES.indexOf(c.rol) < 0) c.rol = "comercial";
      if (!/^\d{0,10}$/.test(c.clienteDelsol || "")) c.clienteDelsol = "";
      if (c.estado !== "bloqueada") c.estado = "activa";
      if (c.estado !== antes) { c.revisada = ahora(); c.revisadaPor = ceo.email; }
      guardar(); avisarCambio();
      return espera(copia(c));
    });
  };
  API.crear = function (d) {
    return soloCeo().then(function (ceo) {
      if (porEmail(d.email)) return fallo("existe", "Ya hay una cuenta con ese usuario.");
      var c = {
        id: nuevoId(), email: normEmail(d.email), rol: ROLES.indexOf(d.rol) >= 0 ? d.rol : "comercial", estado: "activa",
        clienteDelsol: /^\d{0,10}$/.test(d.clienteDelsol || "") ? String(d.clienteDelsol || "") : "",
        nombre: String(d.nombre || "").trim(), telefono: String(d.telefono || "").trim(), zona: String(d.zona || "").trim(),
        agente: String(d.agente || "").trim(), notas: String(d.notas || "").trim(),
        creada: ahora(), creadaPor: ceo.email, revisada: "", revisadaPor: "", ultimoAcceso: "", claveProvisional: true
      };
      var prov = claveProvisional();
      return huella(prov).then(function (h) {
        datos.cuentas.push(c); datos.claves[c.id] = h; guardar();
        return espera({ cuenta: copia(c), clave: prov });
      });
    });
  };
  API.restablecerClave = function (id) {
    return soloCeo().then(function () {
      var c = porId(id);
      if (!c) return fallo("no-existe");
      var prov = claveProvisional();
      return huella(prov).then(function (h) { datos.claves[c.id] = h; c.claveProvisional = true; guardar(); return espera(prov); });
    });
  };
  API.eliminar = function (id) {
    return soloCeo().then(function (ceo) {
      if (id === ceo.id) return fallo("propia", "No puedes eliminar tu propia cuenta.");
      var i = datos.cuentas.findIndex(function (c) { return c.id === id; });
      if (i < 0) return fallo("no-existe");
      datos.cuentas.splice(i, 1); delete datos.claves[id]; guardar();
      return espera(true);
    });
  };
  // ---- pedidos (modo demo: en este navegador)
  function lista() { return leer().then(function () { var c = yo(); return c && !c.claveProvisional ? c : fallo("permiso"); }); }
  API.registrarPedido = function (txt, control) {
    return lista().then(function (c) {
      var o;
      try { o = JSON.parse(txt); } catch (e) { return fallo("datos"); }
      if (!o || !/^P\d{6}-[A-Z0-9]{4}$/.test(o.n) || !Array.isArray(o.i) || !o.i.length) return fallo("datos");
      datos.pedidos = datos.pedidos || [];
      var ya = datos.pedidos.find(function (x) { return x.numero === o.n; });
      if (ya) return ya.cuenta === c.id && ya.datos === txt ? espera({ numero: ya.numero, creado: ya.creado, estado: ya.estado }) : fallo("existe");
      var r = {
        numero: o.n, creado: ahora(), cuenta: c.id, comercial: c.nombre, usuario: c.email, agente: c.agente, rol: c.rol,
        cliente: c.rol === "cliente" ? Object.assign({}, o.c, { e: c.nombre }) : o.c || {},
        cliente_delsol: c.rol === "cliente" ? c.clienteDelsol || "" : /^\d{1,10}$/.test((o.c || {}).k || "") ? o.c.k : "", lineas: o.i,
        referencias: o.i.length, unidades: o.i.reduce(function (s, x) { return s + (+x[1] || 0); }, 0), estado: "recibido",
        delsol_numero: "", delsol_error: "", datos: txt, control: control
      };
      datos.pedidos.unshift(r); guardar();
      return espera({ numero: r.numero, creado: r.creado, estado: r.estado });
    });
  };
  API.misPedidos = function () {
    return lista().then(function (c) { return copia((datos.pedidos || []).filter(function (x) { return x.cuenta === c.id; })); });
  };
  API.pedidosCeo = function () { return soloCeo().then(function () { return espera(copia(datos.pedidos || [])); }); };
  API.revisarPedido = function (numero, estado, motivo) {
    var vale = { recibido: 1, aprobado: 1, rechazado: 1 };
    return soloCeo().then(function (ceo) {
      motivo = String(motivo || "").trim();
      if (!vale[estado] || motivo.length > 300) return fallo("datos");
      var p = (datos.pedidos || []).find(function (x) { return x.numero === numero; });
      if (!p) return fallo("no-existe");
      if (!vale[p.estado]) return fallo("cerrado");
      p.estado = estado; p.motivo = estado === "rechazado" ? motivo : "";
      p.revisado = estado === "recibido" ? null : ahora(); p.revisado_por = estado === "recibido" ? "" : ceo.nombre || ceo.email;
      guardar();
      return espera({ numero: p.numero, estado: p.estado, revisado: p.revisado, revisado_por: p.revisado_por, motivo: p.motivo });
    });
  };
  // ---- productos quitados y nuevos (modo demo: en este navegador; las fotos van dentro, reducidas)
  function extraDemo() { datos.extra = datos.extra || { ocultos: [], nuevos: [] }; return datos.extra; }
  API.catalogoExtra = function () { return leer().then(function () { return yo() ? copia(extraDemo()) : null; }); };
  API.ocultarProducto = function (id, ocultar) {
    return soloCeo().then(function () {
      var x = extraDemo(), i = x.ocultos.indexOf(id);
      if (ocultar && i < 0) x.ocultos.push(id);
      if (!ocultar && i >= 0) x.ocultos.splice(i, 1);
      x.ocultos.sort(); guardar(); guardarExtra(x);
      return espera(copia(x));
    });
  };
  API.guardarProducto = function (p) {
    return soloCeo().then(function () {
      var x = extraDemo();
      if (!p.fam || !p.mod || !p.art || !p.nombre || !p.foto || !p.filas || !p.filas.length) return fallo("datos");
      var n = { id: p.id || "n-" + String(p.mod + "-" + p.art).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) + "-" + nuevoId().slice(1, 6),
        fam: p.fam, mod: p.mod, art: p.art, nombre: p.nombre, sub: p.sub || "", foto: p.foto, foto_w: p.foto_w, foto_h: p.foto_h, filas: p.filas };
      var i = x.nuevos.findIndex(function (y) { return y.id === n.id; });
      if (p.id && i < 0) return fallo("no-existe");
      if (i >= 0) x.nuevos[i] = n; else x.nuevos.push(n);
      guardar(); guardarExtra(x);
      return espera(n.id);
    });
  };
  API.eliminarProducto = function (id) {
    return soloCeo().then(function () {
      var x = extraDemo(), i = x.nuevos.findIndex(function (y) { return y.id === id; });
      if (i < 0) return fallo("no-existe");
      x.nuevos.splice(i, 1);
      x.ocultos = x.ocultos.filter(function (o) { return o !== id; });
      guardar(); guardarExtra(x);
      return espera(true);
    });
  };
  API.subirFoto = function (blob) {
    return new Promise(function (ok, mal) { var r = new FileReader(); r.onload = function () { ok(r.result); }; r.onerror = mal; r.readAsDataURL(blob); });
  };
  API.tamFoto = 800; // en el modo demo la foto va dentro del navegador: más pequeña
  // clientes de DELSOL inventados para probar el buscador del pedido (cada rol ve los suyos, como en el servidor)
  var CLIENTES_DEMO = [
    { codigo: "101", nombre: "CERRAJERÍA DEMO NORTE", comercial: "", contacto: "Luis", telefono: "985 000 101", email: "", poblacion: "Gijón", provincia: "Asturias", agente: "1" },
    { codigo: "102", nombre: "SUMINISTROS DEMO SUR", comercial: "", contacto: "Rosa", telefono: "952 000 102", email: "", poblacion: "Málaga", provincia: "Málaga", agente: "2" },
    { codigo: "103", nombre: "FERRETERÍA DEMO CENTRO", comercial: "Ferretería Centro", contacto: "", telefono: "910 000 103", email: "", poblacion: "Madrid", provincia: "Madrid", agente: "2" },
    { codigo: "4321", nombre: "FERRETERÍA DE PRUEBA 4", comercial: "", contacto: "", telefono: "600 000 004", email: "", poblacion: "Lugo", provincia: "Lugo", agente: "" }
  ];
  API.buscarClientes = function (q) {
    return lista().then(function (c) {
      var t = String(q || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
      return espera(copia(CLIENTES_DEMO.filter(function (x) {
        var ve = c.rol === "ceo" || c.rol === "comercial" || (c.rol === "representante" && c.agente && x.agente === c.agente) || (c.rol === "cliente" && x.codigo === c.clienteDelsol);
        return ve && (!t || [x.nombre, x.comercial, x.codigo, x.poblacion].join(" ").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().indexOf(t) >= 0);
      })));
    });
  };

  // precios y stock de DELSOL: solo con el servidor de cuentas
  API.delsol = function () { return fallo("no-disponible"); };
  // en el modo de prueba, unos artículos inventados enlazados con códigos reales del catálogo, para ver cómo queda
  API.precios = function () {
    var hoy = new Date().toISOString();
    return Promise.resolve([
      { ref: "0101Z25-", codigo: "55/101E25", descripcion: "CERRADURA 101 D85 ENTRADA 25 (PRUEBA)", precio: 10.37, stock: 55, leido: hoy },
      { ref: "1150307043-", codigo: "55/H103070N", descripcion: "CILINDRO ICSA HS10 3070 NIQUEL (PRUEBA)", precio: 33.01, stock: 0, leido: hoy },
      { ref: "0149303013-", codigo: "55/14930L", descripcion: "CILINDRO 149 30-30 LATON (PRUEBA)", precio: 12.5, stock: 8, leido: hoy },
      { ref: "0149303013-", codigo: "55/14930LB", descripcion: "CILINDRO 149 30-30 LATON BLISTER (PRUEBA)", precio: 13.9, stock: -2, leido: hoy },
      { ref: "", codigo: "55/GMKHS6", descripcion: "RECARGO POR SISTEMA GRAN MASTER (PRUEBA)", precio: 7.81, stock: -308, leido: hoy },
      { ref: "", codigo: "55/HS6P9030N", descripcion: "CILINDRO ICSA HS6PRO 9030 NIQUEL (NOVEDAD DE PRUEBA)", precio: 41.2, stock: 12, leido: hoy, detectado: hoy, novedad: demoDescartadas["55/HS6P9030N"] ? "descartada" : "" },
      { ref: "", codigo: "55/C59090L", descripcion: "CILINDRO ICSA C5 9090 LATON (NOVEDAD DE PRUEBA)", precio: null, stock: null, leido: null, detectado: hoy, novedad: demoDescartadas["55/C59090L"] ? "descartada" : "" }
    ]);
  };
  var demoDescartadas = {};
  API.descartarNovedad = function (codigo, descartar) { demoDescartadas[codigo] = !!descartar; return Promise.resolve({ codigo: codigo, novedad: descartar ? "descartada" : "" }); };
  // atajo del modo de prueba: abre la sesión de la cuenta inventada de ese rol sin escribir la contraseña
  API.entrarDemo = function (rol) {
    return leer().then(function () {
      var s = SEMILLA.find(function (x) { return rol === "ceo" ? x.rol === "ceo" : x.rol === "comercial" && x.estado === "activa"; });
      var c = s && porEmail(s.email);
      if (!c || c.estado !== "activa") return fallo("no-existe", "Esa cuenta de prueba ya no está activa.");
      return abrirSesion(c);
    });
  };
  // vuelve a las cuentas de prueba iniciales (solo modo demo)
  API.reiniciarDemo = function () {
    try { localStorage.removeItem(CLAVE_DATOS); localStorage.removeItem(CLAVE_SESION); } catch (e) { /* sin almacenamiento */ }
    datos = null;
    return leer().then(function () { avisarCambio(); return true; });
  };

  // ---------------------------------------------------------------------------- modo Supabase (cuentas de verdad)
  // Habla con Supabase por HTTP, sin librerías: Auth para entrar, salir y cambiar la contraseña; las funciones SQL
  // mi_cuenta, registrar_acceso, actualizar_mi_cuenta y clave_cambiada para la cuenta propia; y la función del servidor «panel-ceo»
  // para todo lo del CEO (código en supabase/). Usa las funciones de ayuda de arriba (fallo, copia, normEmail).
  function modoSupabase() {
    var BASE = String(CONFIG.url).replace(/\/+$/, ""), CLAVE_PUB = String(CONFIG.clave);
    var CLAVE_SESION = "icsa-sesion-supabase-v1";
    var VIGENCIA = 5 * 60 * 1000; // cada 5 minutos se vuelve a comprobar que la cuenta sigue activa
    var auth = leerAuth(), cuenta = null, comprobada = 0, oyentes = [], refresco = null;

    function leerAuth() { try { return JSON.parse(localStorage.getItem(CLAVE_SESION)); } catch (e) { return null; } }
    function guardarAuth(a) {
      auth = a;
      try { if (a) localStorage.setItem(CLAVE_SESION, JSON.stringify(a)); else localStorage.removeItem(CLAVE_SESION); } catch (e) { /* sin almacenamiento */ }
    }
    function deToken(d, email) {
      guardarAuth({
        a: d.access_token, r: d.refresh_token, x: d.expires_at || Math.floor(Date.now() / 1000) + (d.expires_in || 3600),
        email: normEmail((d.user && d.user.email) || email)
      });
    }
    // petición a Supabase: da { ok, estado, datos } o falla con «red» si no hay conexión
    function pedir(ruta, metodo, cuerpo, tk) {
      var h = { apikey: CLAVE_PUB, "Content-Type": "application/json" };
      if (tk) h.Authorization = "Bearer " + tk;
      return fetch(BASE + ruta, { method: metodo, headers: h, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) }).then(function (r) {
        return r.text().then(function (t) {
          var d = null;
          try { d = t ? JSON.parse(t) : null; } catch (e) { d = t; }
          return { ok: r.ok, estado: r.status, datos: d };
        });
      }, function () { return fallo("red", "Sin conexión con el servidor de cuentas."); });
    }
    function textoError(r) { return JSON.stringify(r.datos || "").toLowerCase(); }
    // token de la sesión, renovado si caduca en menos de un minuto
    function token() {
      if (!auth) return Promise.resolve(null);
      if (auth.x - 60 > Date.now() / 1000) return Promise.resolve(auth.a);
      if (!refresco) {
        refresco = pedir("/auth/v1/token?grant_type=refresh_token", "POST", { refresh_token: auth.r }).then(function (r) {
          refresco = null;
          if (r.ok) { deToken(r.datos, auth && auth.email); return auth.a; }
          if (r.estado >= 400 && r.estado < 500) guardarAuth(null); // sesión caducada o acceso bloqueado
          return null;
        }, function (e) { refresco = null; throw e; });
      }
      return refresco;
    }
    function conSesion(ruta, cuerpo) {
      return token().then(function (tk) { return tk ? pedir(ruta, "POST", cuerpo || {}, tk) : fallo("permiso"); });
    }
    function rpc(nombre, args) {
      return conSesion("/rest/v1/rpc/" + nombre, args).then(function (r) {
        if (r.ok) return r.datos;
        var t = textoError(r);
        return fallo(/cliente-ajeno/.test(t) ? "cliente-ajeno" : /muchos-pedidos/.test(t) ? "muchos-pedidos" : r.estado === 401 || /permiso/.test(t) ? "permiso" : /datos/.test(t) ? "datos" : /no-existe/.test(t) ? "no-existe" : /cerrado/.test(t) ? "cerrado" : /existe/.test(t) ? "existe" : "servidor");
      });
    }
    // funciones del servidor del CEO: «panel-ceo» (cuentas) y «sincronizar-delsol» (precios y stock)
    function funcion(nombre, accion, extra) {
      var cuerpo = { accion: accion };
      for (var k in extra || {}) cuerpo[k] = extra[k];
      return conSesion("/functions/v1/" + nombre, cuerpo).then(function (r) {
        if (r.datos && r.datos.ok) return r.datos.datos;
        return fallo((r.datos && r.datos.codigo) || (r.estado === 401 ? "permiso" : "servidor"), null, r.datos && r.datos.detalle);
      });
    }
    function panel(accion, extra) { return funcion("panel-ceo", accion, extra); }
    function ponerCuenta(c) { cuenta = c || null; comprobada = Date.now(); return copia(cuenta); }
    function avisarCambio() { var c = copia(cuenta); oyentes.forEach(function (f) { f(c); }); }
    function cerrar() {
      var a = auth;
      guardarAuth(null); ponerCuenta(null);
      if (a) pedir("/auth/v1/logout", "POST", {}, a.a).catch(function () { /* aquí ya está cerrada */ });
    }
    // sesión abierta, renovada o cerrada en otra pestaña
    window.addEventListener("storage", function (ev) {
      if (ev.key !== CLAVE_SESION) return;
      auth = leerAuth(); comprobada = 0;
      API.sesion().then(avisarCambio);
    });

    API.alCambiar = function (f) { oyentes.push(f); };
    API.sesion = function () {
      if (!auth) return Promise.resolve(ponerCuenta(null));
      if (comprobada && Date.now() - comprobada < VIGENCIA) return Promise.resolve(copia(cuenta));
      return rpc("mi_cuenta").then(function (c) {
        if (!c) cerrar(); // bloqueada, eliminada o sin ficha
        else revisarExtra();
        return ponerCuenta(c);
      }, function (e) {
        if (e.codigo === "permiso") { cerrar(); return null; }
        cuenta = null; comprobada = 0; // sin conexión: se vuelve a intentar en la siguiente pantalla
        return null;
      });
    };
    API.entrar = function (email, clave) {
      return pedir("/auth/v1/token?grant_type=password", "POST", { email: normEmail(email), password: clave }).then(function (r) {
        if (!r.ok) {
          return fallo(/banned/.test(textoError(r)) ? "bloqueada" : r.estado === 429 ? "muchos-intentos" : r.estado >= 500 ? "servidor" : "credenciales");
        }
        deToken(r.datos, email);
        return rpc("registrar_acceso").then(function (c) {
          if (!c) { cerrar(); return fallo("bloqueada"); }
          ponerCuenta(c); avisarCambio(); revisarExtra();
          return copia(c);
        });
      });
    };
    API.salir = function () { cerrar(); avisarCambio(); return Promise.resolve(); };
    API.actualizarPropia = function (d) {
      return rpc("actualizar_mi_cuenta", { p_nombre: d.nombre, p_telefono: d.telefono }).then(function (c) {
        if (!c) return fallo("permiso");
        ponerCuenta(c); avisarCambio();
        return copia(c);
      });
    };
    API.cambiarClave = function (actual, nueva) {
      var email = (cuenta && cuenta.email) || (auth && auth.email);
      if (!email) return fallo("permiso");
      // la contraseña actual se comprueba entrando otra vez con ella
      return pedir("/auth/v1/token?grant_type=password", "POST", { email: email, password: actual }).then(function (r) {
        if (!r.ok) return fallo(r.estado === 429 ? "muchos-intentos" : "credenciales");
        deToken(r.datos, email);
        return pedir("/auth/v1/user", "PUT", { password: nueva }, auth.a).then(function (r2) {
          if (r2.ok) {
            // ya no es provisional: el catálogo deja de pedir el cambio
            return rpc("clave_cambiada").then(function (c) { ponerCuenta(c); avisarCambio(); return copia(c); });
          }
          var t = textoError(r2);
          return fallo(/same_password|different from the old/.test(t) ? "misma-clave" : /weak|password/.test(t) ? "clave-debil" : "servidor");
        });
      });
    };
    API.listar = function () { return panel("listar"); };
    API.obtener = function (id) { return panel("obtener", { id: id }); };
    API.actualizar = function (id, cambios) {
      var x = copia(cambios); if ("email" in x) x.email = aCorreo(x.email);
      return panel("actualizar", { id: id, cambios: x }).then(function (c) {
        if (cuenta && c.id === cuenta.id) { comprobada = 0; API.sesion().then(avisarCambio); } // el CEO cambió su propia ficha
        return c;
      });
    };
    API.crear = function (d) {
      var x = copia(d); x.email = aCorreo(x.email);
      return panel("crear", { datos: x });
    };
    API.restablecerClave = function (id) { return panel("restablecer", { id: id }); };
    API.eliminar = function (id) { return panel("eliminar", { id: id }); };
    API.delsol = function (accion, extra) { return funcion("sincronizar-delsol", accion, extra); };
    // pedidos
    API.registrarPedido = function (txt, control) { return rpc("registrar_pedido", { p_datos: txt, p_control: control }); };
    API.misPedidos = function () { return rpc("mis_pedidos").then(function (l) { return l || []; }); };
    API.pedidosCeo = function () { return rpc("pedidos_ceo").then(function (l) { return l == null ? fallo("permiso") : l; }); };
    API.revisarPedido = function (numero, estado, motivo) { return rpc("revisar_pedido", { p_numero: numero, p_estado: estado, p_motivo: motivo || "" }); };
    // productos quitados y nuevos
    API.catalogoExtra = function () { return rpc("catalogo_extra"); };
    API.ocultarProducto = function (id, ocultar) { return rpc("ocultar_producto", { p_id: id, p_ocultar: !!ocultar }).then(function (x) { guardarExtra(x); return x; }); };
    API.guardarProducto = function (p) { return rpc("guardar_producto", { p: p }).then(function (r) { guardarExtra(r.extra); return r.id; }); };
    API.eliminarProducto = function (id) { return rpc("eliminar_producto", { p_id: id }).then(function (x) { guardarExtra(x); return true; }); };
    // sube la foto al almacén público «productos» (solo el CEO puede) y devuelve su dirección
    API.subirFoto = function (blob) {
      var nombre = "n/" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8) + ".jpg";
      return token().then(function (tk) {
        if (!tk) return fallo("permiso");
        return fetch(BASE + "/storage/v1/object/productos/" + nombre, {
          method: "POST", headers: { apikey: CLAVE_PUB, Authorization: "Bearer " + tk, "Content-Type": "image/jpeg", "x-upsert": "false" }, body: blob
        }).then(function (r) {
          if (r.ok) return BASE + "/storage/v1/object/public/productos/" + nombre;
          return fallo(r.status === 401 || r.status === 403 ? "permiso" : r.status === 413 ? "foto-grande" : "servidor");
        }, function () { return fallo("red"); });
      });
    };
    API.tamFoto = 1600;
    // clientes de DELSOL que puede ver la cuenta (máximo 20)
    API.buscarClientes = function (q) { return rpc("buscar_clientes", { p_q: q || "" }).then(function (l) { return l || []; }); };
    // precio y stock de los artículos enlazados con el catálogo: [{ ref, codigo, precio, stock, leido }]
    API.precios = function () { return rpc("precios_catalogo").then(function (l) { return l || []; }); };
    API.descartarNovedad = function (codigo, descartar) { return rpc("descartar_novedad", { p_codigo: codigo, p_descartar: !!descartar }); };
  }
})();
