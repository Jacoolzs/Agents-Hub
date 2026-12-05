# Plan de la fase 11 — Operación estable y releases

Estado: **propuesta de análisis**, sin implementar. Rama `feat/phase-11-operations`. Nada de este documento está decidido hasta que se registre en `BITACORA.md`. Fuente de los requisitos: [ROADMAP.md](ROADMAP.md) sección 8 y [OPERATIONS.md](OPERATIONS.md).

Convención: **Hecho** = leído en el repositorio, con `archivo:línea` o nombre de prueba. **Hipótesis** = inferencia no comprobada con una ejecución. Clases: **A** implementable ya sin decisiones ni dependencias nuevas; **B** requiere decisión del usuario; **C** requiere piloto o datos reales.

## 1. Resumen

Hechos verificados:

- Existen las piezas de bajo nivel: snapshot `VACUUM INTO` (`apps/hub-server/src/infrastructure/db/backup.ts:13`), restore a ruta nueva con `integrity_check` (`admin.ts:27-52`), migraciones versionadas 1–11 con transacción por migración (`database.ts:29-57`, `migrations.ts:123`), mantenimiento periódico de retención (`app.ts:275-302`), health live/ready (`app.ts:504-546`), rate limiting en memoria (`infrastructure/security/rate-limiter.ts`), logs Pino con redacción y pseudonimización (`app.ts:170-192`, `251-273`), benchmark de red de 30 s con evidencia (`benchmarks/network-benchmark.ts`, `docs/evidence/network-benchmark.json`), empaquetado portable con manifiesto SHA-256 y runtime Node fijado (`scripts/package-companion.mjs`, `scripts/portable/install.mjs`), CI Windows+Ubuntu (`.github/workflows/ci.yml`).
- No existe nada de lo siguiente: versión de aplicación o de esquema expuesta (todos los `package.json` son `0.1.0` y `private`; `/v1/capabilities` sólo devuelve `api_version: "v1"` y `contract_revision: 1`, `app.ts:488-503`); backup programado, retención de backups o verificación de backup más allá de `integrity_check` al restaurar; métricas; exportación o archivado de proyectos; `LICENSE`; `CHANGELOG`; tags; flujo de release; perfil de instalación permanente.
- El patrón de acceso administrativo es: CLI local (`pnpm admin`, `admin.ts`) y panel local del compañero (`/local-api/*`, `local/control-app.ts`, loopback + cookie de bootstrap). No hay API administrativa pública con token y no se debe crear una: toda ampliación operativa debe colgar de esos dos puntos.

Riesgos importantes encontrados al leer el código (ver sección 6 para detalle):

1. `pnpm admin backup` abre la base con `createDatabase`, que **aplica migraciones pendientes como efecto lateral** (`admin.ts:59`). Un backup "previo a actualizar" tomado con el build nuevo ya migró la base antes de copiarla.
2. No hay protección contra **downgrade**: `createDatabase` ignora versiones de esquema aplicadas que el código no conoce (`database.ts:29-33`), así que un build viejo abre y escribe una base más nueva sin avisar.
3. `pnpm benchmark` **sobrescribe siempre** `docs/evidence/network-benchmark.json` (`network-benchmark.ts:214`); una corrida de carga sostenida destruiría la evidencia base de comparación sin una salida distinta.
4. El único transporte de compartición (`LocalTunnel`, `scripts/share.mjs`) es Cloudflare Quick Tunnel: sólo Windows x64 (`local/tunnel.ts:27`, `share.mjs:36`), URL nueva en cada arranque y sin garantía de disponibilidad; `logs/hub.log` crece sin rotación (`share.mjs:77`).
5. Algunas tablas nunca se purgan (hecho por búsqueda de `DELETE FROM`, ver 11.6): `audit_entries`, `auth_tokens`, `invitations`, `device_requests`.

## 2. Inventario por ítem

### 11.1 Perfil de instalación permanente opcional

| Existe (evidencia) | Falta | Clase |
|---|---|---|
| `pnpm share` con túnel Quick y supervisor de dos procesos que se apagan juntos (`scripts/share.mjs:20-33`, `:107-115`); panel local con `start/stop/share/stop-sharing` (`local/control-app.ts:313-330`, `local/runtime.ts`); paquete portable instalable por usuario con launcher `.cmd`/`.sh` (`scripts/portable/`); `GET /health/live` usado como sondeo de arranque (`share.mjs:124-132`). Reinicio íntegro tras parada comprobado en `docs/evidence/share-smoke.json` (hecho según OPERATIONS.md:110). | URL HTTPS estable (túnel con nombre/dominio o alojamiento); arranque al iniciar sesión/equipo; reinicio supervisado ante caída (hoy una caída del Hub o del túnel apaga ambos, `share.mjs:113-115`); rotación de logs; compartición en Linux (`tunnel.ts:27`). `OPERATIONS.md:43` ya admite que "una URL estable requiere dominio y supervisor persistente". | **B** (dominio/URL, responsable, mecanismo de supervisión, plataforma). El AGENTS.md exige registrar cualquier servicio nuevo antes. |
| `CORS_ORIGINS` se fija en cada arranque a la URL del túnel (`share.mjs:98`, `runtime.ts:52`). | Con URL estable el origen sería constante: no requiere cambio de código, sólo configuración. | depende de B |
| — | Rotación/limite de tamaño de `logs/hub.log` y `logs/tunnel.log` (`share.mjs:76-77`, `flags: "a"`, sin tope). Sólo lógica local con Node estándar. | **A** (pequeño; puede ir con el incremento 5) |

### 11.2 Backups programados

| Existe | Falta | Clase |
|---|---|---|
| `backupDatabase(db, destino)`: crea directorio, rechaza destino existente, `VACUUM INTO` con escape de comillas (`backup.ts:13-32`); pruebas `backup.test.ts` (snapshot consistente; no sobrescribe). CLI `pnpm admin backup <ruta-nueva>` (`admin.ts:121-125`). `restore <backup> <nueva-db>`: rechaza origen=destino y destino/WAL/SHM existentes, `integrity_check`, `COPYFILE_EXCL` (`admin.ts:27-52`). Prueba `multiuser-operations.test.ts:400` ("restores an intact backup to a new DB; retains ACK and idempotency across restart") y `recovery.test.ts:164` (v3→actual, interior gaps, backup/reopen). | Programación (frecuencia); retención de copias (cuántas, cuánto); destino fuera del PC; protección de acceso a las copias; **verificación del backup recién creado** (hoy `backup` no abre el resultado); manifiesto con versión de esquema/tamaño/hash; restauración de ensayo periódica; antigüedad del último backup visible. La prueba de restore no asevera membresías ni locks vencidos (sólo cursor, idempotencia, migraciones, WAL), que son parte de la aceptación del roadmap. | Verificación/manifiesto/retención por conteo/restore-drill/ampliar prueba: **A**. Programador del SO y destino externo/cifrado: **B**. RPO/RTO: **B** + **C**. |
| Mantenimiento corre en el mismo proceso del Hub (`app.ts:275`); `admin backup` es otro proceso con conexión propia (`busy_timeout=5000`, `database.ts:23`). | Carreras "mantenimiento/backup/cambio de versión": no hay coordinación explícita. **Hipótesis:** `VACUUM INTO` dentro de una lectura WAL es seguro frente al mantenimiento (una transacción por conexión); el único riesgo real es el punto 1 del resumen (migración lateral), que sí es un hecho. | **A** (guardia) |

### 11.3 Actualización segura

| Existe | Falta | Clase |
|---|---|---|
| Migraciones secuenciales idempotentes con `BEGIN IMMEDIATE`/`ROLLBACK` y cierre de la base si fallan (`database.ts:29-57`); pruebas de upgrade: `multiuser-operations.test.ts:188` ("upgrades a legacy database preserving sessions, ACK and event sequence"), `recovery.test.ts:164`. Paquete portable inmutable por versión (`versions/<sha>`, `portable-install.test.ts:158`): instalar recursos nuevos no toca datos ni versiones previas. Cierre limpio del Hub (`server.ts:8-25`). | Versión de aplicación y de esquema consultables (no existen: `grep` de `app_version/schema_version/user_version` sin resultados); **preflight** (¿Hub parado?, ¿esquema de la base ≤ el del código?, ¿espacio?, ¿integridad?); **backup automático antes de migrar**; **guardia contra downgrade** (`database.ts:29-33`); runbook de rollback (restaurar el backup previo en ruta nueva y apuntar `DATABASE_URL`; hoy `OPERATIONS.md:82-98` lo describe sólo para backup manual); ensayo sobre copia sanitizada. LEEME del paquete declara explícitamente "No se migra la DB histórica automáticamente… ni habilita rollback de DB" (`package-companion.mjs:231`). | **A** (preflight, guardia, backup pre-migración, runbook). Ensayo con datos sanitizados reales del anfitrión: **C**. |
| `/health/ready` sólo ejecuta `SELECT 1` (`app.ts:508`) y en producción devuelve únicamente `status` (`:512`). | Readiness que verifique que el esquema está completo. Sin cambiar la forma pública en producción; la información detallada puede ir al panel local o a un log. | **A** |

### 11.4 Observabilidad

| Existe | Falta | Clase |
|---|---|---|
| Log `request.completed` por petición con `request_id`, método, ruta (plantilla), estado, `actor_id`/`project_id` truncados a hash de 16 hex (`app.ts:251-273`); `maintenance.failed` (`:297`); redacción de `authorization`, cookies, `body` (`:173-184`). `/health/ready` en no-producción muestra RSS, heap, uptime, conexiones WS, journal mode (`:515-535`). Límites WS: conexiones máximas y cierre por consumidor lento (`ws-hub.ts:25`, `:57-59`, `maxBufferedAmount` 1 MiB). `RateLimiter` rechaza con `RATE_LIMITED` 429 (`rate-limiter.ts`). | Sin contadores ni histogramas de latencia/errores; sin conteo de rechazos por cuota ni de consumidores lentos cerrados; sin retraso del event loop; sin tamaño de DB/WAL; sin antigüedad del backup; sin "desfase del consumidor" agregado. No hay endpoint `/metrics`. Búsqueda: el único resultado de "metrics" es `performance-benchmark.test.ts`. | **A** (contadores en memoria con `perf_hooks`/`fs.stat`, sin dependencia nueva; exposición sólo administrativa) |
| — | Destino de métricas (Prometheus/Grafana/etc.), alertas, quién las mira. | **B** (si se quiere un servicio) / **C** (umbrales de alerta) |

### 11.5 Rendimiento sostenido

| Existe | Falta | Clase |
|---|---|---|
| `pnpm benchmark` real: 100 clientes HTTP/WS, 30 s por defecto, tope duro 300 s (`network-benchmark.ts:14-16`), p50/p95/p99 por operación, pérdidas/duplicados WS (`:37-47`, `:182-215`). Evidencia: 19,76 msg/s, 21,74 eventos/s, 0 pérdidas (`docs/evidence/network-benchmark.json`) y variante serial 14,02 msg/s. `performance-benchmark.test.ts` (en memoria, p95 < 10 ms). `rate-limiter.test.ts`. | Duración de horas (hoy ≤ 300 s); muestreo periódico de RSS/heap/DB/WAL; retraso del event loop; escenario de reconexión simultánea; escenario de clientes lentos (la lógica existe en `ws-hub.ts:57` pero no se ejercita en el benchmark); mezcla con dashboards (lecturas de historial/snapshots); separar la salida para no sobrescribir la evidencia base (`:214`). | Herramienta: **A**. Perfil representativo y umbrales de aceptación: **C** (el roadmap pide fijarlos con el piloto). |
| `Mantenimiento` borra mensajes/eventos en una sola transacción síncrona (`app.ts:285-295`, `node:sqlite` es síncrono). | **Hipótesis:** tras una parada larga con mucha retención vencida, ese borrado puede bloquear el event loop; no medido. | **C** |

### 11.6 Gestión de datos

| Existe | Falta | Clase |
|---|---|---|
| Lectura autorizada por visibilidad: `getHistory` → `listVisibleHistory` filtra en servidor por agente (broadcast, remitente o destinatario; `sqlite-message-repository.ts:82-100`, `message-service.ts:114-139`) y la ruta `GET /v1/projects/:projectId/messages/history` exige `messages:read`, membresía y sesión (`message-routes.ts:24-62`). Retención de eventos/mensajes/estados por `EVENT_RETENTION_DAYS` (`app.ts:282-295`). `agent_sessions.UNIQUE(project_id, agent_id)` con `user_id` (`migrations.ts:25-34`) permite resolver los agentes de un usuario en un proyecto. Eliminación en cascada declarada en el esquema (`ON DELETE CASCADE`), pero no hay código que borre proyectos (`grep "DELETE FROM projects"` sin resultados). | Exportación de proyecto (no existe: sin rutas/CLI/`export`); archivado (no hay columna `archived_at` en `projects`, `migrations.ts:8-14`); política de borrado y su relación con auditoría y backups. Tablas nunca purgadas: `audit_entries`, `auth_tokens`, `invitations`, `device_requests` (hecho: los únicos `DELETE FROM` de producción están en `app.ts:287-294`, `event-bus.ts:182`, repositorios de idempotencia/locks/membresías/tickets/web accounts). | Exportación de sólo lectura que reutiliza la visibilidad existente: **A**. Archivado (semántica de escritura/restauración), borrado irreversible, retención de auditoría/tokens: **B**. |

### 11.7 Releases

| Existe | Falta | Clase |
|---|---|---|
| CI en Ubuntu y Windows con `pnpm check`, build, `pnpm audit --prod`, paquete portable y E2E (`ci.yml`); Node 24 y pnpm 12.10.1 fijados en CI; runtime del paquete fijado a 24.21.0 con SHA-256 (`package-companion.mjs:24-31`); manifiesto `artifact.json` con hash por archivo, paquetes y licencias de dependencias (`license: manifest.license ?? "UNDECLARED"`, `package-companion.mjs:154-158`); `docs/compatibility/clients.md` (clientes MCP probados). Excepción de seguridad documentada de zod 3. | `LICENSE` (no existe); campo `license` en los `package.json`; `CHANGELOG.md` (no existe); tags/releases (ninguno: `git tag` vacío); versión única de producto (hoy `0.1.0` en 7 `package.json`, sin política); compatibilidad mínima Hub/adaptador (el MCP sólo comprueba `api_version`/`contract_revision`/`features`, `connection-diagnostics.ts:104-115`); workflow de publicación; firma de binarios; el LEEME del paquete prohíbe publicar el preview "hasta licencia y release" (`package-companion.mjs:231`). | Changelog, política de versión, `release:check`, versión en `artifact.json`, documento de compatibilidad, job de CI de verificación: **A**. Licencia, publicación (dónde), firma, nombre público, destinatarios: **B**. |

## 3. Incrementos A propuestos (orden por valor/riesgo)

Cada incremento es un PR pequeño independiente. Ninguno cambia contratos HTTP/MCP existentes de forma incompatible. Ninguno añade dependencias ni servicios. Tras cada uno, `BITACORA.md` y el relevo se actualizan según AGENTS.md.

### A1. Versión de aplicación/esquema, guardia de downgrade, `admin status` y `admin preflight` (11.3, base de 11.7)

- **Alcance.** (a) Fuente única de versión de aplicación (la del `package.json` raíz o del paquete `hub-server`) y de esquema (`MIGRATIONS.at(-1).version`). (b) `createDatabase` rechaza una base cuyo `MAX(version)` en `schema_migrations` supera la última migración conocida, con `AppError` y mensaje claro. (c) Nuevos comandos CLI de sólo lectura: `status` (versión de app, esquema aplicado/conocido, tamaño de DB y WAL, `journal_mode`, `quick_check`, número de usuarios/proyectos, sin contenido) y `preflight` (lista de comprobaciones: esquema compatible, integridad, espacio libre mínimo, `foreign_key_check`, "¿hay un Hub usando la base?" por intento no destructivo). Ambos deben abrir la base **sin migrar** (conexión `DatabaseSync` directa, `readOnly: true`) para no heredar el riesgo 1.
- **Archivos.** Nuevo `apps/hub-server/src/infrastructure/db/schema-status.ts` (función pura `readSchemaStatus(db|path)`); `database.ts` (guardia, sin cambiar la firma pública `createDatabase(dbPath)`); `admin.ts` (nuevos comandos; añadirlos a la lista y al mensaje de uso, `admin.ts:53-58`); `packages/shared` sólo si el esquema de salida se comparte (no necesario). Documentar en `docs/OPERATIONS.md`.
- **Contrato.** `pnpm admin status` y `pnpm admin preflight` imprimen JSON y devuelven código 0/1 (`preflight`). Abrir una base de esquema futuro lanza error en lugar de operar. `/v1/capabilities`, `/health/*` y MCP no cambian en este incremento.
- **Pruebas.** `database.test.ts` nuevo: base con versión `MIGRATIONS.length + 1` insertada → `createDatabase` lanza; base actual abre. `admin.test.ts`/`multiuser-operations.test.ts`: `status` sobre base de ensayo no modifica `schema_migrations` (comparar antes y después) — esto demuestra "no migra". `preflight` falla con esquema futuro y con base corrupta fabricada. Todas con directorios temporales, sin red.
- **Aceptación.** Un build viejo no abre una base más nueva; `admin status` sobre una base legacy (v3) informa `applied=3, known=11` sin tocar el archivo; `pnpm check` verde.
- **Riesgo.** Bajo. La guardia sólo cambia comportamiento en el caso que hoy es silenciosamente peligroso. Nota: es el único cambio de comportamiento observable; registrarlo en la bitácora.

### A2. Backups verificables y retención por conteo (11.2)

- **Alcance.** (a) `backup` deja de usar `createDatabase`: abre sólo para lectura sin migrar (corrige el riesgo 1; imprescindible para que el backup previo a actualizar sea fiel). (b) Tras `VACUUM INTO`, el backup se reabre en sólo lectura y se verifica (`integrity_check`, `foreign_key_check`, esquema ≤ conocido); se escribe un manifiesto hermano `<backup>.manifest.json` con `created_at`, versión de app, versión de esquema, tamaño y SHA-256. (c) Nuevo `verify-backup <ruta>`: repite la verificación y compara con el manifiesto si existe. (d) `restore` valida el manifiesto cuando está presente y mantiene su contrato actual (destino nuevo, sin sobrescribir). (e) `backup-dir <directorio> [--keep N]`: crea `agents-hub-<UTC>.sqlite` + manifiesto y elimina sólo copias antiguas **que tengan manifiesto válido y el patrón de nombre**, conservando las N más recientes (nunca la que acaba de crear). Es la pieza que un programador del SO (B) invocaría. (f) `restore-drill <backup>`: restaura a un directorio temporal, abre con `createDatabase`, compara conteos con el manifiesto y borra el temporal.
- **Archivos.** `backup.ts` (añade `verifyBackup`, `writeManifest`, `pruneBackups`; `backupDatabase(db, path)` conserva su firma y su prueba actual), `admin.ts`, `backup.test.ts`, `multiuser-operations.test.ts` (ampliar), `docs/OPERATIONS.md`.
- **Contrato.** Comandos CLI nuevos aditivos; `backup <ruta>` y `restore <backup> <nueva>` siguen aceptando los mismos argumentos y devuelven los mismos campos (se pueden añadir campos). Sin cambios HTTP.
- **Pruebas.** Backup de base con datos → manifiesto y hash coinciden; corromper un byte del backup → `verify-backup` falla y `restore` falla; `backup-dir --keep 2` tras 4 ejecuciones deja 2 y no borra archivos ajenos ni sin manifiesto; `restore-drill` conserva membresías, locks sin vencer (y descarta los vencidos al mantener), checkpoints (`last_cursor`) e idempotencia vigente (cierra la brecha entre la aceptación operativa del roadmap y `multiuser-operations.test.ts:400`). Con reloj inyectado o fechas fijas para locks.
- **Aceptación.** Un backup corrompido nunca se da por bueno; la retención no elimina datos que no creó; el drill demuestra los cuatro invariantes del roadmap en una prueba automatizada.
- **Riesgo.** Bajo-medio: `pruneBackups` borra archivos; restringir estrictamente por patrón + manifiesto válido + directorio dado explícitamente.

### A3. Backup automático antes de migrar y runbook de actualización/rollback (11.3)

- **Alcance.** (a) Opción explícita en `createDatabase(path, { backupBeforeMigrate: dir })` (por omisión desactivada, para no alterar las ~40 suites ni `:memory:`): si la base existe, no está vacía y hay migraciones pendientes, antes de la primera migración crea un backup verificado `pre-v<N>-to-v<M>` con la lógica de A2. Se activa en `server.ts` y `companion.ts` (no en CLI de sólo lectura) con directorio bajo la carpeta de datos del usuario. (b) Si el backup falla, el arranque aborta sin migrar. (c) Sección nueva "Actualizar" en `OPERATIONS.md`: preflight → parar Hub → backup → instalar versión (el paquete ya es inmutable por versión) → arrancar → comprobar readiness/esquema → rollback = restaurar el pre-backup en ruta nueva y apuntar `DATABASE_URL`/carpeta de datos; incluye el límite conocido (el rollback de la aplicación no revierte el esquema sin restaurar la base).
- **Archivos.** `database.ts`, `server.ts`, `companion.ts`, `docs/OPERATIONS.md`, `docs/COMPANION_DISTRIBUTION.md` (retirar el "no habilita rollback de DB" del LEEME sólo si se implementa; el texto vive en `package-companion.mjs:231`, cambiarlo exige regenerar manifiestos y es opcional).
- **Contrato.** Sin cambio para llamadores actuales (opción nueva opcional). Archivos nuevos en la carpeta de datos del usuario.
- **Pruebas.** Con base v3 en disco y la opción activa: aparece el backup `pre-v3-to-v11`, abre y pasa `verify`; con directorio de backup no escribible: la migración no se aplica y la base queda en v3; sin migraciones pendientes: no se crea backup; con `:memory:`: no-op. Prueba existente `recovery.test.ts:164` sirve como patrón de base legacy.
- **Aceptación.** Actualizar a un build con esquema nuevo deja siempre una copia utilizable y un procedimiento de rollback ejecutable; ningún cambio para quienes no activan la opción.
- **Riesgo.** Medio: toca el camino de arranque. Mitigar con la opción desactivada por defecto y pruebas de fallo.
- **Dependencia.** A1 y A2.

### A4. Higiene de release: versión, changelog y verificación (11.7)

- **Alcance.** (a) `CHANGELOG.md` (formato Keep a Changelog) sembrado desde los hitos ya registrados en `BITACORA.md`/git (sin inventar fechas de release). (b) Política de versión escrita en `docs/RELEASING.md`: SemVer del producto desde el `package.json` raíz; relación con `api_version`/`contract_revision` y con la versión de esquema; compatibilidad mínima Hub/adaptador (tabla basada en `contract_revision` y `features`, que es lo que hoy valida `connection-diagnostics.ts:104-115`). (c) `scripts/release-check.mjs` + script `pnpm release:check`: verifica que los siete `package.json` comparten versión, que `CHANGELOG.md` tiene sección para esa versión, que el esquema conocido figura en el changelog, y que el árbol está limpio; Node estándar. (d) `package-companion.mjs` escribe `app_version` y `schema_version` en `artifact.json` (campos aditivos; verificar en `install.mjs:90-136` que `manifestInput` no rechaza claves nuevas, pues el identificador del artefacto es el hash de esos bytes). (e) Paso de CI que ejecuta `pnpm release:check` en modo informativo (sin exigir tag).
- **Archivos.** `CHANGELOG.md`, `docs/RELEASING.md`, `scripts/release-check.mjs`, `package.json` (script), `scripts/package-companion.mjs`, `.github/workflows/ci.yml`, pruebas `apps/hub-server/src/portable-package.test.ts` y `portable-install.test.ts` (aceptan los campos nuevos).
- **Contrato.** `artifact.json` formato 1 con campos adicionales; el instalador sigue verificando por hash de archivos. No se publica nada ni se crea tag.
- **Pruebas.** `release-check` sobre un directorio temporal con versiones discordantes → falla; coherentes con changelog → pasa. Prueba de paquete: `artifact.json` contiene las versiones; instalación con `artifact.json` nuevo sigue funcionando (`portable-install.test.ts`).
- **Aceptación.** `pnpm release:check` es la puerta documentada previa a cualquier release; el paquete declara qué versión de app/esquema contiene.
- **Riesgo.** Bajo. Verificar la tolerancia de `manifestInput` antes de implementar (hipótesis).

### A5. Métricas operativas sólo administrativas (11.4)

- **Alcance.** Módulo en memoria `OpsMetrics` (sin dependencias): contadores de peticiones por clase de estado y **plantilla de ruta** (como ya hace `app.ts:257`), histograma de latencia por cubetas fijas (p50/p95/p99 aproximados), rechazos por cuota (`RATE_LIMITED`), consumidores WS lentos cerrados, fallos de mantenimiento, conexiones WS activas, retraso del event loop con `perf_hooks.monitorEventLoopDelay`, tamaño de DB y WAL con `fs.stat`, edad del último backup (lee el manifiesto más reciente de A2 en un directorio configurado), y desfase agregado del consumidor (máximo y número de agentes por encima de un umbral, calculado con `project_sequences` y `agent_sessions.last_sequence`; sin ID ni nombre de agente). Exposición: (1) `GET /local-api/ops` en el panel local (autenticado por la cookie local existente, `control-app.ts:100-115`); (2) línea de log `ops.snapshot` cada `OPS_LOG_INTERVAL_SECONDS` (0 = desactivado, por omisión) en el Hub, útil con `pnpm share`. **No** se añade `/metrics` público ni etiquetas con usuario, proyecto, agente o contenido.
- **Archivos.** `infrastructure/observability/ops-metrics.ts` (nuevo), `app.ts` (enganchar a `onResponse`, error handler, cierre WS, mantenimiento; sin cambiar respuestas), `http/websocket/ws-hub.ts` (contador), `local/control-app.ts` (ruta), `packages/config/src/index.ts` (variable opcional con valor por omisión), `.env.example`, `docs/OPERATIONS.md`.
- **Contrato.** Rutas nuevas sólo en el panel local; ninguna ruta pública cambia. Variable de entorno nueva opcional.
- **Pruebas.** Unitarias del histograma y los contadores; prueba de integración con `app.inject` que provoca 200/401/429 y comprueba contadores; prueba de que el snapshot no contiene ID de usuario/proyecto/agente ni cuerpos (serializar y buscar los valores sembrados); `control-app.test.ts`: `/local-api/ops` exige sesión y devuelve forma esperada; prueba de que el modo producción mantiene `/health/ready` mínimo (`app.test.ts:37`).
- **Aceptación.** El anfitrión ve latencia, errores, conexiones, rechazos, tamaño DB/WAL y edad de backup sin exponer contenido; sobrecoste medido con `pnpm benchmark` dentro del ruido (comparar contra evidencia, **C** para el umbral).
- **Riesgo.** Medio-bajo: toca el camino caliente (`onResponse`); limitar a operaciones O(1).
- **Dependencia.** A2 (edad de backup) es opcional; puede entregarse sin ese campo.

### A6. Exportación autorizada de proyecto de sólo lectura (11.6)

- **Alcance.** Exportación que **reutiliza** `listVisibleHistory`: para el usuario solicitante, resuelve sus agentes en el proyecto (`agent_sessions WHERE project_id AND user_id`) y emite sólo los mensajes visibles para ellos (broadcast o remitente/destinatario propios); incluye proyecto, miembros con rol (sin hashes ni tokens), último estado por agente y locks vigentes. **No** incluye `audit_entries`, tokens, invitaciones, secretos ni mensajes dirigidos a terceros, aunque quien pide sea owner (requisito explícito del roadmap). Formato NDJSON por páginas con el cursor de historial existente, para no cargar todo en memoria (el repositorio ya pagina). Ruta aditiva `GET /v1/projects/:projectId/export` (scopes `projects:read` + `messages:read`, membresía y rate limit normales) y CLI de anfitrión `pnpm admin export <project-id> <nuevo-archivo>` documentando que la CLI es una herramienta de quien controla el PC y exporta lo visible para un usuario concreto (`--user <id>` obligatorio) para no convertirse en un bypass de visibilidad. Sin archivado ni borrado.
- **Archivos.** Nuevo `application/services/export-service.ts`, `http/routes/export-routes.ts` registrado en `app.ts`, `admin.ts`, `docs/API_CONTRACT.md`, `docs/OPERATIONS.md`.
- **Contrato.** Endpoint nuevo; no modifica los existentes. Respuesta con `Content-Type: application/x-ndjson` y límite de filas por petición o por cursor (decidir en la implementación; **hipótesis:** reutilizar `MessageHistoryCursorSchema`).
- **Pruebas.** Proyecto con broadcast, directo A→B y directo B→C: export de A incluye los dos primeros, no el tercero; export del owner (que no es B ni C) **no** incluye directos ajenos; reader/collaborator/maintainer/owner según matriz de roles; token de otro proyecto → 403; rate limit aplica; el volcado no contiene `token_hash`/`secret_hash`/`password` (búsqueda de subcadenas sobre el cuerpo); paginación con mensajes entrantes durante la exportación.
- **Aceptación.** Ningún campo exportado excede lo que el solicitante podía ver por la API existente; prueba negativa explícita para el owner.
- **Riesgo.** Medio (superficie de autorización). Revisar con `/security-review` antes del PR.

### A7 (opcional, puede ir junto a A5). Arnés de carga sostenida (11.5)

- **Alcance.** Extender `network-benchmark.ts` con un perfil `BENCHMARK_PROFILE=soak` (duración configurable por encima de 300 s con confirmación explícita), muestreo cada 30 s de RSS/heap/tamaño DB+WAL y retraso del event loop (`monitorEventLoopDelay`), escenario de reconexión simultánea de N sockets, escenario de cliente lento (socket sin leer) y mezcla de lecturas de dashboard (historial/snapshot). La salida va a `docs/evidence/soak-<fecha>.json`; **la corrida por defecto sigue escribiendo `network-benchmark.json` exactamente como hoy** (resuelve el riesgo 3).
- **Archivos.** `apps/hub-server/src/benchmarks/network-benchmark.ts` (o nuevo `soak-benchmark.ts` que comparta utilidades), `package.json` (script `benchmark:soak`), `docs/OPERATIONS.md`.
- **Pruebas.** Una prueba rápida (10–15 s, en el límite actual) que ejecute el perfil soak reducido y valide la forma del informe y que no sobrescribe la evidencia base; no se ejecuta como parte de `pnpm check` por duración.
- **Aceptación.** El arnés existe y es reproducible; **los umbrales de aceptación y la duración final son C** y no se declaran hasta el piloto.
- **Riesgo.** Bajo; sólo herramienta.

## 4. Preguntas B para el usuario

1. **11.1 URL estable y supervisión.** ¿Se quiere ya un perfil permanente? Opciones: (a) mantener sólo `pnpm share` y el panel (sin cambios); (b) Cloudflare Tunnel con nombre y dominio propio (requiere cuenta y dominio; el cloudflared fijado ya se descarga con SHA-256) más tarea programada de Windows/`systemd --user` en Linux como supervisor; (c) un alojamiento externo (VPS) con el Hub — esto reabre ADR-008 (SQLite vs PostgreSQL) y Docker queda diferido. ¿Quién es el responsable de la máquina y el dominio?
2. **11.2 Destino fuera del PC.** ¿Dónde van las copias? Opciones: carpeta sincronizada que ya uses (OneDrive/Dropbox), disco externo, almacenamiento de objetos (requeriría credenciales y posible dependencia). ¿Se cifran en reposo (con qué clave y quién la guarda)? Sin respuesta, A2 se limita a un directorio local.
3. **11.2/aceptación operativa RPO y RTO.** ¿Cuántos minutos u horas de datos aceptas perder y cuánto tiempo de recuperación toleras? (Orientación: la frecuencia de backup acota el RPO; no se anuncian objetivos hasta medirlos, ver C.)
4. **11.2 Programador.** ¿Se acepta registrar una tarea programada del SO (Task Scheduler/cron) que invoque `admin backup-dir`, o prefieres que el panel local ofrezca un botón "Hacer copia ahora" sin tarea en segundo plano? (La segunda opción es A y no añade proceso persistente.)
5. **11.6 Archivado y borrado.** ¿Archivar significa sólo lectura (escritura rechazada con 409), oculto en listas, o ambos? ¿Quién puede archivar/desarchivar (owner)? ¿Existe borrado irreversible y qué ocurre con `audit_entries` y con los backups ya hechos (retención del derecho al olvido vs trazabilidad)? ¿Cuánto tiempo se retienen auditoría, tokens expirados, invitaciones y solicitudes de dispositivo (hoy: indefinido)?
6. **11.7 Licencia.** ¿Qué licencia (MIT, Apache-2.0, propietaria/privada)? Es requisito antes de cualquier distribución pública y los LEEME del paquete la declaran pendiente. Además, ¿las dependencias con licencia "UNDECLARED" en el inventario del paquete se revisan manualmente?
7. **11.7 Publicación.** ¿Dónde se publican los artefactos (GitHub Releases del repositorio, sólo privado entre amigos, otro)? ¿Se necesita firma de binarios (Windows/Linux) o basta checksum? ¿Se crean tags `vX.Y.Z` y quién autoriza?
8. **11.7 Dependencias.** ¿Se confirma la política "lotes pequeños, sin migrar SDK ni base de datos por calendario" y que la migración a zod 4 queda como tarea separada del relevo vigente?

## 5. Dependencias C (piloto o datos reales)

- **RPO/RTO medidos.** Requieren el calendario real de backups (B2/B3) y un ensayo cronometrado de restauración con la base del anfitrión.
- **Perfil y umbrales de carga.** El roadmap exige fijarlos con el piloto: número real de dashboards, agentes por proyecto, tamaño típico de mensajes, horas de actividad al día. Hasta entonces la evidencia existente (19,76 msg/s y p-percentiles de `network-benchmark.json`) es una referencia local, no un umbral.
- **Crecimiento de memoria y de la base en horas.** El arnés A7 produce los datos; los criterios de "recursos estabilizados" se fijan sobre los resultados.
- **Coste del mantenimiento tras una parada larga** (hipótesis del borrado síncrono, 11.5).
- **Sobrecoste de las métricas (A5)** sobre la latencia del camino caliente.
- **Ensayo de actualización con copia sanitizada** (11.3) — requiere datos del anfitrión y una definición de "sanitizado" (a decidir con el usuario).
- **Linux y dos personas/redes (fase 7)** siguen pendientes y condicionan afirmar "operación estable" fuera de Windows; ver `docs/acceptance/pilot.md`.
- **Reinicio del equipo** ("reinicio de equipo/servicio recupera acceso sin intervención sobre SQLite"): existe evidencia de reinicio del Hub (`share-smoke.json`) pero no de reinicio del SO con arranque automático, que depende de B1.

## 6. Hechos adicionales y matices que condicionan la implementación

Hechos:

- `admin.ts:59`: todos los comandos distintos de `restore` ejecutan `createDatabase(config.DATABASE_URL)`, es decir, migran. Los comandos `backup` y `list-users` también.
- `admin.ts:136-141`: cualquier error del CLI se imprime como un mensaje genérico, sin causa. Operativamente incómodo para backup/restore; mejora pequeña dentro de A1/A2 manteniendo la redacción de secretos (hipótesis: se pueden mostrar mensajes de `Error` propios de comandos de operación porque no contienen credenciales; verificar en las pruebas).
- `backup.ts:20` ya protege contra sobrescritura; `restore` ya protege WAL/SHM (`admin.ts:31-37`); ambas garantías deben conservarse.
- `app.ts:216-249`: el rate limit excluye `/health`; `RateLimiter` es en memoria y se reinicia con el proceso (esperado).
- `capabilities`: el esquema de salida es `.strict()` (`packages/shared/src/schemas/commands.ts:66-80`) y `HubCapabilitiesSchema.parse` se aplica al construir la respuesta (`app.ts:489`). Añadir campos exige cambiar ese esquema; los lectores actuales (`connection-diagnostics.ts:104-115`) leen los campos de forma laxa, así que un campo opcional adicional sería compatible. Este plan **no lo incluye** salvo decisión explícita; la versión del Hub se expone por CLI/panel local.
- `local/tunnel.ts` y `scripts/share.mjs` tienen el checksum de cloudflared duplicado (`tunnel.ts:8`, `share.mjs:11`): deuda de mantenimiento, no bloqueante.
- El instalador portable deja las versiones antiguas intactas (`portable-install.test.ts:158`), lo que ya da rollback de **código**; el rollback de **datos** es lo que falta (A3).

Hipótesis a verificar al implementar:

- `manifestInput` en `scripts/portable/install.mjs:90-136` tolera campos nuevos en `artifact.json` (A4).
- Las lecturas `readOnly` de `node:sqlite` coexisten con un Hub en modo WAL sin bloquearlo (A1/A2); `VACUUM INTO` desde otro proceso mientras el Hub escribe termina dentro de `busy_timeout` (A2).
- La obtención de la versión de aplicación en el paquete portable funciona (el `package.json` se copia sin `scripts`/`devDependencies`, `package-companion.mjs:207-210`; la ruta relativa desde `dist/` debe comprobarse en `portable-package.test.ts`).

## 7. Orden sugerido y relación con el relevo vigente

Orden de PR: A1 → A2 → A3 → A4 → A5 → A6 → A7. A1 y A2 desbloquean A3 y la edad de backup de A5. A4 es independiente y de bajo riesgo si se quiere empezar por lo menos invasivo. A6 no depende de los demás pero merece revisión de seguridad. La migración a zod 4 (relevo vigente de `BITACORA.md`) afecta a 32 archivos y conviene fusionarla antes o después de la fase 11, **no en medio**, para no mezclar diffs de contratos con cambios operativos; decisión del usuario.

Nada de este plan introduce Docker, daemon, orquestación activa ni dependencias. Si B1 elige alojamiento externo o B2 un almacenamiento de objetos, hay que registrar la decisión (ADR) antes de implementar.
