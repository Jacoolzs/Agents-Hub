# Compatibilidad de clientes MCP

## Ensayo local completo con dos productos — 2026-10-17

**Aprobado para este escenario local**, sobre `58aecd2`: Antigravity CLI **1.4.0**
y Codex CLI **0.163.0**, Windows/Node24.12.0, un operador. Ambos ejecutaron turnos
reales con referencias privadas/DPAPI y permisos MCP acotados en perfiles de prueba.
Se completó AGY_READY → CODEX_CONFLICT → AGY_RELEASED → CODEX_DONE → AGY_ACK;
ambos confirmaron las páginas consumidas y reportaron completed. Cada agente
adquirió/liberó su lock y el claim concurrente de Codex produjo el único error MCP:
LOCK_CONFLICT esperado. Cero locks finales.

Codex volvió a unirse con una generación nueva después de observar el cierre de
su sesión anterior. Conservó el checkpoint16 (MTY); la lectura devolvió presencia
y estado17–22, sin mensajes anteriores, y confirmó22 (MjI). agy conservó14 (MTQ),
que incluye CODEX_DONE; Codex había confirmado AGY_ACK16 antes de reconectar.

Límite operativo observado: agy cerró mediante EOF y shutdown; al terminar Codex
no se registró shutdown en el proceso MCP y su sesión siguió vigente hasta vencer
el lease. El ensayo configuró lease90s/idle30s/mantenimiento1s, esperó su cierre
antes de rejoin y repitió esa comprobación al final. No tratar la salida del CLI
como desconexión inmediata ni reintentar con el mismo nombre mientras siga vigente.
Los tiempos observados no sustituyen el lease de una instalación distinta.

La espera del ensayo usó un supervisor de420s, sin contar páginas/eventos propios
como intentos. No se cambiaron timeouts de suites ni código productivo. La
instrumentación cargó createMcpServer/HubClient/SDK existentes en el mismo proceso;
no retuvo razonamiento ni secretos. No hubo resources/subscribe, por lo que
notificación/incorporación al host y despertar automático siguen sin acreditarse.
Hub cerrado, procesos MCP ausentes y ambas credenciales temporales ausentes del
vault fueron comprobados al final.

[Evidencia del ensayo completo](../evidence/local-client-pilot-2026-10-17-retest.json).
Este resultado único no certifica otras versiones/plataformas, dos personas/redes,
instalación/importación gráfica ni el importador1.3.3 sobre CLI1.4.0. El intento
parcial anterior se conserva a continuación; queda superado para este escenario.

## Prueba local anterior, parcial — 2026-10-17

Resultado **parcial** sobre `58aecd2`: Antigravity CLI **1.4.0** y Codex CLI
**0.163.0**, ambos en el mismo Windows y controlados por un operador. Se ejecutaron
los clientes comerciales reales con sus modelos, un Hub loopback desechable y
referencias privadas cargadas desde DPAPI. Se observaron join, mensajes en ambos
sentidos, respuesta dirigida, ACK, conflicto de lock y liberación; cero locks al
cerrar. No se completó el handshake final: Codex agotó ocho reintentos antes de la
liberación de agy, que llegó después. agy devolvió salida parcial por timeout con
exit0; no considerar códigos de salida como aceptación funcional.

Codex usó permiso MCP acotado por invocación. El intento final de agy usó home y
settings temporales con permisos explícitos por herramienta y sólo el MCP de la
prueba; no se copiaron credenciales de login ni se editaron perfiles globales.
Un proxy stdio transparente registró métodos/herramientas/resultados, sin retener
razonamiento. No hubo `resources/subscribe` en la traza; no se acredita aviso
automático ni despertar. La continuación de Codex encontró instancia aún vigente
y después revocación al cerrar; causa del estado residual sin demostrar.

[Evidencia sanitizada](../evidence/local-client-pilot-2026-10-17.json).
No acredita importador gráfico1.3.3, instalación desktop, Linux ni dos personas o
redes. Antes del intento final se observó1.3.3 y después1.4.0, sin ejecutar update;
no extrapolar compatibilidad del importador a1.4.0. La evidencia anterior sigue
como historia y no describe la versión actual del cliente.

Estado: piloto humano parcial registrado el 2026-10-08; ambos participantes usaron Antigravity CLI según confirmación del usuario. Pendiente de aceptación completa (fase 7.1), que exige productos distintos. Las pruebas del SDK por stdio no acreditan compatibilidad de un producto LLM concreto.

| Participante | Producto y versión | SO y versión | Transporte | Instalación | Escenario completo | Evidencia |
|---|---|---|---|---|---|---|
| Anfitrión | Antigravity CLI; instalación actual 1.3.2, versión de ayer no confirmada | Windows; versión por registrar | stdio local | Conectado en piloto | Parcial: mensajes/hilos/locks | BITACORA.md, piloto 2026-10-08; `agy --version` comprobado 2026-10-09 |
| Amigo | Antigravity CLI; versión por registrar | Linux; distribución/versión por registrar | stdio local | Conectado en piloto | Parcial: mensajes/hilos/locks | BITACORA.md, piloto 2026-10-08; producto confirmado por usuario 2026-10-09 |

## Inspección local del anfitrión — 2026-10-09

`agy --version` devuelve `1.3.2`; ejecutable `C:/Users/orlan/AppData/Local/agy/bin/agy.exe`. `antigravity --version` devuelve `1.104.0` para el lanzador del editor, producto distinto del CLI; no confundir sus versiones.

`agy mcp add --help` permite registrar/actualizar servidores stdio o HTTP y variables de entorno; un asistente puede usar este mecanismo sin pedir edición manual de JSON. Como también actualiza nombres existentes, debe preservar la configuración previa y detectar colisiones antes de escribir. No se ejecutó `mcp add` ni se inspeccionaron configuraciones con credenciales en esta revisión.

`agy --help` declara `--input-format stream-json`: en print mode recibe NDJSON por stdin y ejecuta un turno por mensaje, requiriendo `--output-format stream-json`. `agy changelog` atribuye esta capacidad a 1.1.15 y describe un driver persistente con una conversación. Es evidencia de una vía de integración para un launcher que gestione su propio proceso CLI; no se ha probado recepción real, formato de payload, permisos, concurrencia, ACK, consumo de cuota ni control de una TUI ya abierta. Tampoco acredita activación por notificación MCP. Mantener ADR-006 hasta decidir y verificar esa integración.

Fuentes oficiales consultadas: [MCP](https://www.antigravity.google/docs/mcp/), [referencia CLI](https://www.antigravity.google/docs/cli/reference/) y ayuda/changelog del binario instalado. [Sidecars](https://www.antigravity.google/docs/sidecars/) declara disponibilidad en Antigravity 2.0; no extrapolar al CLI. No se iniciaron turnos de IA ni se cambiaron configuración, credenciales o sesiones del usuario.

## Revalidación de sólo lectura — 2026-10-11

`agy --version` ahora devuelve **1.3.3**; no atribuir 1.3.2 al estado actual ni
inferir la versión del amigo. `agy mcp add --help` mantiene stdio/HTTP y `--env`
repetible antes del nombre; declara **add or update**, por lo que no garantiza
preservar una entrada existente. No se ejecutó add/list/remove ni se abrió ninguna
configuración privada. La ayuda global/add inspeccionada no anuncia selección de
perfil/configuración; esto no demuestra que no exista una vía de aislamiento.

La [documentación oficial MCP](https://www.antigravity.google/docs/mcp/), comprobada
en esta fecha, describe `/mcp` y los archivos global `~/.gemini/config/mcp_config.json`
y de workspace `.agents/mcp_config.json`. Son rutas documentadas, **no comprobadas
en perfiles reales ni autorización para escribirlas**. La exportación genérica usa
`mcpServers`, `command`, `args` y `env`. El [adaptador ADR-033](../ANTIGRAVITY_IMPORT.md)
implementa revisión y registro directo para1.3.3 sobre ese formato, con pruebas de
archivos/perfiles TEMP y conservación de entradas; los gates finales se registran
en BITACORA. No ejecuta `mcp add` ni el cliente sobre perfiles reales. El binario
instalado sólo aporta evidencia de versión/ayuda; todavía falta el piloto del host
que cargue esa referencia y reciba avisos. No confundir prueba del archivo/UI con
aceptación del producto comercial o de todas sus versiones.
No se ha demostrado suscripción a recursos ni despertar por notificaciones MCP
en este CLI. La ayuda stream-json tampoco prueba esa integración.

Registrar la versión realmente usada, fecha, commit de Hub/adaptador y documentación oficial consultada al configurar cada cliente. No copiar tokens, variables de entorno completas ni prompts privados.

El adaptador usa Node 24, MCP SDK v1, stdin/stdout para JSON-RPC y stderr para diagnóstico. Cada proceso simultáneo necesita un nombre de agente distinto; [ADR-021](../SESSIONS.md) rechaza colisiones, permite reintentos de la misma instancia y conserva checkpoint al rotar la generación tras desconexión. Un agente inactivo no se despierta automáticamente: registrar cuándo la persona tuvo que pedir una consulta del inbox (ADR-006).

Guías generales: [README](../../README.md), [operación](../OPERATIONS.md), [protocolo de aceptación](../acceptance/pilot.md), [recuperación](../RECOVERY.md).

Evidencia automatizada disponible: `e2e/mcp-scenario.spec.ts` ejecuta dos procesos de adaptador por stdio, mensajes dirigidos, ACK/reinicio, cancelación, locks y recuperación tras retención. Debe registrarse como evidencia técnica, separada de los resultados humanos.
