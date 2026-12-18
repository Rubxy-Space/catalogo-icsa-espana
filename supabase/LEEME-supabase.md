# Cuentas del equipo comercial en Supabase

Todo lo que necesita el catálogo para que las cuentas sean de verdad:

| Archivo | Qué es |
|---|---|
| `migrations/20261125180000_cuentas_comerciales.sql` | Tabla de cuentas, permisos y las funciones que usa cada comercial para leer y cambiar lo suyo |
| `functions/panel-ceo/index.ts` | Función del servidor para todo lo del panel CEO: crear comerciales, contraseñas provisionales, bloquear, eliminar |
| `primer-ceo.sql` | Convierte en CEO el primer usuario. Lleva el correo del CEO, así que solo está en este Mac (no se sube a GitHub) |
| `migrations/20261127120000_pedidos_y_productos.sql` | Registro de pedidos (`registrar_pedido`, `mis_pedidos`, `pedidos_ceo`), productos quitados y nuevos (`catalogo_extra`, `ocultar_producto`, `guardar_producto`, `eliminar_producto`) y el almacén público `productos` para sus fotos (solo el CEO sube) |
| `migrations/20261127150000_roles.sql` | Roles comercial, representante, cliente y CEO; código de cliente en DELSOL de las cuentas de cliente y de cada pedido |
| `migrations/20261127170000_clientes_delsol.sql` | Clientes de DELSOL (solo lo necesario para el pedido) y `buscar_clientes`, que da a cada cuenta solo los suyos |
| `accesos-equipo.md` | Usuarios y contraseñas iniciales del equipo, para repartirlos. Solo en este Mac |
| `alta-equipo.sql` | Alta inicial del CEO y de los 11 agentes de FactuSOL (usuario en Auth y ficha). Lleva datos y contraseñas: solo en este Mac |
| `config.toml` | Configuración mínima para la herramienta `supabase` |
| `../assets/config-cuentas.js` | Dirección del proyecto y clave pública. Vacío = modo de prueba en local |

Cómo funciona:
- Los comerciales entran con un usuario («juanperez»). Supabase pide un correo por cuenta, así que por dentro es
  `usuario@usuarios.sebalcab.es`: no existe ni recibe nada, y el catálogo solo enseña el usuario. Quien tenga un
  correo de verdad, como el CEO, entra con él.
- Las cuentas nuevas o con la contraseña restablecida llevan `clave_provisional`: hasta que su dueño pone una
  contraseña suya, el catálogo solo le deja ver «Mi cuenta».
- Las contraseñas las guarda y comprueba Supabase. El catálogo nunca las ve guardadas.
- Con la clave pública nadie puede leer la tabla de cuentas. Cada comercial solo ve su propia cuenta y no ve las notas internas.
- Todo lo del CEO pasa por la función `panel-ceo`, que comprueba antes que quien llama es CEO y tiene la cuenta activa.
- Bloquear una cuenta también bloquea el usuario en Supabase. Esa persona ya no puede entrar ni renovar la sesión, y pierde el acceso al recargar la web.

Probado el 25/11/2026 sin proyecto real:
- El SQL, en un Postgres de prueba (PGlite) con un esquema `auth` de imitación.
- La función del panel y `assets/cuentas.js`, contra una imitación de Supabase: entrar, cuenta bloqueada, panel, alta, bloqueo, contraseñas, renovación de la sesión y eliminación.

Conectado el 26/11/2026 al proyecto `ketaoqjxsqeczsefqzhf` (región eu-west-1, Irlanda), con la migración aplicada,
la función `panel-ceo` desplegada y el alta del CEO y de los 11 agentes hecha con `alta-equipo.sql`. Comprobado sin
entrar: la tabla y las funciones están cerradas para la clave pública y la función responde «permiso» sin sesión.
El mismo día hubo que añadir `migrations/20261126100000_permisos_panel_ceo.sql`: los proyectos nuevos de Supabase no dan
permisos por defecto en las tablas nuevas, y la función del panel (rol `service_role`) no podía leer las cuentas.

## Montarlo (una vez)

1. **Cuenta.** En https://supabase.com, «Start your project». Te registras con el correo de Sebalcab y una
   contraseña tuya, y confirmas el correo.
2. **Proyecto.** «New project»:
   - Organización: SBC Grupo Sebalcab, plan Free.
   - Nombre: `catalogo-icsa`.
   - Contraseña de la base de datos: guárdala en tu gestor de contraseñas. No hace falta pasársela a nadie.
   - Región: **Central EU (Frankfurt)**.
   - Deja activada la «Data API».
3. **Cerrar el registro público.** En Authentication › Sign In / Providers, desactiva «Allow new users to sign up».
   Las cuentas solo las crea el CEO. En el proyecto real se cerró con `supabase config push` (`enable_signup = false`
   en `config.toml`). Ojo: ese comando sube todo `config.toml` y pone los valores por defecto de la herramienta en lo
   que no esté escrito, por eso `config.toml` lleva copiados los ajustes de Auth del proyecto. Antes de usarlo, mira
   la diferencia que enseña con `--agent no` y contesta «n».
4. **Base de datos.** En SQL Editor › New query, pega entero `migrations/20261125180000_cuentas_comerciales.sql`
   y pulsa Run.
5. **Primer CEO.**
   1. En Authentication › Users › Add user › Create new user, pon el correo de `primer-ceo.sql` y tu contraseña, y
      marca «Auto Confirm User».
   2. En SQL Editor, pega `primer-ceo.sql` y pulsa Run.
6. **Función del panel CEO.** En Terminal, desde la carpeta del catálogo. `<ref>` es el código del proyecto, el que va
   en su dirección: `https://<ref>.supabase.co`.

   ```bash
   supabase login
   ```

   ```bash
   supabase functions deploy panel-ceo --project-ref <ref> --no-verify-jwt --use-api
   ```

   Si la web se publica en otra dirección distinta de `rubxy-space.github.io`, avisa a la función de las direcciones
   que pueden llamarla:

   ```bash
   supabase secrets set ORIGENES=https://rubxy-space.github.io,http://localhost:8125 --project-ref <ref>
   ```

7. **Conectar la web.** En Project Settings › API Keys, copia la «Project URL» y la «Publishable key» (o la «anon
   public» de las claves antiguas) en `assets/config-cuentas.js`. **Nunca** la «secret key» ni la «service_role».
8. **Probar.** Abre http://localhost:8125, entra con tu usuario de CEO, ve a «Panel CEO» › «Nueva cuenta» y prueba
   a entrar con esa cuenta en otra ventana privada.

## Cosas que saber del plan gratuito

- Si pasa una semana sin que nadie entre, Supabase pausa el proyecto. Nadie puede entrar hasta que se reactiva con
  un botón desde su panel. No se pierde nada.
- No hace copias de seguridad automáticas. Con pocas cuentas basta con «Exportar CSV» de vez en cuando.
- El plan Pro (25 $ al mes) no se pausa y guarda copias diarias de 7 días.

## Lo siguiente

Hoy las cuentas solo ocultan el catálogo en la pantalla: `data/catalogo.js` y las fotos siguen siendo públicos en
GitHub Pages. Para cerrarlos del todo, hay que subirlos a un almacén privado de Supabase (Storage) y que la web
los pida con la sesión abierta. El catálogo con fotos pesa unos 4,4 MB y el plan gratuito da 1 GB.

## Precios y stock de DELSOL (preparado el 27/11/2026)

Sebalcab usa TeamSystem DELSOL en la nube, con la API DELSOL. De DELSOL solo se leen los artículos cuyo código empieza
por **55/**, que son los de ICSA, y de ellos solo el precio de una tarifa y el stock. Nada de clientes ni de otras marcas.

| Archivo | Qué es |
|---|---|
| `migrations/20261127090000_precios_delsol.sql` | Tabla `articulos_delsol` (código 55/, ficha del catálogo, precio, stock) y `sincronizaciones`, cerradas con la clave pública; `precios_catalogo()` para las cuentas activas |
| `functions/sincronizar-delsol/index.ts` | Entra en DELSOL y lee precio y stock artículo a artículo. Solo la lanza el CEO desde su panel |
| `guardar-credenciales-delsol.sh` | Pide las credenciales de la API en Terminal y las guarda como secretos de Supabase, sin dejarlas en ningún archivo |
| `../_generador/cargar_articulos_55.py` | Crea `_factusol/cargar-articulos-55.sql` con los 401 artículos 55/ y su equivalencia en el catálogo (datos internos: no se suben) |

Ya está subido al proyecto: tablas, función y los 401 artículos (234 enlazados con su ficha del catálogo).

Cuando DELSOL mande el código de fabricante y las credenciales:
1. En DELSOL, Archivo › Seguridad › Acceso por API › Nuevo: código de fabricante y su correo › Activar.
2. En Terminal, desde la carpeta del catálogo:

   ```bash
   bash supabase/guardar-credenciales-delsol.sh
   ```

3. Panel CEO › «Precios y stock de DELSOL» › **Probar la conexión**. Enseña el precio y el stock de un artículo y las
   columnas que devuelve DELSOL: si no salen `PRELTA` (precio) o `DISSTO`/`ACTSTO` (stock), hay que cambiar los nombres
   en `T` de la función.
4. **Actualizar ahora** lee los 401 artículos, en tramos si hace falta.
5. **Actualizar clientes** lee los clientes de DELSOL (tabla F_CLI, solo lectura) de código en código. El acceso por API
   necesita F_CLI en lectura. Se guardan nombre, nombre comercial, contacto, teléfono, correo, población, provincia y
   agente; nada de NIF ni datos bancarios. En el pedido, el comercial ve todos, cada representante los de su código de
   agente y una cuenta de cliente solo a sí misma.

Lo que hay que saber:
- La API pública solo tiene `Autenticar` y `LeerRegistro`, que da un registro por llamada: unas 800 llamadas por
  actualización. Si DELSOL da al desarrollador una consulta de varios registros, se cambia por esa.
- Los códigos llevan «/». Si DELSOL no los acepta en la dirección, la función prueba con `LIKE` y «_» en su lugar.
- La lista de artículos 55/ sale del emparejamiento. Un artículo 55/ nuevo en DELSOL hay que añadirlo: se vuelve a sacar
  el listado, se empareja y se carga otra vez con `cargar_articulos_55.py` (no borra precios).
- El catálogo todavía no enseña precios: `precios_catalogo()` ya los da a las cuentas activas, falta decidir cómo se ven.

Probado el 27/11/2026 contra una imitación de la API DELSOL: credenciales malas, token caducado, códigos con varias
barras, filtro con «/» rechazado, artículos sin precio y la actualización en dos tramos. Ya funciona con DELSOL de verdad.

Clientes, comprobado con DELSOL el 27/11/2026: DELSOL rechaza «>» en el filtro (error 400 de ASP.NET), así que se
leen con `CODCLI BETWEEN último+1 AND 999999999`. En cada salto de numeración se pregunta también por el hueco, por
si DELSOL no los devolviera en orden. Primera lectura completa: 3335 clientes, del 2 al 5067.

## Aprobación de pedidos (27/11/2026)

Cada pedido que se envía desde el catálogo entra como **Pendiente**. En Panel CEO › Pedidos el CEO lo **confirma** o lo
**rechaza** (con un motivo opcional que ve quien lo hizo en «Mis pedidos»), y puede volver a dejarlo pendiente mientras no
esté en DELSOL. La tabla avisa de los artículos del pedido que no están enlazados con su artículo 55/ de DELSOL.

- Base de datos: migración `20261127190000_aprobar_pedidos.sql` (estados `aprobado` y `rechazado`, quién y cuándo lo
  revisó, motivo, y la función `revisar_pedido`, solo para el CEO).
- Falta el último paso: pasar los confirmados a DELSOL como pedido de cliente. La API pública solo lee
  (`Autenticar` y `LeerRegistro`), así que hay que pedir a DELSOL la forma de crear pedidos (F_PCL y sus líneas F_LPC).
  En DELSOL no se toca nada más.

## Seguridad (03/12/2026)

- Pedidos: el servidor comprueba el cliente de DELSOL de cada pedido (un representante solo puede pedir para clientes
  con su código de agente; comercial y CEO, para cualquiera que exista en DELSOL) y pone un tope de 30 pedidos por cuenta
  en una hora. Migración `20261203100000_seguridad_pedidos.sql`, ya aplicada.
- Contraseñas: la web pide al menos 10 caracteres con letras y números. En Supabase hay que ponerlo también a mano:
  Authentication › Sign In / Providers › Email › «Minimum password length» 10 y «Password requirements» letras y números.
  Las contraseñas que ya existen siguen valiendo; la regla se aplica al cambiarlas.
- Web: cabecera CSP en `index.html` (solo scripts propios; solo habla con este proyecto de Supabase), el script de
  arranque está en `assets/inicio.js`. Para IONOS, `.htaccess` fuerza https, añade las cabeceras de seguridad y no sirve
  las carpetas de trabajo (`_factusol`, `_fuente`, `_generador`, `supabase`) aunque se suban por error.
- Pendiente: Site URL de Authentication con el dominio definitivo y el secreto ORIGENES de las funciones con ese dominio.

## Lectura automática de DELSOL (09/12/2026)

- pg_cron llama cada 5 minutos a `sincronizar-delsol` con la acción `automatico` (migración
  `20261209100000_sincronizacion_automatica.sql`). La función decide qué toca, en hora de Madrid:
  precios y stock una vez por hora de lunes a viernes de 7 a 20 h; clientes cada noche entre la 1 y las 5.
  Si una lectura no cabe en una llamada, la siguiente sigue por donde se quedó. Tras un error espera media hora.
- La llamada lleva la cabecera `x-cron-clave`: una clave aleatoria creada dentro de la base de datos y guardada en Vault
  (`clave_cron_delsol`); no está en ningún archivo. Sin ella, la función solo atiende al CEO con su sesión.
- Estado en la tabla `sincronizacion_auto` y en el Panel CEO (debajo de los botones de DELSOL). Los botones
  «Actualizar ahora» y «Actualizar clientes» siguen funcionando para forzar una lectura.
- Para cambiar horarios: `AUTO` en `functions/sincronizar-delsol/index.ts` y volver a desplegar la función.
  Para pararla: `select cron.unschedule('delsol-automatico');` en el editor SQL.

## Artículos tal cual en FactuSOL (09/12/2026)

- Cada código del catálogo enseña debajo su artículo 55/ de FactuSOL: código, descripción tal cual, precio de la
  **tarifa 2** (secreto `DELSOL_TARIFA=2`) y stock exacto (también negativo, si así está en FactuSOL). Si un código
  del catálogo no está enlazado con ningún 55/, sale «Sin artículo en FactuSOL».
- La lectura automática trae también la descripción de la ficha (F_ART, DESART), así que un cambio de nombre en
  FactuSOL llega al B2B en la siguiente lectura.
- Apartado «Stock ICSA» (`#/stock`): los 401 artículos 55/ con código, descripción, precio y stock, buscador y
  «Solo con stock». Lo ven todas las cuentas activas. Para quitárselo a los clientes, filtrar por rol en
  `precios_catalogo()` (migración `20261209120000_articulos_factusol.sql`).
- «Copiar códigos y cantidades» en la página del pedido copia el código 55/ cuando la referencia tiene uno solo.

## Protección si DELSOL contesta vacío (10/12/2026)

- El 10/12 por la mañana DELSOL empezó a contestar «OK» sin datos a todo (artículos, tarifas, stock y clientes), con
  las credenciales aceptadas. La lectura de ese momento dejó precio y stock vacíos; se restauraron los del 09/12 17:11.
- Desde entonces: si DELSOL no devuelve precio ni stock de un artículo, se conserva el último bueno; si no devuelve
  nada de ninguno, la lectura se para (`delsol-vacio`) y se reintenta a la media hora. Los clientes solo se borran si
  la lectura completa ha traído al menos el 90 % de los que había.
- Diagnóstico desde el Mac: secreto `CLAVE_DIAGNOSTICO` (en Supabase; la copia local está fuera del repo). Con
  `Authorization: Bearer <clave>` la función solo atiende `probar` y `estado`; `probar` devuelve las respuestas tal
  cual de DELSOL para un artículo y admite `ejercicio` para mirar otro año. Columnas `tarifa_leida` y `precio_t1`
  (esta solo con el secreto `DELSOL_COMPARAR=1`) para comprobar la tarifa.

## Novedades ICSA: artículos nuevos de FactuSOL en el catálogo (10/12/2026)

- La acción `nuevos` de `sincronizar-delsol` busca en DELSOL artículos 55/ que no estén en `articulos_delsol` y los
  añade con `detectado`. Va sola cada 2 horas de lunes a viernes de 7 a 20 h (tarea `nuevos` de la lectura automática)
  y el CEO la puede lanzar con «Buscar nuevos ahora» en Panel CEO › Productos. Unas 170 consultas, de 4 en 4.
- Cómo busca: DELSOL da un registro por consulta, no admite `>`, `<` ni `%`, y la dirección entera no puede pasar de
  unos 260 caracteres (filtro de 223 pasa, de 231 falla). Se pregunta por prefijos con `LEFT(CODART,n) = '55/C5' AND
  CODART NOT IN (...)` sin pasar de 220 caracteres; los grupos grandes se parten. Probado con DELSOL simulado.
- En la web: «Novedades ICSA» en el menú (con el número) mientras haya alguna sin colocar; se pueden pedir. En
  Panel CEO › Productos, «Novedades en FactuSOL»: «Colocar en el catálogo» abre «Añadir producto» con el código 55/ y la
  descripción ya puestos (falta familia, modelo, artículo y foto); «Descartar» la quita de novedades (`descartar_novedad`).
  Un producto añadido con el código 55/ deja de ser novedad solo.
- Diagnóstico: con `CLAVE_DIAGNOSTICO`, además de `probar`, `estado` y `nuevos`, la acción `consulta` lee F_ART con un
  filtro cualquiera (solo lectura) para ver qué admite DELSOL.

## DELSOL ya no acepta «/» en el filtro (18/12/2026)

- Desde mediados de diciembre, un filtro con «/» (todos los códigos 55/…) vuelve vacío. Precio y stock se siguen leyendo
  con el plan B que ya existía (LIKE con «_» en lugar de «/»). La búsqueda de novedades ahora compara el código sin
  barras: REPLACE(CODART,CHAR(47),'') = '55101E33'. Primera búsqueda tras el arreglo: 122 artículos 55/ que estaban en
  FactuSOL y no en la lista (357 consultas). La clave de diagnóstico se volvió a generar (la copia local se perdió).
