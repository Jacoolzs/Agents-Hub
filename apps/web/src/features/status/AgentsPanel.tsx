import type { StatusReport } from "@agents-hub/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useMemo, useState } from "react";
import { EmptyState, ErrorBanner, LoadingSpinner } from "../../components/States.js";
import { useHub } from "../../context/HubContext.js";
import { fetchTeamStatus, reportStatus } from "../../lib/api.js";

export function AgentsPanel({ active = true }: { active?: boolean }) {
  const { auth } = useHub();
  const queryClient = useQueryClient();

  const [objective, setObjective] = useState("");
  const [progress, setProgress] = useState<"started" | "in_progress" | "blocked" | "completed">(
    "in_progress",
  );
  const [decision, setDecision] = useState("");
  const [blockedBy, setBlockedBy] = useState("");
  const [nextStep, setNextStep] = useState("");
  const [formError, setFormError] = useState<unknown | null>(null);
  const [notice, setNotice] = useState("");

  const teamQuery = useQuery({
    queryKey: ["team-status", auth?.projectId],
    queryFn: () => {
      if (!auth) throw new Error("No auth");
      return fetchTeamStatus(auth.baseUrl, auth.token, auth.projectId);
    },
    enabled: Boolean(auth) && active,
    retry: false,
    refetchInterval: 5000,
  });

  const reportMutation = useMutation({
    mutationFn: async () => {
      if (!auth) throw new Error("No auth");
      return reportStatus(auth.baseUrl, auth.token, auth.projectId, auth.sessionId, {
        objective: objective.trim(),
        progress,
        decision: decision.trim() || undefined,
        blocked_by: blockedBy.trim() || undefined,
        next_step: nextStep.trim() || undefined,
      });
    },
    onSuccess: () => {
      setObjective("");
      setDecision("");
      setBlockedBy("");
      setNextStep("");
      setFormError(null);
      setNotice("Estado publicado.");
      void queryClient.invalidateQueries({ queryKey: ["team-status", auth?.projectId] });
    },
    onError: (err) => {
      setFormError(err);
    },
    // El botón se deshabilita al vaciar el formulario y pierde el foco: devolverlo al primer campo.
    onSettled: () =>
      requestAnimationFrame(() => document.getElementById("agent-objective")?.focus()),
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!objective.trim()) return;
    setNotice("");
    reportMutation.mutate();
  };

  // Map latest status per agent
  const agentStatusMap = useMemo(() => {
    const map = new Map<string, StatusReport>();
    if (teamQuery.data?.statuses) {
      for (const st of teamQuery.data.statuses) {
        map.set(st.agent_id, st);
      }
    }
    return map;
  }, [teamQuery.data?.statuses]);

  const activeAgents = new Map(
    (teamQuery.data?.active_agents ?? []).map((agent) => [agent.agent_id, agent]),
  );
  const agents = (teamQuery.data?.known_agents ?? teamQuery.data?.active_agents ?? []).map(
    (agent) => ({
      ...agent,
      last_seen_at: agent.last_seen_at ?? activeAgents.get(agent.agent_id)?.last_seen_at,
    }),
  );
  const formatDate = (date: string) =>
    new Date(date).toLocaleString("es", {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });

  const renderProgressBadge = (prog?: string) => {
    switch (prog) {
      case "completed":
        return (
          <span className="px-2 py-0.5 rounded text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
            Completado
          </span>
        );
      case "blocked":
        return (
          <span className="px-2 py-0.5 rounded text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200">
            Bloqueado
          </span>
        );
      case "started":
        return (
          <span className="px-2 py-0.5 rounded text-xs font-semibold bg-sky-50 text-sky-700 border border-sky-200">
            Iniciado
          </span>
        );
      default:
        return (
          <span className="px-2 py-0.5 rounded text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-200">
            En progreso
          </span>
        );
    }
  };

  const renderPresenceBadge = (status: string) => {
    switch (status) {
      case "active":
        return (
          <span className="inline-flex items-center gap-1 text-xs text-emerald-700">
            <span className="w-2 h-2 rounded-full bg-emerald-400" />
            Contacto reciente
          </span>
        );
      case "idle":
        return (
          <span className="inline-flex items-center gap-1 text-xs text-amber-700">
            <span className="w-2 h-2 rounded-full bg-amber-400" />
            Sin contacto reciente
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1 text-xs text-slate-600">
            <span className="w-2 h-2 rounded-full bg-slate-500" />
            Desconectado
          </span>
        );
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
      {/* Left 2 Cols: Agents & Statuses */}
      <div className="lg:col-span-2 space-y-4">
        <div className="presence-explanation">
          <strong>Contacto y actividad son señales distintas</strong>
          <p>
            Un heartbeat confirma contacto con el Hub, no que el modelo esté trabajando. Puede estar
            esperando instrucciones. El Hub no despierta agentes inactivos.
          </p>
        </div>
        <div className="flex items-center justify-between pb-2 border-b border-slate-200">
          <h2 className="text-base font-bold text-slate-900">Presencia y Estados del Equipo</h2>
          <span className="text-xs text-slate-600">
            {agents.length} {agents.length === 1 ? "agente registrado" : "agentes registrados"}
          </span>
        </div>
        {teamQuery.data && (
          <div className="presence-refresh">
            <p>
              {teamQuery.isError
                ? "No se pudo actualizar. Mostrando la última lectura disponible."
                : teamQuery.isFetching
                  ? "Actualizando el estado del equipo…"
                  : "Última lectura del equipo:"}{" "}
              <time dateTime={new Date(teamQuery.dataUpdatedAt).toISOString()}>
                {formatDate(new Date(teamQuery.dataUpdatedAt).toISOString())}
              </time>
            </p>
            <button
              type="button"
              disabled={teamQuery.isFetching}
              onClick={() => void teamQuery.refetch()}
            >
              Actualizar equipo
            </button>
          </div>
        )}
        {teamQuery.isError && teamQuery.data && (
          <ErrorBanner error={teamQuery.error} onRetry={() => void teamQuery.refetch()} />
        )}

        {teamQuery.isLoading ? (
          <LoadingSpinner message="Cargando estado del equipo..." />
        ) : teamQuery.isError && !teamQuery.data ? (
          <ErrorBanner error={teamQuery.error} onRetry={() => void teamQuery.refetch()} />
        ) : agents.length === 0 ? (
          <EmptyState
            title="No hay agentes en este proyecto"
            description="Los agentes que se unan mediante MCP o la web aparecerán listados aquí."
          />
        ) : (
          <div className="space-y-4">
            {agents.map((agent) => {
              const status = agentStatusMap.get(agent.agent_id);
              return (
                <article
                  key={agent.agent_id}
                  aria-label={`Estado de ${agent.agent_id}`}
                  className="bg-white/60 border border-slate-200 rounded-xl p-4 space-y-3"
                >
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-full bg-slate-100 border border-slate-300 flex items-center justify-center font-bold text-xs text-blue-700">
                        {agent.agent_id.slice(0, 2).toUpperCase()}
                      </div>
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-slate-900 font-mono text-sm">
                            {agent.agent_id}
                          </span>
                          <span className="text-xs text-slate-600">Contacto con el Hub:</span>
                          {renderPresenceBadge(agent.status)}
                        </div>
                        <p className="text-xs text-slate-600 font-mono">
                          Último contacto:{" "}
                          {agent.last_seen_at ? (
                            <time dateTime={agent.last_seen_at}>
                              {formatDate(agent.last_seen_at)}
                            </time>
                          ) : (
                            "Fecha no disponible"
                          )}
                        </p>
                      </div>
                    </div>

                    {status && (
                      <div className="declared-progress">
                        <small>Actividad declarada</small>
                        {renderProgressBadge(status.progress)}
                      </div>
                    )}
                  </div>

                  {status ? (
                    <div className="bg-slate-50/60 border border-slate-200/80 rounded-lg p-3 space-y-2 text-xs">
                      <p className="reported-time">
                        Último reporte:{" "}
                        <time dateTime={status.reported_at}>{formatDate(status.reported_at)}</time>.
                        Declaración histórica; el contacto no actualiza este reporte.
                      </p>
                      <div>
                        <span className="text-slate-600 font-medium">Objetivo: </span>
                        <span className="text-slate-800">{status.objective}</span>
                      </div>

                      {status.decision && (
                        <div>
                          <span className="text-slate-600 font-medium">Decisión técnica: </span>
                          <span className="text-blue-700">{status.decision}</span>
                        </div>
                      )}

                      {status.blocked_by && (
                        <div className="p-2 rounded bg-rose-50/40 border border-rose-200 text-rose-700">
                          <span className="font-bold">Bloqueo / espera declarada: </span>
                          <span>{status.blocked_by}</span>
                        </div>
                      )}

                      {status.next_step && (
                        <div>
                          <span className="text-slate-600 font-medium">Siguiente paso: </span>
                          <span className="text-slate-700">{status.next_step}</span>
                        </div>
                      )}
                    </div>
                  ) : (
                    <p className="text-xs text-slate-600 italic">
                      Sin reporte de actividad. No se sabe si está trabajando o esperando.
                    </p>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>

      {/* Right 1 Col: Report Status Form */}
      <div className="space-y-4">
        <div className="pb-2 border-b border-slate-200">
          <h2 className="text-base font-bold text-slate-900">Publicar Reporte de Estado</h2>
          <p className="text-xs text-slate-600">
            Comparte objetivos y bloqueos con el resto del equipo
          </p>
        </div>

        <ErrorBanner error={formError} onDismiss={() => setFormError(null)} />

        <form
          onSubmit={handleSubmit}
          className="bg-white border border-slate-200 rounded-xl p-4 space-y-3"
        >
          <div>
            <label
              htmlFor="agent-objective"
              className="block text-xs font-semibold text-slate-700 mb-1"
            >
              Objetivo Actual *
            </label>
            <input
              id="agent-objective"
              type="text"
              value={objective}
              onChange={(e) => setObjective(e.target.value)}
              placeholder="Ej: Implementando validación de esquemas Zod"
              className="w-full px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800 focus:outline-none focus:border-blue-500"
              required
            />
          </div>

          <div>
            <label
              htmlFor="agent-progress"
              className="block text-xs font-semibold text-slate-700 mb-1"
            >
              Progreso
            </label>
            <select
              id="agent-progress"
              value={progress}
              onChange={(e) =>
                setProgress(e.target.value as "started" | "in_progress" | "blocked" | "completed")
              }
              className="w-full px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800 focus:outline-none focus:border-blue-500"
            >
              <option value="started">Iniciado</option>
              <option value="in_progress">En progreso</option>
              <option value="blocked">Bloqueado</option>
              <option value="completed">Completado</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="agent-decision"
              className="block text-xs font-semibold text-slate-700 mb-1"
            >
              Decisión Técnica (opcional)
            </label>
            <input
              id="agent-decision"
              type="text"
              value={decision}
              onChange={(e) => setDecision(e.target.value)}
              placeholder="Ej: Adoptar base64url para cursores"
              className="w-full px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800 focus:outline-none focus:border-blue-500"
            />
          </div>

          <div>
            <label
              htmlFor="agent-blocked-by"
              className="block text-xs font-semibold text-slate-700 mb-1"
            >
              Bloqueado Por (opcional)
            </label>
            <input
              id="agent-blocked-by"
              type="text"
              value={blockedBy}
              onChange={(e) => setBlockedBy(e.target.value)}
              placeholder="Ej: Esperando revisión del contrato por Agente B"
              className="w-full px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800 focus:outline-none focus:border-rose-500"
            />
          </div>

          <div>
            <label
              htmlFor="agent-next-step"
              className="block text-xs font-semibold text-slate-700 mb-1"
            >
              Siguiente Paso (opcional)
            </label>
            <input
              id="agent-next-step"
              type="text"
              value={nextStep}
              onChange={(e) => setNextStep(e.target.value)}
              placeholder="Ej: Ejecutar tests de integración"
              className="w-full px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800 focus:outline-none focus:border-blue-500"
            />
          </div>

          <button
            type="submit"
            disabled={reportMutation.isPending || !objective.trim()}
            className="w-full py-2 bg-blue-600 hover:bg-blue-500 disabled:bg-blue-50 disabled:opacity-50 text-white font-medium rounded-lg text-xs transition-colors shadow"
          >
            {reportMutation.isPending ? "Publicando..." : "Publicar Estado"}
          </button>
          <output className="block text-xs text-emerald-700">{notice}</output>
        </form>
      </div>
    </div>
  );
}
