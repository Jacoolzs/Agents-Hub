import type React from "react";
import { useEffect, useState } from "react";
import { useHub } from "../context/HubContext.js";
import { ApiClientError } from "../lib/api.js";
import { stashDraft } from "../lib/draft.js";
import { describeError } from "../lib/errors.js";

export function LoadingSpinner({ message = "Cargando..." }: { message?: string }) {
  return (
    <output className="flex flex-col items-center justify-center p-8 space-y-3 text-slate-600">
      <div
        aria-hidden="true"
        className="w-8 h-8 border-2 border-blue-500 border-t-transparent rounded-full animate-spin"
      />
      <span className="text-sm">{message}</span>
    </output>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center p-8 text-center border border-dashed border-slate-200 rounded-lg bg-white/30">
      <h2 className="text-base font-semibold text-slate-700">{title}</h2>
      <p className="mt-1 text-sm text-slate-600 max-w-sm">{description}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

/** Segundos que faltan para poder reintentar tras un 429 con Retry-After (0 si no aplica). */
export function useRetryAfter(error: unknown): number {
  const total = error instanceof ApiClientError ? (error.retryAfterSeconds ?? 0) : 0;
  const [remaining, setRemaining] = useState(total);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reinicia la cuenta con cada error nuevo
  useEffect(() => {
    setRemaining(total);
    if (total <= 0) return;
    const end = Date.now() + total * 1000;
    const timer = setInterval(() => {
      const left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
      setRemaining(left);
      if (left === 0) clearInterval(timer);
    }, 500);
    return () => clearInterval(timer);
  }, [error, total]);
  return remaining;
}

export function ErrorBanner({
  error,
  onDismiss,
  onRetry,
}: {
  error: unknown;
  onDismiss?: () => void;
  onRetry?: (() => void) | undefined;
}) {
  const { auth } = useHub();
  const remaining = useRetryAfter(error);
  if (!error) return null;

  const info = describeError(error);
  const soft = info.kind === "rate" || info.kind === "network";
  const canRetry = onRetry && info.kind !== "session" && info.kind !== "permission";
  const reconnect = info.kind === "session" && auth;
  const detail =
    info.detail && info.kind !== "rate" && info.kind !== "other" && info.detail !== info.title
      ? info.detail
      : undefined;

  return (
    <div
      role="alert"
      data-error-kind={info.kind}
      className={`p-4 rounded-lg border text-sm flex items-start justify-between ${
        soft
          ? "bg-amber-50/40 border-amber-200 text-amber-700"
          : "bg-rose-50/40 border-rose-200 text-rose-700"
      }`}
    >
      <div className="space-y-1">
        <div className="font-semibold flex items-center gap-2 flex-wrap">
          {info.code && (
            <span className="px-1.5 py-0.5 rounded text-xs bg-white/60 font-mono">{info.code}</span>
          )}
          <span>{info.title}</span>
        </div>
        {info.hint && <p className="text-xs">{info.hint}</p>}
        {detail && <p className="text-xs">{detail}</p>}
        {info.requestId && (
          <p className="text-xs text-slate-600 font-mono">Req ID: {info.requestId}</p>
        )}
        {(canRetry || reconnect) && (
          <div className="flex flex-wrap gap-2 pt-1">
            {canRetry && (
              <button
                type="button"
                disabled={remaining > 0}
                onClick={onRetry}
                className="px-3 py-2 rounded-lg border border-current text-xs font-medium disabled:opacity-60"
              >
                {remaining > 0 ? `Reintentar en ${remaining} s` : "Reintentar"}
              </button>
            )}
            {reconnect && (
              <button
                type="button"
                onClick={() => {
                  const body = document.getElementById("message-body");
                  if (body instanceof HTMLTextAreaElement) stashDraft(auth.projectId, body.value);
                  window.location.reload();
                }}
                className="px-3 py-2 rounded-lg border border-current text-xs font-medium"
              >
                {auth.browserUser ? "Volver a iniciar sesión" : "Volver a conectar"}
              </button>
            )}
          </div>
        )}
      </div>
      {onDismiss && (
        <button
          type="button"
          aria-label="Cerrar aviso de error"
          onClick={onDismiss}
          className="min-w-[44px] text-slate-600 hover:text-slate-800 text-sm ml-4 font-bold"
        >
          ✕
        </button>
      )}
    </div>
  );
}
