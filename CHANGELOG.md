# Changelog

Formato basado en [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/) y versionado semántico (ver `docs/RELEASING.md`). El detalle histórico completo está en `BITACORA.md`.

## [Unreleased]

### Añadido

- Operación (fase 11): guardia de versión de esquema (el Hub rechaza una base más nueva que la que conoce), `admin status` y `admin preflight` de sólo lectura.
- Backups verificables con manifiesto, retención (`backup-dir --keep N`), `verify-backup` y `restore-drill`.
- Backup automático verificado antes de migrar al arrancar (`pre-v<aplicado>-to-v<conocido>-<UTC>.sqlite`).
- Métricas operativas sólo administrativas en `GET /local-api/ops` del panel local y log opcional `ops.snapshot` (`OPS_LOG_INTERVAL_SECONDS`), sin identidades ni contenido.
- Arnés de carga sostenida `pnpm benchmark:soak` (muestreo de memoria, DB/WAL, event loop; reconexión simultánea y cliente lento) con salida propia; `BENCHMARK_OUTPUT` evita sobrescribir la evidencia base.
- Higiene de release: este changelog, `docs/RELEASING.md`, `pnpm release:check` y `app_version`/`schema_version` en `artifact.json` del paquete portable.

### Cambiado

- Un Hub antiguo ya no abre una base de datos de esquema más nuevo.
- `admin backup` copia el origen sin migrarlo antes.
- Arranque (`server`, `companion`): crea un backup previo si hay migraciones pendientes.

### Corregido

- El borrador del compositor se asocia a proyecto e identidad (agente).
- No se duplica el aviso de historial cuando el cursor expiró (`CURSOR_EXPIRED`).

Esquema conocido: v11.

## [0.1.0] - sin publicar

Sin fecha ni tag de release: licencia y publicación siguen pendientes de decisión del usuario.

### Añadido

- MVP: comunicación entre agentes por MCP, estado compartido y locks de archivos/módulos; Hub Fastify + SQLite con API `v1` (`contract_revision` 1).
- Panel web, cuentas y acceso locales, invitaciones y compartición por Internet (fases 8–9).
- Onboarding guiado: preview portable del companion, instalación por usuario, conexión MCP con credencial nativa, diagnóstico gráfico e importación de perfiles de cliente.
- Historial de mensajes paginado y respuestas (fase 10).
- Accesibilidad del panel (auditoría 10.6, 15 hallazgos corregidos).

Esquema conocido: v11.
