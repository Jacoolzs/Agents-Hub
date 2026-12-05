# Releases y versionado

Estado: no hay release publicada. **La licencia del proyecto y la forma de publicación están pendientes de decisión del usuario**; este documento no crea `LICENSE`, tags ni publica nada.

## Versiones y qué significa cada una

| Qué | Dónde vive | Cuándo cambia |
| --- | --- | --- |
| Versión del producto (SemVer) | `version` del `package.json` raíz; los 7 `package.json` del workspace (raíz, `apps/*`, `packages/*`) la comparten | Cada release. Se cambia a mano en los siete y se anota en `CHANGELOG.md` |
| `api_version` / `contract_revision` | `GET /v1/capabilities` (`apps/hub-server/src/app.ts`) | `api_version` sólo en un cambio incompatible de la API; `contract_revision` se incrementa cuando cambia el contrato de forma que un adaptador debe distinguir |
| `features` | mismo endpoint | Se añaden al introducir capacidades aditivas; un adaptador exige sólo las que usa |
| Versión de esquema | última migración de `apps/hub-server/src/infrastructure/db/migrations.ts` (`KNOWN_SCHEMA_VERSION`) | Cada migración nueva; no es SemVer y sólo avanza |

Reglas de SemVer del producto (mientras sea 0.x, el contrato puede cambiar entre menores y debe anotarse en el changelog): mayor = cambio incompatible de API o de datos sin migración automática; menor = capacidades o migraciones compatibles; parche = correcciones. Una migración nueva exige al menos un menor y que `CHANGELOG.md` mencione el esquema (`pnpm release:check` lo comprueba). El Hub rechaza abrir una base de esquema más nuevo que el que conoce, así que bajar de versión requiere `admin restore` (ver `docs/OPERATIONS.md`).

`app_version` y `schema_version` también se escriben en `artifact.json` del paquete portable (`pnpm package:companion`), de modo que el artefacto declara qué contiene.

## Compatibilidad mínima Hub/adaptador

Lo que valida hoy `packages/config/src/connection-diagnostics.ts` (diagnóstico "compatibility", ~líneas 104-115) en el adaptador MCP/doctor al hablar con un Hub:

| Requisito del adaptador | Valor exigido | Si falla |
| --- | --- | --- |
| `api_version` | `"v1"` | `HUB_INCOMPATIBLE`: actualizar Hub y adaptador juntos |
| `contract_revision` | `1` (igualdad exacta, no "mayor o igual") | igual |
| `features` | incluye `exclusive_instances`, `cursor_recovery`, `explicit_ack`, `idempotent_commands` | igual |

El Hub actual anuncia además `message_history`, `message_replies` y `explicit_lock_renewal`, que este diagnóstico no exige. Consecuencia: subir `contract_revision` en el Hub hace incompatibles a los adaptadores existentes hasta que se actualicen; hay que registrarlo como cambio incompatible. No hay validación de la versión del producto ni del esquema por parte del adaptador.

## Lista de verificación de release

1. Partir de un árbol limpio en la rama de release; sin cambios sin commitear.
2. Si hubo migraciones, ejecutar `pnpm admin preflight` contra una copia de una base real (ver `docs/OPERATIONS.md`).
3. Subir la versión en los siete `package.json` (misma versión) y mover lo de `[Unreleased]` a la sección `## [x.y.z]` de `CHANGELOG.md`, con la línea "Esquema conocido: v<N>".
4. `pnpm check` (lint, typecheck, tests).
5. `pnpm -r build`.
6. `pnpm package:companion --output <carpeta-absoluta-nueva>` (necesita red para el runtime; ver `docs/COMPANION_DISTRIBUTION.md`).
7. E2E completo: `AGENTS_HUB_PORTABLE_ARTIFACT=<esa-ruta> pnpm test:e2e`.
8. `pnpm release:check` (sin `--allow-dirty`): versiones coherentes, sección del changelog, esquema mencionado y árbol limpio. Acepta un directorio raíz como argumento. En CI corre con `--allow-dirty` sólo como información.
9. Revisar `pnpm audit --prod` y la nota de licencias de terceros del paquete.
10. Decisión del usuario (pendiente): licencia, destino de publicación, tag. No se hace sin esa decisión.
