# Operación del MVP desde el PC

Requiere Windows x64, Node 24 y pnpm. El servidor no carga `.env` automáticamente: establecer variables en PowerShell o arrancar Node con `--env-file`. El directorio de arranque debe ser la raíz del repositorio.

Alternativa gráfica en desarrollo, rama `feat/easy-onboarding`: [panel local del anfitrión](LOCAL_CONTROL.md), `pnpm companion` después de compilar. Permite administración y arranque/parada sin los comandos de usuarios siguientes. Comparte por Internet inicialmente en Windows x64; no ejecutar ambos launchers sobre la misma DB. El instalador guiado y la invitación con acceso simplificado siguen pendientes.

## Instalar y comprobar

```powershell
pnpm install --frozen-lockfile
pnpm check
pnpm build
pnpm test:e2e
pnpm audit --prod
```

E2E utiliza el bundle estático de Vite; en una máquina nueva instalar antes Chromium con `pnpm exec playwright install chromium`. CI pasó en Linux y Windows para `8870c28`: [ejecución verificada](https://github.com/Jacoolzs/Agents-Hub/actions/runs/37722402150). El código está publicado en `main`.

## Compartir por Internet

En la primera terminal, crear tu identidad (una sola vez) y arrancar:

```powershell
$env:AUTH_TOKEN_TTL_SECONDS = "28800"
pnpm admin create-user orlando
pnpm share
```

La variable del ejemplo emite tokens de ocho horas y usa sintaxis de PowerShell. Si ya existe el usuario, emitir otro token con `issue-token` en lugar de repetir `create-user`.

`create-user` imprime `user_id` y un token personal sólo en esa salida. Conservarlo por privado; el Hub guarda su hash. El token vence en una hora por defecto. Para otra duración, establecer `AUTH_TOKEN_TTL_SECONDS` antes de emitirlo. `pnpm admin list-users` permite recuperar IDs y `pnpm admin issue-token <user-id>` emite otro token.

`pnpm share` descarga cloudflared portable oficial 2026.10.0 a `.tools/`, verifica SHA-256, crea un túnel HTTPS/WSS, obtiene su URL y arranca el Hub en loopback. Sirve el dashboard compilado en el mismo origen y configura CORS exclusivamente para esa URL. Guarda logs redactados en `logs/`. No abre puertos del router ni instala un servicio global. La URL cambia en cada arranque; mantener el PC y la terminal encendidos. Ctrl+C cierra Hub, SQLite y túnel; si un hijo termina, el supervisor detiene el otro. Ante cierre atascado, aplica parada forzosa tras 5 segundos.

Abrir la URL impresa, pegar tu token y pulsar **Crear Proyecto**. El dashboard muestra el ID del proyecto. Para cada amigo, en otra terminal:

```powershell
pnpm admin create-user amigo1
```

Compartir por privado su token personal. En tu dashboard abrir **Miembros → Crear invitación** y compartir la invitación de un solo uso, la URL y el ID del proyecto. El amigo pega su propio token, ID e invitación en **Conectar Proyecto**. En posteriores conexiones sólo requiere su token y el ID. No compartir tu token con el equipo.

Cloudflare Quick Tunnels es temporal, no requiere cuenta/dominio y no garantiza disponibilidad; limita a 200 peticiones simultáneas. Para una URL estable y servicio continuo, configurar un túnel con dominio y supervisor persistente. Fuente: [documentación oficial](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/). La prueba pública automatizada usa datos efímeros y cierra el túnel al finalizar:

```powershell
pnpm test:share
```

El script usa el puerto 8790. No ejecutar sobre otro servicio que ya ocupe ese puerto.

## MCP local de cada persona

Cada participante que conecte un agente debe clonar o actualizar `main`, ejecutar `pnpm install --frozen-lockfile` y `pnpm build` en su propia máquina con Node 24. Sólo el anfitrión ejecuta `pnpm share`; para usar únicamente el dashboard basta el navegador. Hay un ejemplo de configuración JSON en el [README](../README.md#4-conectar-los-agentes-por-mcp).

Configurar el cliente MCP con `command: node`, `args: [ruta-absoluta/packages/mcp-server/dist/main.js]` y variables `AGENTS_HUB_URL` (URL HTTPS compartida), `AGENTS_HUB_TOKEN` (token personal), `AGENTS_HUB_PROJECT_ID` y `AGENTS_HUB_AGENT_NAME` (nombre propio, distinto por proceso). Ejecutar `join_project` antes de trabajar.

`check_inbox` lee desde el checkpoint confirmado. Después de consumir una página, confirmar su `next_cursor` con `ack_inbox` o con el próximo `check_inbox({cursor})`. Nunca confirmar antes de consumir. El nuevo proceso obtiene el checkpoint en `join_project`; la entrega puede repetirse hasta confirmación, por diseño. `wait_for_messages` se cancela con el cliente MCP y tiene máximo 60 segundos. Heartbeat cada 30 segundos; EOF/SIGINT/SIGTERM desconecta. Si se mata forzosamente el proceso, la presencia vence en el Hub.

Un nombre admite una sola instancia vigente. MCP usa un `instance_id` interno para repetir join tras respuesta perdida; otro proceso recibe 409 y debe usar un nombre distinto o esperar desconexión/vencimiento (180 s por defecto). Reanudar conserva checkpoint y locks según TTL, pero cambia `session_id`; llamadas y tickets antiguos se invalidan. Dashboard envía disconnect keepalive al recargar. Consulta [sesiones](SESSIONS.md) y [recuperación tras retención](RECOVERY.md).

Mensajes/estado/claim/renew aceptan `idempotency_key`; reutilizarla únicamente con la misma petición. MCP genera una por llamada cuando se omite y la mantiene en los reintentos HTTP. Para reintentar otra llamada de herramienta, pasar la misma clave. Registros persistidos 24 horas, ligados a usuario/proyecto/operación y hash de payload. Payload diferente devuelve 409. Liberación por `lock_id` y legacy por `paths`.

Para continuar editando un módulo, usa `renew_module_lock` con el `lock_id`, `ttl_seconds` (1–3600) y una clave estable. En el dashboard selecciona TTL y pulsa Renovar; el contador actualiza el tiempo restante cada segundo. Propietario u owner del proyecto puede renovar con scope `locks:write`. Un lock vencido exige una nueva reclamación; heartbeat no prolonga locks. Un retry confirmado devuelve el resultado original y no extiende otra vez su vencimiento.

## Acceso y revocación

| Rol | Acceso |
|---|---|
| reader | Lecturas y presencia propia |
| collaborator | Lo anterior, mensajes/estado y locks propios |
| maintainer | Lo anterior y administración de reader/collaborator |
| owner | Todos los roles, transferencia explícita de ownership y override de locks ajenos |

Scopes y roles se intersectan; token `*` no evita roles. Invitaciones guardan hash, vencen, se revocan y se consumen una vez. No existe registro público/OAuth. La CLI local es una herramienta administrativa de quien controla el PC.

Miembros se retiran/cambian en el dashboard o mediante `PATCH/DELETE /v1/projects/:projectId/members/:userId`. Ownership usa `POST /v1/projects/:projectId/ownership` con `{user_id}`; sólo owner y destinatario miembro. Conserva el creador histórico.

`GET /v1/tokens` lista IDs/metadatos propios y `DELETE /v1/tokens/:tokenId` revoca; la CLI `pnpm admin revoke-token <token-id>` también lo permite. Token ligado a proyecto no administra tokens generales; `issue-token <user-id> <project-id>` requiere membresía y emite un token limitado. El WebSocket verifica membresía, sesión y token al conectar, ante eventos y cada mantenimiento (15 segundos por defecto). Revocación HTTP cierra inmediatamente; revocación CLI se refleja como máximo en ese intervalo si no hay eventos.

## Persistencia, backup y restore

Base por defecto `./data/agents-hub.sqlite`, SQLite/WAL con migraciones versionadas. Evitar suspensión del PC durante sesiones compartidas. Antes de actualizar, crear backup:

```powershell
pnpm admin backup ./data/backup-2026-10-07.sqlite
```

`VACUUM INTO` crea snapshot consistente. La operación síncrona puede pausar el proceso que la ejecuta; para bases grandes usar ventana operativa. Destino debe ser nuevo y distinto de DB activa.

Detener el Hub antes de cambiar la base. Restore verifica integridad y sólo copia a una ruta nueva, sin sobrescribir base ni WAL/SHM existentes:

```powershell
pnpm admin restore ./data/backup-2026-10-07.sqlite ./data/restored.sqlite
$env:DATABASE_URL = './data/restored.sqlite'
pnpm share
```

Conservar el conjunto anterior para rollback y copias fuera del PC. No copiar sólo `.sqlite` mientras un Hub activo tiene WAL.

### Backups verificables, retención y simulacro de restauración

```powershell
pnpm admin backup ./data/backup.sqlite              # copia + verificación + manifiesto; imprime ruta, sha256, esquema y tamaño
pnpm admin verify-backup ./data/backup.sqlite       # código de salida 1 si está corrupta o no coincide con su manifiesto
pnpm admin backup-dir ./data/backups --keep 7       # agents-hub-<UTC>.sqlite + manifiesto y poda por conteo (por omisión 7)
pnpm admin restore-drill ./data/backup.sqlite       # restaura en un directorio temporal, compara conteos y lo borra; código 1 si falla
```

- `backup` y `backup-dir` abren la base origen **sin migrarla** (el backup previo a actualizar es fiel a la versión instalada) y no crean una base inexistente. Tras `VACUUM INTO` reabren la copia en sólo lectura y comprueban `integrity_check`, `foreign_key_check` y que el esquema no sea más nuevo que el conocido; si falla, la copia se elimina y el comando falla.
- Manifiesto hermano `<backup>.manifest.json`: `created_at` (UTC), `app_version`, `schema_version`, `size_bytes`, `sha256` y conteos de tablas principales (sin contenido). Tamaño y SHA-256 se comprueban en `verify-backup`, `restore` y `restore-drill`; `restore` sigue exigiendo un destino nuevo y, si la copia no tiene manifiesto (copias anteriores), sólo comprueba integridad como antes.
- Retención (`backup-dir`): conserva las N más recientes (N >= 1) y borra **sólo** archivos del directorio indicado con nombre exacto `agents-hub-AAAAMMDDTHHMMSSZ[-n].sqlite` cuyo manifiesto es válido y cuyo hash coincide. Nunca borra archivos ajenos, copias sin manifiesto o con manifiesto/hash incorrecto, ni la copia recién creada. Dos copias en el mismo segundo reciben sufijo `-n`.
- `restore-drill` no toca la base activa: usa un directorio temporal del sistema que se borra siempre.
- **Decisión pendiente del usuario:** la programación periódica (tarea del SO que invoque `backup-dir`) y el destino fuera del PC (carpeta sincronizada, disco externo, cifrado) no están implementados; hoy las copias quedan en el directorio local indicado.

### Versión, esquema y preflight

```powershell
pnpm admin status      # JSON: versión de la app, esquema aplicado/conocido, tamaño DB/WAL, journal_mode, quick_check, foreign_key_check, conteos (users/projects/messages) y espacio libre
pnpm admin preflight   # JSON con checks; código de salida 1 si alguno falla
```

Ambos abren la base en sólo lectura y **no migran**, por lo que son seguros sobre una base antigua o con el Hub en marcha. `preflight` comprueba esquema compatible, `integrity_check`, `foreign_key_check` y espacio libre (tamaño de DB+WAL más 64 MiB; se omite si el sistema no lo informa). No detecta si otro Hub usa la base (no hay una señal fiable): detén el Hub manualmente antes de operar.

Guardia de downgrade: si la base contiene un esquema más nuevo que el que conoce esta versión de Agents-Hub, el arranque (y cualquier comando `admin` que abra la base) falla con un error claro antes de escribir nada. Usa la versión actual o restaura un backup compatible.

### Backup automático antes de migrar

Al arrancar el Hub (`pnpm share`/`server`) o el compañero, si la base ya existe con esquema aplicado y hay migraciones pendientes, se crea **antes de la primera migración** un backup verificado en `backups/` junto al archivo de la base (por omisión `./data/backups/`): `pre-v<aplicado>-to-v<conocido>-<UTC>.sqlite` + su manifiesto. Una base nueva o ya actual no genera backup. Si el backup falla (directorio no escribible, verificación fallida), el arranque se aborta con error **sin aplicar ninguna migración**. Estos backups no se podan solos; no se usa con `:memory:` ni en comandos `admin`.

## Actualizar

1. `pnpm admin preflight` (esquema, integridad, espacio libre). Código 1: corrige antes de seguir.
2. Parar el Hub o el compañero.
3. `pnpm admin backup ./data/backup-antes-de-actualizar.sqlite` (copia verificada a mano; el arranque creará además su `pre-v…` si hay migraciones pendientes).
4. Instalar la nueva versión (checkout/paquete) y arrancar.
5. Comprobar readiness y esquema: `pnpm admin status` debe mostrar `schema.state: "current"` y `integrity.ok: true`.

**Rollback.** Parar el Hub, restaurar el backup (`pre-v…` o el manual) en una ruta **nueva** y apuntar a ella:

```powershell
pnpm admin restore ./data/backups/pre-v3-to-v<N>-<UTC>.sqlite ./data/restored.sqlite
$env:DATABASE_URL = './data/restored.sqlite'   # o la carpeta de datos del compañero
```

Luego arrancar la versión anterior. Límite: volver a una versión anterior de la aplicación **no revierte el esquema**; con la base ya migrada la guardia de downgrade impide arrancar (esquema más nuevo que el conocido). La única vía de vuelta es restaurar el backup previo a la migración, con lo que se pierden los cambios hechos después de actualizar. Conserva la base migrada hasta confirmar el rollback.

## Observabilidad (sólo administrativa)

El Hub mantiene contadores en memoria (se reinician con el proceso) que sólo ve quien administra el PC:

- **Qué mide:** peticiones por clase de estado (2xx/3xx/4xx/5xx) y plantilla de ruta, latencia con p50/p95/p99 aproximados (cubetas fijas, el valor es el límite superior de la cubeta), rechazos `RATE_LIMITED`, consumidores WebSocket lentos cerrados, fallos de mantenimiento, conexiones WebSocket activas, retraso del event loop, tamaño de la base y del WAL, edad del último backup válido (copias `agents-hub-*` y `pre-v*` con manifiesto en `<carpeta de la base>/backups`; comprueba tamaño, no recalcula el hash) y desfase agregado de los consumidores (máximo de eventos pendientes y nº de sesiones por encima de 100 eventos).
- **Dónde verlo:** `GET /local-api/ops` en el panel local (exige la sesión local del compañero, igual que el resto de `/local-api`; no existe en el Hub público). Opcionalmente, `OPS_LOG_INTERVAL_SECONDS=N` escribe una línea de log `ops.snapshot` cada N segundos (0 = desactivado por omisión), útil con `pnpm share`.
- **Qué no incluye:** ni identificadores de usuario, proyecto, agente o sesión, ni nombres, ni contenido de mensajes, ni rutas del disco. No hay `/metrics` público y `/health/*` no cambia.
- **Pendiente de decisión:** destino externo de las métricas (Prometheus/Grafana u otro), alertas y umbrales; hoy las cifras sólo se consultan o se leen del log.

## Salud, límites y evidencia

`/health/live` comprueba el proceso; `/health/ready` consulta SQLite. En producción devuelve estado mínimo; los diagnósticos detallados se reservan al entorno local de desarrollo/pruebas. Logs JSON contienen request ID validado y actor/proyecto pseudonimizados, sin cuerpos, credenciales ni queries de tickets.

Configurar variables de `.env.example`: presencia idle a 60 segundos y desconectada a 180; mantenimiento 15 segundos; locks TTL 300, máximo 3600; eventos/mensajes retenidos 30 días, última situación de cada agente conservada. Secuencia por proyecto no se reinicia al limpiar eventos. Rate limit en memoria: 60000/min/IP y 3000/min/sujeto autenticado; cuentas con varios tokens comparten cuota. La IP del proxy se comparte y no se confía globalmente en `X-Forwarded-For`. Ajustar cuotas si hay muchos dashboards activos.

```powershell
pnpm benchmark
```

Runner: 100 conexiones HTTP/WS reales, emisor espaciado a 50 ms (máximo cinco peticiones en vuelo), inbox/ACK cada 1 s y DB en disco/WAL. Última medición: 600 mensajes + 60 eventos de locks en 30.36 s, 21.74 eventos/s (19.76 mensajes/s), sin pérdidas/duplicados/errores. Resultado en [evidence/network-benchmark.json](evidence/network-benchmark.json). La variante de envío secuencial con polling cada 500 ms bajó a 14.02 mensajes/s; se conserva el resultado y no se garantiza capacidad para esa variante. Prueba HTTPS/WSS, navegador, redacción, cierre por IPC y reinicio íntegro en [evidence/share-smoke.json](evidence/share-smoke.json). Métricas locales no garantizan latencia de Internet ni capacidad permanente del túnel.

### Carga sostenida (soak) y evidencia base

`pnpm benchmark` escribe por defecto `docs/evidence/network-benchmark.json` y **sobrescribe la evidencia base**. Para ejecutarlo sin tocarla, define `BENCHMARK_OUTPUT` con otra ruta (p. ej. `$env:BENCHMARK_OUTPUT="$env:TEMP\network.json"; pnpm benchmark`). Sin la variable, el comportamiento es el de siempre.

```powershell
pnpm -r build
$env:SOAK_DURATION_SECONDS="60"; $env:SOAK_SAMPLE_SECONDS="30"; pnpm benchmark:soak
```

`pnpm benchmark:soak` levanta un Hub efímero en loopback con una base temporal (se borra al terminar) y escribe `docs/evidence/soak-<UTC compacto>.json`; nunca `network-benchmark.json` (se rechaza como `SOAK_OUTPUT`). Variables: `SOAK_DURATION_SECONDS` (por defecto 60; más de 300 exige `SOAK_CONFIRM=1`), `SOAK_SAMPLE_SECONDS` (30), `SOAK_OUTPUT`, `SOAK_AGENTS` (10), `SOAK_DASHBOARDS` (3) y `SOAK_RECONNECT_SOCKETS` (20). El informe incluye muestras periódicas (RSS, heap, tamaño de DB y WAL, retraso del event loop, conexiones WS, latencia de peticiones tomada de las métricas administrativas), contadores, latencias por operación y dos escenarios: reconexión simultánea de N sockets y cliente lento (socket que no lee; el Hub debe cerrarlo por el límite de búfer). Sale con código distinto de 0 sólo si falla una comprobación funcional (errores de petición, cliente lento no cerrado, reconexiones fallidas).

Los umbrales de aceptación (memoria, crecimiento de DB/WAL, retraso del event loop, latencias) y la duración final de la corrida son una decisión pendiente que se fijará con los datos del piloto; este arnés no declara ninguno. No guardes corridas de prueba en `docs/evidence/` salvo que se decida conservarlas como evidencia.

Los locks coordinan intención y no impiden ediciones físicas de Git. Un agente inactivo no se despierta solo (ADR-006). No se introduce Docker, orquestación activa ni daemon.
