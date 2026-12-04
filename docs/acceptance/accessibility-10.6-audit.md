# Auditoría de accesibilidad 10.6 del panel web

Fecha: 2026-12-04. Rama `feat/phase-10-message-history`, commit base `70b03f9`. Auditoría sin correcciones: no se modificó código, pruebas, configuración ni `BITACORA.md`.

Criterio evaluado (`docs/ROADMAP.md`, ítem 10.6): "Flujos centrales funcionan con teclado y viewport pequeño; errores de permisos, red y cuota son distinguibles", más estados vacíos.

## 1. Alcance y método

**Revisado**: panel diario (`Shell`, `MessageFeed`, `MessageReference`, `AgentsPanel`, `LocksPanel`), `ErrorBanner`/`EmptyState`/`LoadingSpinner`/`RecoveryPanel`, `HubContext`, `lib/api.ts`, `lib/events.ts`, login web (`WebLoginForm`, `WebAccessView`) y la conexión manual (`ConnectView`) sólo como puerta de entrada. Contraste con `docs/UI_DESIGN.md`, `packages/shared/src/errors.ts` y el servidor (`rate-limiter.ts`, `app.ts`).

**Método**:
1. Lectura de código con número de línea.
2. Verificación real en Chromium (Playwright 1.63) contra la UI construida desde el código actual y un Hub real en memoria (`buildApp`, datos sintéticos). Los errores 401/403/429/500/410/red se **simularon** con `page.route` (cuerpos con la misma forma `{error:{code,message,request_id}}` que emite el servidor); sólo `LOCK_CONFLICT` vino del servidor real.
3. Scripts temporales sólo en el scratchpad de la sesión (`.../scratchpad/pw/audit.spec.ts`, `playwright.config.mjs`). La UI se construyó a un directorio temporal (`vite build --outDir`), así que `apps/web/dist` (obsoleto: 17-oct) no se tocó ni se usó.

Cada hallazgo indica **[V]** verificado en navegador, **[C]** sólo lectura de código, o **[V+C]** ambos.

## 2. Resumen

15 hallazgos: **1 alta, 7 media, 7 baja**. Los flujos con teclado y los viewports 360x740 y 320x568 funcionan bien. El punto débil es el tratamiento de errores y la gestión de foco/anuncios.

| ID | Sev. | Resumen |
|---|---|---|
| A11Y-01 | Alta | Los errores sólo se distinguen por un código crudo; sin clasificación (permisos/red/sesión) ni acción de recuperación |
| A11Y-02 | Media | `Retry-After` de 429 ignorado; reintentos del inbox cada 2-3 s durante la limitación |
| A11Y-03 | Media | Error de carga del historial muestra un estado vacío engañoso y no ofrece reintento |
| A11Y-04 | Media | Errores de sincronización (sesión expirada, 429 del inbox) sólo visibles en la pestaña Mensajes |
| A11Y-05 | Media | Mensajes entrantes no se anuncian (sin `role="log"`/`aria-live`) |
| A11Y-06 | Media | Foco cae a `body` tras Enviar, Limpiar filtros, Cancelar respuesta y Revisar estado actual |
| A11Y-07 | Media | Login: el foco cae a `body` al enviar; errores de red/500 en inglés crudo; 429 sin tiempo |
| A11Y-08 | Media | Locks: un fallo de refresco oculta la lista ya cargada y no ofrece reintento |
| A11Y-09 | Baja | "Buscar texto": el `aria-label` sustituye a la etiqueta visible (2.5.3) |
| A11Y-10 | Baja | Reclamar lock y publicar estado limpian el formulario sin confirmación anunciada |
| A11Y-11 | Baja | Botones de lock sin contexto ("Liberar") o con UUID ("Renovar lock <uuid>"); tarjeta sin rol |
| A11Y-12 | Baja | Botón de cerrar aviso mide 11 px de ancho (< 24 px) |
| A11Y-13 | Baja | `aria-controls` apunta a secciones inexistentes hasta visitarlas |
| A11Y-14 | Baja | Estructura: `h3` de EmptyState sin `h2`; spinner/carga sin rol de estado |
| A11Y-15 | Baja | Móvil: cabecera + barra lateral ocupan 41-53 % del viewport; scroll previo se conserva tras conectar |

## 3. Hallazgos

### A11Y-01 (Alta) Errores no clasificados, en código crudo y sin acción de recuperación [V+C]

- **Flujo**: cualquier error de API en feed, envío, agentes, locks, login.
- **Archivos**: `apps/web/src/components/States.tsx:30-90` (`ErrorBanner`), `apps/web/src/lib/api.ts:33-55` (`handleResponse`), usado en `MessageFeed.tsx:296-297,404`, `AgentsPanel.tsx:184-189,293`, `LocksPanel.tsx:154-166,266`.
- **Reproducción**: conectar, interceptar `GET .../messages/history` y responder 401, 403, 500 o abortar la red; aplicar un filtro.
- **Observado** (banners reales, texto innerText):
  - 401: `UNAUTHENTICATED | [UNAUTHENTICATED] Token inválido o vencido`
  - 403: `FORBIDDEN | [FORBIDDEN] No tienes permiso para leer este proyecto`
  - 500: `INTERNAL_ERROR | [INTERNAL_ERROR] Error interno`
  - red: `ERROR | Failed to fetch` (en inglés, código genérico "ERROR")
  - Mismo estilo rojo para todos salvo 429; ningún botón (reintentar, volver a entrar, reconectar). Sólo los avisos de formulario tienen un "✕".
  - El prefijo `[CÓDIGO]` aparece duplicado porque el servidor incluye el código en `message` (`packages/shared/src/errors.ts:42`) y el banner también pinta el chip (confirmado con `LOCK_CONFLICT` real: `[LOCK_CONFLICT] Path 'src/zz.ts' conflicts with existing lock held by 'rival'...`, en inglés).
- **Esperado**: tres clases visibles para una persona no técnica (sin permiso, sin conexión, límite de peticiones) con texto en español, icono/título distinto, y una acción: reintentar, volver a iniciar sesión, o saber cuándo reintentar. Hoy "permisos" y "red" sólo se diferencian leyendo `FORBIDDEN` frente a `ERROR`, lo cual no cumple "distinguibles" de forma práctica. Sólo 429 tiene tratamiento propio (ámbar + título "Límite de peticiones alcanzado").

### A11Y-02 (Media) 429: `Retry-After` ignorado y reintentos agresivos [V+C]

- **Archivos**: `lib/api.ts:33-55` (no lee cabeceras salvo `x-request-id`), `lib/events.ts:285-289` (reintento a 2 s) y `293-299` (polling a 3 s), `States.tsx:52-73`. Servidor: `apps/hub-server/src/infrastructure/security/rate-limiter.ts:70` emite `Retry-After`; `apps/hub-server/src/app.ts:203-206` registra CORS sin `exposedHeaders` **[C, sospecha]**: en una conexión manual entre orígenes el navegador no podría leer `Retry-After` aunque la UI lo usara.
- **Reproducción**: responder 429 con `Retry-After: 37` a `POST .../messages` o a `GET .../inbox`.
- **Observado**: el banner dice "Por favor espera unos momentos" sin los 37 s; el botón Enviar sigue habilitado; con `Retry-After: 30` en el inbox se registraron **6 peticiones en 12 s** (polling 3 s + reintento 2 s), más del doble de lo que pide el servidor, lo que agrava la limitación.
- **Esperado**: mostrar y respetar el tiempo de espera (cuenta atrás o "reintenta en N s"), pausar reintentos automáticos y, si procede, deshabilitar el envío hasta entonces.

### A11Y-03 (Media) Fallo del historial mostrado como estado vacío [V+C]

- **Archivo**: `MessageFeed.tsx:297` (banner) y `315-340` (EmptyState basado sólo en `messages.length` y filtros, sin mirar `historyQuery.isError`).
- **Reproducción**: proyecto sin mensajes; interceptar `GET .../messages/history` con 503; conectar.
- **Observado**: banner de error más, debajo, "La conversación empieza aquí / Comparte una pregunta..." (sin filtros) o "No hay coincidencias... limpia los filtros" (con filtros). No hay botón "Reintentar"; tampoco se reintenta tras el error salvo el reintento por defecto de la librería de consultas.
- **Esperado**: con error, sustituir el vacío por un estado de error con acción "Reintentar"; no sugerir "no hay mensajes" cuando en realidad no se pudieron cargar.

### A11Y-04 (Media) Errores de sincronización sólo en una pestaña y sin acción de sesión [V+C]

- **Archivos**: `context/HubContext.tsx:104,115-123` (heartbeat e inbox escriben `syncError`), `MessageFeed.tsx:296` (único lugar que lo pinta), `Shell.tsx` (sólo monta `RecoveryPanel`, que se limita a `CURSOR_EXPIRED`, `RecoveryPanel.tsx:12-13`).
- **Reproducción**: tras conectar, responder 401 `SESSION_EXPIRED` a `GET .../inbox` y forzar `recoverMissedEvents()`; cambiar a Equipo.
- **Observado**: en Mensajes aparece `SESSION_EXPIRED | [SESSION_EXPIRED] Sesión expirada`; en Equipo hay **0 alertas visibles**. Sin botón de "volver a entrar". La persona puede seguir usando una vista que ya no recibe datos.
- **Esperado**: aviso global (en `Shell`) para pérdida de sesión/permisos, con acción de volver a conectar; el 410 sí está bien resuelto (ver sección 4).

### A11Y-05 (Media) Mensajes entrantes no se anuncian [V+C]

- **Archivo**: `MessageFeed.tsx:298-302` (`<div className="message-list" aria-label=... aria-busy=...>` sin `role` ni `aria-live`); CSS `index.css:784`.
- **Reproducción**: con el feed abierto, publicar un mensaje desde otro agente; inspeccionar ancestros del nuevo `<article>`: ninguno tiene `role`/`aria-live`.
- **Observado**: aparece visualmente; un lector de pantalla no lo anuncia. `aria-label` sobre un `div` sin rol no se expone de forma fiable.
- **Esperado**: `role="log"` (o región `aria-live="polite"`) con el nombre existente, o un contador anunciado ("1 mensaje nuevo"). Sin `aria-live` también quedan mudos "Cargando historial" (`EmptyState` con `h3`) y `LoadingSpinner` (ver A11Y-14). Nota: no se probó con lector de pantalla real.

### A11Y-06 (Media) Pérdida de foco tras acciones por teclado [V]

Tras cada acción el elemento activo pasó a `document.body` (el siguiente Tab vuelve a "Saltar al contenido"):

| Acción | Causa | Archivo:línea |
|---|---|---|
| Enter sobre "Enviar" (tras enviar, el cuerpo queda vacío) | el botón pasa a `disabled` y pierde el foco | `MessageFeed.tsx:556-567` |
| Enter sobre "Limpiar filtros" (estado vacío con filtros) | el botón se desmonta | `MessageFeed.tsx:333-337` |
| Enter sobre "Cancelar respuesta" | el botón se desmonta | `MessageFeed.tsx:422` |
| Enter sobre "Revisar estado actual" (RecoveryPanel) | el botón se reemplaza | `RecoveryPanel.tsx:53-62` |

Funcionan bien: Ctrl+Enter deja el foco en el textarea; "Responder" lleva el foco al cuerpo (`MessageFeed.tsx:80`); Enter en un filtro lo conserva; "Ver conversación" y "Más filtros" lo conservan.
- **Esperado**: mover el foco a un destino lógico (textarea, campo de búsqueda, título del panel resultante) tras desmontar/deshabilitar el control. Efecto análogo, no medido, al reclamar lock con el botón (se vacían los campos y el botón queda deshabilitado, `LocksPanel.tsx:320-326`).

### A11Y-07 (Media) Login web: foco, idioma y distinción de errores [V+C]

- **Archivo**: `features/auth/WebLoginForm.tsx:33-58` (envío), `67,82,99` (`disabled={busy}`), `110-117` (alerta).
- **Reproducción**: mockear `GET /v1/web/session` 401 para ver el login; enviar con Enter en la contraseña, con respuesta lenta.
- **Observado**:
  - Durante el envío los inputs se deshabilitan: foco en `body` durante la espera y después del error (el `role="alert"` sí se anuncia).
  - 401 y 403 muestran el mensaje del servidor sin prefijo (aceptable si viene en español), indistinguibles salvo por el texto.
  - 429: "Demasiados intentos... Espera unos minutos" aunque `Retry-After` era 60 s.
  - 500: "Request failed"; red caída: "Failed to fetch" (ambos en inglés crudo, `WebLoginForm.tsx:52-54` y `api.ts:36`).
- **Esperado**: no deshabilitar el campo enfocado (o devolver el foco al campo/alerta), mensajes propios para red/permisos/cuota y reutilizar el tiempo de espera.

### A11Y-08 (Media) Locks: el fallo de refresco oculta la lista ya cargada [V+C]

- **Archivo**: `LocksPanel.tsx:161-165` (`locksQuery.isError ? <ErrorBanner/> : ...` antes de pintar `locks`).
- **Reproducción**: con 2 locks visibles, responder 503 a `GET .../locks` (refresco cada 5 s) y esperar ~16 s.
- **Observado**: aparece el banner `INTERNAL_ERROR | [INTERNAL_ERROR] no disponible` y el texto de los locks (`src/mine.ts`) **deja de estar en la página**; no hay botón de reintento. Contraste: `AgentsPanel.tsx:163-184` conserva la última lectura, indica "No se pudo actualizar. Mostrando la última lectura disponible." y ofrece "Actualizar equipo" (patrón correcto).
- **Esperado**: mantener la última lista con aviso de obsolescencia y botón "Actualizar", como en Equipo.

### A11Y-09 (Baja) Nombre accesible no contiene la etiqueta visible [V]

- **Archivo**: `MessageFeed.tsx:224-227` (`<label>` visible + `aria-label` distinto).
- **Observado**: `#history-text` tiene etiqueta visible "Buscar texto" y nombre accesible "Filtro texto"; `getByRole('textbox', {name:'Buscar texto'})` devuelve 0 coincidencias. Los otros cinco filtros sí contienen su etiqueta visible ("Canal"/"Filtro canal", etc.). Incumple WCAG 2.5.3 (control por voz).
- **Esperado**: quitar el `aria-label` redundante (la `<label for>` ya basta).

### A11Y-10 (Baja) Sin confirmación anunciada al reclamar lock o publicar estado [V+C]

- **Archivos**: `LocksPanel.tsx:61-67`, `AgentsPanel.tsx:44-51` (sólo limpian campos e invalidan consultas). Sólo el compositor de mensajes tiene `<output>` "Mensaje enviado." (`MessageFeed.tsx:554`, verificado como `role=status`).
- **Observado**: tras reclamar, la única región de estado de la página era la insignia de conexión; el resultado se percibe sólo visualmente.
- **Esperado**: región de estado "Lock reclamado" / "Estado publicado".

### A11Y-11 (Baja) Nombres de botones de lock [V]

- **Archivo**: `LocksPanel.tsx:177-236`.
- **Observado**: "Renovar" tiene `aria-label="Renovar lock 3c51ef61-1278-4943-..."` (UUID sin significado); "Liberar" no tiene nombre contextual, así que con varios locks propios hay botones idénticos; la tarjeta es un `div` sin rol/nombre, a diferencia de agentes (`article` con `aria-label`).
- **Esperado**: nombre con rutas o motivo ("Renovar lock de src/a.ts"), tarjeta como `article`/`li`.

### A11Y-12 (Baja) Objetivo táctil del cierre de avisos [V]

- **Archivo**: `States.tsx:76-85`.
- **Observado**: el botón "✕" mide 11x44 px (ancho < 24 px, WCAG 2.5.8 AA). Tiene `aria-label` correcto.
- **Esperado**: `min-width` de 24-44 px.

### A11Y-13 (Baja) `aria-controls` a ids inexistentes [V]

- **Archivo**: `Shell.tsx:113` y `177-188` (las secciones se montan al visitarlas).
- **Observado**: tras entrar, `section-locks` y `section-members` no existen en el DOM mientras los botones de navegación declaran `aria-controls` hacia ellas.
- **Esperado**: omitir `aria-controls` (el patrón es navegación con `aria-current`, no pestañas) o montar siempre las secciones ocultas.

### A11Y-14 (Baja) Estructura y estados de carga [C]

- `States.tsx:4-12` `LoadingSpinner` sin `role="status"`; `MessageFeed.tsx:316-340` usa `EmptyState` (`h3`) para "Cargando historial". Sin región viva, la carga no se anuncia.
- `States.tsx:26` `EmptyState` usa `h3`; en Mensajes el orden es `h1` → `h3` (lista vacía) → `h2` ("Nuevo mensaje"), salto de nivel.
- `AgentsPanel.tsx:161` "1 agentes registrados" (concordancia, menor).

### A11Y-15 (Baja) Móvil: cabecera voluminosa y scroll heredado [V]

- **Archivos**: `index.css:941-1048` (media query ≤767 px; sidebar y cabecera `position: static`).
- **Observado**: a 360x740 la barra lateral mide 156 px y la cabecera 147 px, **303 px (41 %)** antes del título; a 320x568, **53 %**. No son fijas, así que no estorban al hacer scroll, pero el contenido útil empieza tarde.
- Tras conectar manualmente en 320x568 la página siguió con `scrollY = 698` (conservó el scroll del formulario de conexión) y el panel apareció a mitad de página; observado con la automatización pulsando el botón, probable pero no confirmado con una persona real.
- **Esperado**: restablecer scroll/foco al montar el panel (foco en el `h1` o `main`).

## 4. Lo que funciona bien (verificado salvo indicación)

- **Foco**: contorno visible de 3 px en los 29 elementos enfocables recorridos en 30 pulsaciones de Tab (enlace, botones, inputs, selects, textarea, `summary`; la pulsación restante cayó en `body` al salir del documento) y en `main` tras el enlace de salto; regla global `:focus-visible` con `!important` (`index.css:413-415`) que anula los `focus:outline-none` de Tailwind.
- **Orden de tabulación lógico**: enlace de salto, 4 secciones, Desconectar, identificador, filtros, acciones por mensaje, compositor. Sin trampas de foco observadas.
- **Enlace "Saltar al contenido"**: aparece en (8,8) al enfocarlo, oculto sin foco (también a 320 px: `top:-69`), y mueve el foco a `main#main-content`.
- **Semántica**: `header`, `nav` con nombre, `main`, `aside`; `aria-current="page"` en la sección activa; `lang="es"`; `h1` por sección; formularios etiquetados con `label for`; textarea con etiqueta `sr-only`; acciones por mensaje con nombre contextual ("Responder a writer: hola equipo").
- **Teclado**: Ctrl/⌘+Enter envía; Enter aplica filtros; "Responder" enfoca el cuerpo; "Más filtros" usa `aria-expanded`.
- **Errores de envío** (403/401/429/red): `role="alert"`, el texto escrito se conserva, el foco queda en el textarea y el botón sigue disponible.
- **429**: único caso con estilo ámbar y título propio.
- **Conexión**: insignia `<output>` (rol `status`) con texto y color; con `ws-ticket` caído muestra "Desconectado (Polling)" y la app sigue por sondeo; "Reconectando (Inbox activo)..." y "Conectando..." existen en código.
- **Cursor expirado (410)**: `RecoveryPanel` global (visible en todas las pestañas), flujo explícito en dos pasos, con alerta y aviso de que lo borrado no se recupera.
- **Presencia**: texto + punto de color, no sólo color; texto explicando que contacto no es actividad.
- **Reflow**: sin scroll horizontal (scrollWidth = ancho) a 360x740 y 320x568 en Mensajes (con filtros avanzados), Equipo, Archivos, Miembros y login, con IDs/rutas/cuerpos de 120-240 caracteres sin espacios; ningún elemento fuera del viewport. Objetivos táctiles ≥ 44 px salvo el `summary` "Identificador del proyecto" (24 px: cumple el mínimo 2.5.8, no el objetivo de diseño) y A11Y-12. Campos a 16 px en móvil (evita zoom de iOS).
- **Estados vacíos**: mensajes ("La conversación empieza aquí"), sin coincidencias (con "Limpiar filtros"), locks ("No hay locks activos"), selector de destinatarios sin agentes. El de agentes ("No hay agentes...") no es alcanzable desde la web porque la propia vista se registra como agente (observado: "1 agentes registrados").
- `prefers-reduced-motion` desactiva animaciones (`index.css:1049`).

## 5. No revisado o no verificado

- Lectores de pantalla reales (NVDA, VoiceOver): todo lo dicho sobre anuncios se infiere del DOM/ARIA.
- Contraste de color cuantificado, zoom 200 %/400 %, espaciado de texto, modo alto contraste, orientación apaisada, dispositivos táctiles reales; sólo Chromium (no Firefox/WebKit).
- Caída real del WebSocket (se probó con `ws-ticket` abortado, no con corte de un socket abierto) y 429/401/403 reales del servidor: simulados con `page.route`, salvo `LOCK_CONFLICT`.
- Paneles Miembros y Dispositivos (sólo medido reflow), `ConnectView` en detalle, `LocalControlView` y asistentes de instalación/importación, `Conversación seleccionada` (sólo comprobado que "Ver conversación" conserva el foco).
- `e2e/dashboard.spec.ts` no se ejecutó (usa `apps/web/dist` obsoleto y los puertos 5173/8787); `pnpm check` no se ejecutó.

## 6. Comandos ejecutados y resultado

| Comando | Resultado |
|---|---|
| `git status --short`, `git branch --show-current` | Rama correcta; sólo `?? mcp-orlando.json` (no abierto ni tocado) |
| `pnpm --filter @agents-hub/web exec vite build --outDir <scratchpad>/web-dist --emptyOutDir` | OK, 121 módulos, 8,3 s |
| `pnpm exec playwright test --config <scratchpad>/pw/playwright.config.mjs` (12 pruebas) | 1.ª ejecución: 9 pasaron, 3 fallaron por errores de mi script (id de agente de más de 100 caracteres rechazado por el servidor; conexión con un agente ya registrado); 2.ª ejecución, corregido: **12 pasaron** (55,7 s) |
| Misma configuración con `grep` de pruebas 12-14 (skip link, roles, botones de lock, refresco fallido, 429 del inbox) | 3 pasaron (39 s); una ejecución previa dio "No tests found" por un error de mi script (regex partida en dos líneas) y un `grep` mal escrito, sin resultados |
| Pruebas 15 (historial falla en proyecto vacío) y 16 (skip link a 320 px) | 1 pasó cada una (14 s y 6 s) |
| `netstat -ano \| grep -E ":(5199\|8791\|5173\|8787)"` y `tasklist` | Sin sockets en `LISTENING`, sólo `TIME_WAIT`; sin procesos `node`/Chromium residuales |

El servidor de vista previa (Vite, puerto 5199) y el Hub en memoria (puerto 8791) los arrancó y cerró Playwright en cada ejecución. No se escribió nada en el repo salvo este archivo.

## 7. Hechos verificados frente a sospechas

- **Verificados en navegador**: A11Y-01, 03, 05, 06, 07 (foco y mensajes), 08, 09, 11, 12, 13, 15 (medidas) y todo lo de la sección 4 salvo lo indicado.
- **Sólo lectura de código / sospecha**: A11Y-14; la imposibilidad de leer `Retry-After` entre orígenes (A11Y-02, falta `exposedHeaders` en `app.ts:203-206`); el efecto sobre el botón "Reclamar Lock" por teclado (A11Y-06, última línea); el comportamiento con lectores de pantalla (A11Y-05, 10).
- **Simulado**: las respuestas 401/403/429/500/410 y las caídas de red; los códigos y la forma del cuerpo siguen el contrato real, pero los textos de los mensajes son inventados.

## 8. Correcciones

Fecha: 2026-12-04. Mismo árbol de trabajo (rama `feat/phase-10-message-history`), sin commit. Estado por hallazgo; "E2E-dash" = `e2e/dashboard.spec.ts`, "E2E-web" = `e2e/web-access.spec.ts`, "Vitest" = `apps/web/src/lib/errors.test.ts`.

Cambio de servidor (único permitido): `apps/hub-server/src/app.ts` registra CORS con `exposedHeaders: Retry-After, RateLimit-Limit, RateLimit-Remaining, RateLimit-Reset`; sin ello el panel, en otro origen, no podía leer `Retry-After`. Prueba: `apps/hub-server/src/app.test.ts` ("exposes Retry-After and RateLimit-* headers...") y, en navegador real, el primer bloque de la prueba 429 de E2E-dash (lee `ratelimit-limit` entre orígenes).

| ID | Estado | Archivos cambiados | Prueba que lo cubre |
|---|---|---|---|
| A11Y-01 | Corregido | `lib/errors.ts` (clasificador nuevo), `lib/api.ts`, `components/States.tsx` (`ErrorBanner`: título/pista en español por clase, sin `[CODIGO]` duplicado, acciones Reintentar / Volver a iniciar sesión o conectar), `features/auth/WebLoginForm.tsx` | Vitest (clasificación y prefijo); E2E-dash "los errores del historial se distinguen por tipo..." (5xx, 403, red, 401 con su acción y sin reintento en 403); E2E-web login |
| A11Y-02 | Corregido | `lib/api.ts` (lee `Retry-After`), `lib/events.ts` (no sondea ni reintenta el inbox antes de tiempo; tope 300 s), `components/States.tsx` (`useRetryAfter`, cuenta atrás en "Reintentar en N s"), `features/messages/MessageFeed.tsx` (Enviar deshabilitado mientras dura), `apps/hub-server/src/app.ts` | E2E-dash "429 con Retry-After..." (1 sola petición POST, botón bloqueado hasta vencer) y "429 del inbox..." (1 sola petición en 3 s con `Retry-After: 4`, recuperación automática); `app.test.ts` |
| A11Y-03 | Corregido | `features/messages/MessageFeed.tsx` (estado "No se pudo cargar el historial" en lugar del vacío, banner con Reintentar) | E2E-dash "los errores del historial..." |
| A11Y-04 | Corregido | `components/Shell.tsx` (aviso global de `syncError` con Reintentar; se quita de `MessageFeed`) | E2E-dash "429 del inbox..." (alerta visible en la pestaña Equipo); el de `CURSOR_EXPIRED` sigue cubierto por "historial vencido..." |
| A11Y-05 | Corregido | `features/messages/MessageFeed.tsx` (`role="log"` con el nombre existente) | E2E-dash "el foco llega a un destino lógico..." (`getByRole("log")` contiene el mensaje entrante). No probado con lector de pantalla real |
| A11Y-06 | Corregido | `MessageFeed.tsx` (Enviar, Limpiar filtros, Cancelar respuesta), `components/RecoveryPanel.tsx` (Revisar estado actual y Aceptar), `LocksPanel.tsx` y `AgentsPanel.tsx` (formularios) | E2E-dash "el foco llega a un destino lógico..." y "historial vencido..." (aserciones nuevas de foco) |
| A11Y-07 | Corregido | `features/auth/WebLoginForm.tsx` (campos `readOnly` en vez de `disabled`; foco al aviso si cayó a `body`; mensajes propios para red, servidor y cuota con el tiempo de `Retry-After`) | E2E-web "el login distingue red, servidor, cuota..." (el foco permanece en la contraseña); `web-invitation.spec.ts` sigue verde (401 con mensaje del Hub) |
| A11Y-08 | Corregido | `features/locks/LocksPanel.tsx` (conserva la lista, aviso de obsolescencia, Reintentar) | E2E-dash "un fallo al refrescar los locks..." |
| A11Y-09 | Corregido | `MessageFeed.tsx` (sin `aria-label` en "Buscar texto"); selectores `getByLabel("Filtro texto")` de E2E-dash actualizados a "Buscar texto" | E2E-dash (pruebas de filtros existentes, ya actualizadas) |
| A11Y-10 | Corregido | `LocksPanel.tsx` ("Lock reclamado."), `AgentsPanel.tsx` ("Estado publicado.") como `<output>` | E2E-dash "el foco llega a un destino lógico..." |
| A11Y-11 | Corregido | `LocksPanel.tsx` (tarjeta `article` con nombre; "Renovar Ns lock de <rutas>", "Liberar lock de <rutas>") | E2E-dash (selector de renovación actualizado; "Liberar lock de src/a11y/focus.ts" y artículo del lock) |
| A11Y-12 | Corregido | `States.tsx` (`min-w-[44px]` en el cierre del aviso) | Sin prueba dedicada; verificado sólo por clase CSS |
| A11Y-13 | Corregido | `Shell.tsx` (se quitan los `aria-controls`) | Sin prueba dedicada |
| A11Y-14 | Corregido | `States.tsx` (`LoadingSpinner` como `<output>`, `EmptyState` con `h2`), `AgentsPanel.tsx` (concordancia "1 agente registrado") | E2E-dash "un fallo al refrescar los locks..." (estado "Cargando locks activos"); el resto sin prueba dedicada |
| A11Y-15 | Corregido | `Shell.tsx` (al montar: scroll arriba y foco en `main`); `index.css` (bloque `max-width: 767px`: barra lateral y cabecera compactas, `.header-session { display: contents }` para poner la sesión junto al proyecto y la conexión en una sola fila) | E2E-dash "el foco llega..." (`#main-content` enfocado tras conectar) y "en móvil la cabecera y la navegación dejan la mayor parte..." (360x740: `main` empieza en 203 px, antes 303 px, 73 % de la altura útil; 320x568: 203 px, 64 %; sin scroll horizontal; pestañas ≥ 44 px; Tab/Enter cambian de sección con `aria-current`). Escritorio sin cambios (todo bajo la media query) |

Notas de alcance:
- Un clasificador por `TypeError`/`TimeoutError`/`AbortError` trata cualquier `TypeError` como fallo de red; basta para los `fetch` actuales.
- `role="log"` anuncia también la primera carga del historial (hasta 50 mensajes); mitigado en parte por `aria-busy` durante la carga, no medido con lector de pantalla.
- "Volver a iniciar sesión / Volver a conectar" recarga la página: el acceso de portal se restablece con la cookie si sigue vigente; la conexión manual vuelve al formulario. **Borrador preservado**: antes de recargar, `ErrorBanner` guarda el texto sin enviar de `#message-body` en `sessionStorage` (`agents-hub:draft:<proyecto>`, `lib/draft.ts`); `MessageFeed` lo restaura una sola vez al montar y lo borra al montar y al enviar con éxito. No usa `localStorage` ni guarda nada más; con conexión manual el borrador espera hasta que se reconecte al mismo proyecto en esa pestaña. Prueba: E2E-dash "el borrador sin enviar sobrevive a Volver a conectar...".
- `LocalControlView`, Miembros y Dispositivos no se modificaron salvo por heredar el nuevo `ErrorBanner`.
