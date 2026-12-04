import { ApiClientError } from "./api.js";

export type ErrorKind = "session" | "permission" | "rate" | "network" | "server" | "other";

export interface ErrorInfo {
  kind: ErrorKind;
  title: string;
  hint?: string;
  /** Mensaje del Hub sin el prefijo [CODIGO] que el servidor ya incluye. */
  detail?: string;
  code?: string;
  requestId?: string;
  retryAfterSeconds?: number;
}

const stripCode = (message: string) => message.replace(/^\[[A-Z_]+\]\s*/, "");

export function describeError(error: unknown): ErrorInfo {
  if (error instanceof ApiClientError) {
    const base = {
      detail: stripCode(error.message),
      code: error.code,
      ...(error.requestId ? { requestId: error.requestId } : {}),
    };
    const { statusCode, code } = error;
    if (statusCode === 429 || code === "RATE_LIMITED") {
      const wait = error.retryAfterSeconds;
      return {
        ...base,
        kind: "rate",
        title: "Límite de peticiones alcanzado",
        hint: wait
          ? `Demasiadas peticiones enviadas al Hub. Espera ${wait} s antes de reintentar.`
          : "Demasiadas peticiones enviadas al Hub. Espera unos momentos antes de reintentar.",
        ...(wait ? { retryAfterSeconds: wait } : {}),
      };
    }
    if (statusCode === 401 || code === "UNAUTHENTICATED" || code === "SESSION_EXPIRED")
      return {
        ...base,
        kind: "session",
        title: "Tu sesión no es válida o ya venció",
        hint: "Vuelve a iniciar sesión para seguir recibiendo y enviando mensajes.",
      };
    if (statusCode === 403 || code === "FORBIDDEN")
      return {
        ...base,
        kind: "permission",
        title: "No tienes permiso para hacer esto",
        hint: "Tu rol en este proyecto no permite esta acción. Pide acceso a quien lo administra.",
      };
    if (statusCode >= 500)
      return {
        ...base,
        kind: "server",
        title: "El Hub tuvo un problema",
        hint: "Es un fallo del servidor, no de tu cuenta. Reintenta en unos instantes.",
      };
    return { ...base, kind: "other", title: base.detail };
  }
  // fetch rechaza con TypeError sin conexión; AbortSignal.timeout con TimeoutError.
  if (
    error instanceof TypeError ||
    (error instanceof Error && /^(Timeout|Abort)Error$/.test(error.name))
  )
    return {
      kind: "network",
      title: "Sin conexión con el Hub",
      hint: "No se pudo contactar con el Hub. Revisa tu red o que el Hub siga en marcha y reintenta.",
    };
  return {
    kind: "other",
    title: error instanceof Error ? error.message : "Ha ocurrido un error inesperado",
  };
}
