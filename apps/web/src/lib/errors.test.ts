import { describe, expect, it } from "vitest";
import { ApiClientError } from "./api.js";
import { describeError } from "./errors.js";

describe("describeError", () => {
  it("clasifica sesión, permisos, cuota y servidor sin duplicar el prefijo [CODIGO]", () => {
    const session = describeError(
      new ApiClientError("UNAUTHENTICATED", "[UNAUTHENTICATED] Token inválido", 401),
    );
    expect(session).toMatchObject({ kind: "session", detail: "Token inválido" });
    expect(describeError(new ApiClientError("FORBIDDEN", "Sin permiso", 403)).kind).toBe(
      "permission",
    );
    expect(describeError(new ApiClientError("INTERNAL_ERROR", "Error interno", 503)).kind).toBe(
      "server",
    );
    expect(
      describeError(new ApiClientError("LOCK_CONFLICT", "[LOCK_CONFLICT] Choque", 409)),
    ).toMatchObject({
      kind: "other",
      title: "Choque",
    });
  });

  it("incluye el tiempo de espera de Retry-After en los 429", () => {
    const rate = describeError(
      new ApiClientError("RATE_LIMITED", "Rate limit exceeded", 429, undefined, undefined, 37),
    );
    expect(rate).toMatchObject({ kind: "rate", retryAfterSeconds: 37 });
    expect(rate.hint).toContain("37 s");
    expect(
      describeError(new ApiClientError("RATE_LIMITED", "x", 429)).retryAfterSeconds,
    ).toBeUndefined();
  });

  it("distingue los fallos de red de los errores de validación locales", () => {
    expect(describeError(new TypeError("Failed to fetch")).kind).toBe("network");
    expect(describeError(new DOMException("t", "TimeoutError")).kind).toBe("network");
    expect(describeError(new Error("Selecciona un destinatario"))).toMatchObject({
      kind: "other",
      title: "Selecciona un destinatario",
    });
  });
});
