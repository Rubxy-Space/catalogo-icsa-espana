/* antes de pintar: sin franja de profesionales en portada y en la entrada, y con cuentas activas
   (en local o con servidor configurado) el catálogo queda oculto hasta saber si hay sesión */
(function (d, h, c) {
  if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) || location.protocol === "file:" || c.modo || (c.url && c.clave)) d.classList.add("cuentas");
  if (!/^#\/(f|p|compatibilidades|pedido|buscar|stock|novedades|cuenta|ceo)(\/|\?|$)/.test(h)) d.classList.add("en-portada");
})(document.documentElement, location.hash, window.ICSA_CUENTAS || {});
