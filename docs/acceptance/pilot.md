# Protocolo de aceptación humana — fase 7

Estado: aceptación completa de fase7 pendiente; ensayo local con dos productos aprobado el2026-10-17. Responsable de aceptación humana: anfitrión y amigo. Usar dos personas, redes distintas y productos de agente diferentes. Si falta alguna condición, declarar resultado parcial de la fase.

## Verificación Playwright del mismo checkout — 2026-10-17

Suite completa aprobada en Windows/Chromium con el mismo paquete portable, dos trabajadores y cero omisiones: **26 PASS, 0 FAIL, 0 skips en 172,618 segundos**. Informes privados en data/playwright-full/final-report/index.html. Las corridas previas22/26,24/26, dirigida2/3 y posterior25/26 permanecen en la evidencia.

El diagnóstico dirigido pasó54.6s. Instalación35.9s; la relectura de6030archivos para verificar hashes consumió27.7s, después de copiar hasta el segundo7.3. Otro intento agotó el timeout independiente60s del instalador incluso con más tiempo global. La variación de latencia no tiene causa de SO demostrada.

Por instrucción del usuario se amplió sólo el presupuesto del fixture portable a180s global/120s instalador. Conserva integridad, recuperación, persistencia, reubicación y cierre; los límites readiness10s/poll5s/inventario60s siguen iguales. Import espera HTTP preview antes de foco5s, con test60s. Asistente global30→60s tras agotar30s al final del recorrido en corrida25/26 previa; aserciones intactas. Sin cambios productivos ni mejora de velocidad acreditada; no equivale a pasar con60s anteriores.

[Resultados sanitizados y diagnóstico](../evidence/playwright-2026-10-17.json). Este pase automatizado no completa la aceptación humana de fase7. Siguen piloto gráfico/personas-redes/Linux y operación.

## Reensayo local aprobado — 2026-10-17

Antigravity CLI1.4.0 y Codex CLI0.163.0, Windows/Node24.12.0, un operador, Hub
loopback desechable sobre58aecd2. Se completaron cinco mensajes: preparación de
agy, conflicto confirmado por Codex, liberación de agy, finalización de Codex y
ACK de agy. Respuestas dirigidas y checkpoints comprobados en Hub; ambos reportes
completed. Dos locks adquiridos/liberados, uno por agente, y cero locks al final.
Único error de herramienta: LOCK_CONFLICT deliberado.

Después del cierre observado de la sesión anterior, Codex reconectó con nuevo
session_id y checkpoint16; consumió eventos de presencia/estado sin repetir los
mensajes ya confirmados y avanzó a22. agy cerró por EOF; Codex mantuvo su sesión
hasta vencer el lease90s configurado para el ensayo. Se esperó esa expiración
antes de rejoin y al cerrar, sin forzar cambios de presencia. Finalmente se
comprobaron puerto del Hub cerrado, procesos MCP ausentes y credenciales propias
retiradas del vault.

Se corrigió el ensayo mediante supervisor420s por tiempo transcurrido, ejemplos de
argumentos válidos y registro MCP sintético acotado. No se modificaron Hub/MCP de
producción, dependencias, timeouts de suites o perfiles globales. No hubo errores
de argumentos en este recorrido. No equivale a demostrar fiabilidad universal.

[Evidencia completa](../evidence/local-client-pilot-2026-10-17-retest.json).
Quedan fuera: dos personas/redes, Linux, instalación/importador gráficos,
revocación/replay offline completos y activación automática del modelo. No hubo
resources/subscribe en la traza; los turnos fueron iniciados por el supervisor.
El ensayo anterior sigue abajo como historia, no como fallo vigente del recorrido.

## Ejecución local anterior, parcial — 2026-10-17

Parcial: un operador en Windows ejecutó Antigravity CLI1.4.0 y Codex CLI0.163.0
contra un Hub desechable sobre58aecd2. Ambos cargaron referencias privadas nativas,
se unieron y enviaron mensajes; Codex recibió el broadcast de agy y respondió en
privado. El lock de agy rechazó el claim de Codex con LOCK_CONFLICT y luego fue
liberado por agy. Se observaron ACK y cero locks al cierre.

El recorrido completo no pasa: Codex agotó ocho reintentos de espera antes de
AGY_RELEASED; agy publicó la liberación unos segundos después y terminó por timeout
esperando CODEX_DONE. No existen CODEX_DONE/AGY_ACK. La continuación encontró una
instancia de Codex aún vigente y luego credencial revocada por el cierre. No se
atribuye ese estado residual a producción sin reproducirlo fuera del proxy.

Fricción: headless requiere permisos MCP explícitos en ambos productos; exit0
puede acompañar denegación o respuesta parcial. agy produjo llamadas inválidas
intermedias antes de corregirse; la traza no capturó sus argumentos/errores completos.
No se observaron suscripciones a recursos ni despertar del LLM. Se usaron prompts
explícitos, no intervención manual para transportar los mensajes.

[Evidencia](../evidence/local-client-pilot-2026-10-17.json) y
[configuración/límites de clientes](../compatibility/clients.md).
Pendientes: reintentar con plazo de espera por tiempo transcurrido, diagnóstico
acotado de llamadas y cierre de stdio; después instalación/importación gráfica,
revocación/replay completos y dos personas/redes. Ningún perfil global modificado.

## Preparación

Registrar fecha, commit del Hub/adaptador, productos/versiones/SO en [clientes](../compatibility/clients.md). Arrancar desde clones propios siguiendo [README](../../README.md) y [operación](../OPERATIONS.md). Usar un proyecto de prueba, tokens personales e invitación. No exponer la base real ni copiar secretos en evidencias. Cada instancia debe usar nombre distinto.

| Paso | Acción y resultado esperado | Evidencia a registrar |
|---|---|---|
| 1 | Anfitrión inicia Hub/túnel; amigo instala y compila adaptador sin editar código/SQLite | Tiempo, errores y ayuda necesaria |
| 2 | Identidades propias; anfitrión invita; amigo acepta y ambos conectan | Roles y nombres, sin tokens ni URL con tickets |
| 3 | Dividir una tarea pequeña: uno acuerda contrato, otro implementa consumidor | Objetivo y criterio de aceptación compartidos |
| 4 | Publicar estado, reclamar ruta; segundo agente intenta ruta hija | Conflicto y propietario/TTL visibles; ninguna edición concurrente intencional |
| 5 | Enviar mensaje dirigido, consultar inbox, responder y confirmar después de consumir | Mensaje recibido una vez y checkpoint; necesidad de intervención humana |
| 6 | Completar trabajo, publicar resumen/pruebas, liberar lock | Resultado revisado por las personas |
| 7 | Detener un adaptador, enviar mensaje, reiniciarlo con el mismo nombre y leer | Mensaje offline recuperado; páginas confirmadas no reejecutadas |
| 8 | Revocar token de prueba; comprobar HTTP/WS y reiniciar MCP | Acceso rechazado; plazos de revocación conforme a operación |
| 9 | Probar token vencido, red interrumpida y lock vencido | Error accionable; recuperar acceso con credencial nueva y reclamar de nuevo |
| 10 | Evaluar comodidad, interferencias y mensajes perdidos | Incidencias reproducibles y clasificación |

No borrar datos reales para provocar retención. El caso de historial vencido tiene regresiones automáticas y procedimiento en [RECOVERY](../RECOVERY.md). Una reproducción humana de ese caso debe usar una instalación desechable.

## Registro del resultado

Copiar este registro por sesión y completar hechos observados; no marcar casillas por inferencia.

```text
Fecha / commit / participantes:
Productos y versiones / sistemas / redes:
Tiempo hasta primera conexión / ayuda requerida:
Tarea / criterio de aceptación / resultado revisado:
Mensajes dirigidos y ACK:
Conflicto / TTL / liberación:
Desconexión y replay:
Revocación / expiración:
Veces que se pidió manualmente revisar inbox:
Resultado: pendiente | parcial | aceptado | rechazado
Evidencia sanitizada:
Incidencias y siguiente paso:
```

## Incidencias y salida (7.5)

| ID | Reproducción | Tipo/severidad | Responsable | Criterio de salida | Estado/evidencia |
|---|---|---|---|---|---|
| PILOT-001 | Dos procesos, mismo usuario/nombre; cerrar uno desconectaba al otro | Error de identidad (8.5) | Desarrollo | Rechazar colisión y aislar generación/checkpoint | Corregido según [ADR-021](../SESSIONS.md); regresiones HTTP/WS y stdio, aceptación humana pendiente |

Separar errores funcionales (datos/permisos/recuperación) de fricción (configuración, comprensión, pasos manuales). Un incidente de pérdida/aislamiento se atiende antes que capacidades nuevas. Salida: dos personas/productos/redes completan pasos y revisan resultado, sin incidentes críticos abiertos. Una suite verde no cierra la fase 7.
