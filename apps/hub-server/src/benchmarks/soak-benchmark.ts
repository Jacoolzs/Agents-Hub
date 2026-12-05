import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { encodeCursor } from "@agents-hub/shared";
import type { WebSocket as Socket } from "ws";
import { buildApp } from "../app.js";
import { WebSocket, stats } from "./bench-utils.js";

export interface SoakConfig {
  durationSeconds: number;
  sampleSeconds: number;
  agents: number;
  dashboards: number;
  reconnectSockets: number;
  output: string;
}

const BASE_EVIDENCE = path.resolve("docs/evidence/network-benchmark.json");
const MAX_UNCONFIRMED_SECONDS = 300;

function intVar(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number) {
  const value = Number(env[name] ?? fallback);
  if (!Number.isInteger(value) || value < min || value > max)
    throw new Error(`${name} must be an integer ${min}-${max}`);
  return value;
}

export function parseSoakConfig(env: NodeJS.ProcessEnv = process.env): SoakConfig {
  const durationSeconds = intVar(env, "SOAK_DURATION_SECONDS", 60, 1, 7 * 24 * 3600);
  if (durationSeconds > MAX_UNCONFIRMED_SECONDS && env.SOAK_CONFIRM !== "1")
    throw new Error(
      `SOAK_DURATION_SECONDS=${durationSeconds} exceeds ${MAX_UNCONFIRMED_SECONDS}; set SOAK_CONFIRM=1 to confirm a long run`,
    );
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");
  const output = path.resolve(env.SOAK_OUTPUT ?? `docs/evidence/soak-${stamp}.json`);
  if (output === BASE_EVIDENCE)
    throw new Error("SOAK_OUTPUT must not be docs/evidence/network-benchmark.json");
  return {
    durationSeconds,
    sampleSeconds: intVar(env, "SOAK_SAMPLE_SECONDS", 30, 1, 3600),
    agents: intVar(env, "SOAK_AGENTS", 10, 2, 100),
    dashboards: intVar(env, "SOAK_DASHBOARDS", 3, 1, 20),
    reconnectSockets: intVar(env, "SOAK_RECONNECT_SOCKETS", 20, 2, 100),
    output,
  };
}

const mib = (bytes: number) => Number((bytes / 1024 ** 2).toFixed(2));

export async function runSoak(config: SoakConfig) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "agents-hub-soak-"));
  const database = path.join(dir, "soak.sqlite");
  const hub = buildApp({
    DATABASE_URL: database,
    NODE_ENV: "production",
    CORS_ORIGINS: "http://benchmark.local",
  });
  const sockets = new Set<Socket>();
  const errors: string[] = [];
  let errorCount = 0;
  const fail = (what: string, error: unknown) => {
    errorCount++;
    if (errors.length < 50) errors.push(`${what}: ${(error as Error).message}`);
  };
  const timings = {
    message: [] as number[],
    inbox: [] as number[],
    history: [] as number[],
    status: [] as number[],
  };
  const counters = {
    messages_sent: 0,
    acks: 0,
    history_reads: 0,
    status_reads: 0,
    ws_events_received: 0,
  };
  let running = true;

  try {
    await hub.listen({ host: "127.0.0.1", port: 0 });
    const base = `http://127.0.0.1:${(hub.server.address() as AddressInfo).port}`;
    const owner = crypto.randomUUID();
    const project = hub.ctx.projectService.createProject("Soak benchmark", owner).project
      .project_id;
    const root = `/v1/projects/${project}`;

    async function request<T>(
      token: string,
      route: string,
      method = "GET",
      body?: unknown,
    ): Promise<T> {
      const response = await fetch(`${base}${route}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "idempotency-key": crypto.randomUUID(),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw new Error(`${method} ${route.split("?")[0]}: ${response.status}`);
      return ((await response.json()) as { data: T }).data;
    }

    async function newClient(label: string, asOwner = false) {
      let user = owner;
      if (!asOwner) {
        user = crypto.randomUUID();
        hub.ctx.db
          .prepare("INSERT INTO users VALUES (?, ?, ?)")
          .run(user, label, new Date().toISOString());
        hub.ctx.db
          .prepare("INSERT INTO memberships VALUES (?, ?, ?, ?, ?)")
          .run(crypto.randomUUID(), project, user, "collaborator", new Date().toISOString());
      }
      const token = hub.ctx.authService.createToken(user, "agents-hub");
      const session = await request<{ session_id: string }>(token, `${root}/sessions`, "POST", {
        agent_id: label,
      });
      return { token, sessionId: session.session_id, label, cursor: "" };
    }
    type Client = Awaited<ReturnType<typeof newClient>>;

    /** Opens one WS with a fresh ticket; resolves once the Hub sent `connected`. */
    async function connect(client: Client, onEvent?: () => void): Promise<Socket> {
      const ticket = await request<{ ticket: string }>(client.token, `${root}/ws-ticket`, "POST", {
        session_id: client.sessionId,
      });
      return new Promise<Socket>((resolve, reject) => {
        const socket = new WebSocket(
          `${base.replace("http:", "ws:")}${root}/events?session_id=${client.sessionId}&ticket=${ticket.ticket}`,
          { origin: "http://benchmark.local", handshakeTimeout: 10000 },
        );
        sockets.add(socket);
        socket.once("close", () => sockets.delete(socket));
        socket.once("error", reject);
        socket.once("close", () => reject(new Error("closed before connected")));
        socket.on("message", (raw) => {
          const frame = JSON.parse(raw.toString());
          if (frame.type === "connected") resolve(socket);
          else if (frame.type === "event") onEvent?.();
        });
      });
    }

    // Population: agents (send + inbox/ACK + WS) and dashboards (history/status reads).
    const agents = await Promise.all(
      Array.from({ length: config.agents }, async (_, i) => {
        const client = await newClient(`agent-${i}`);
        await connect(client, () => counters.ws_events_received++);
        return client;
      }),
    );
    const dashboards = await Promise.all(
      Array.from({ length: config.dashboards }, (_, i) => newClient(`dashboard-${i}`, true)),
    );
    const startCursor = encodeCursor(hub.ctx.eventBus.getMaxSequence(project));
    for (const agent of agents) agent.cursor = startCursor;

    const timed = async (bucket: number[], work: () => Promise<unknown>, what: string) => {
      const before = performance.now();
      try {
        await work();
        bucket.push(performance.now() - before);
        return true;
      } catch (error) {
        fail(what, error);
        return false;
      }
    };

    const loops: Promise<void>[] = [];
    agents.forEach((agent, i) => {
      loops.push(
        (async () => {
          let n = 0;
          while (running) {
            const direct = n % 10 === 9;
            const ok = await timed(
              timings.message,
              () =>
                request(agent.token, `${root}/messages`, "POST", {
                  session_id: agent.sessionId,
                  body: JSON.stringify({ agent: i, n, sent: Date.now() }),
                  channel: "soak",
                  ...(direct ? { recipient_agent_ids: [`agent-${(i + 1) % config.agents}`] } : {}),
                }),
              "message",
            );
            if (ok) counters.messages_sent++;
            n++;
            if (n % 2 === 0) {
              await timed(
                timings.inbox,
                async () => {
                  const inbox = await request<{ events: unknown[]; next_cursor: string }>(
                    agent.token,
                    `${root}/inbox?session_id=${agent.sessionId}&after=${agent.cursor}&limit=100`,
                  );
                  if (inbox.events.length) {
                    await request(agent.token, `${root}/inbox/ack`, "POST", {
                      session_id: agent.sessionId,
                      cursor: inbox.next_cursor,
                    });
                    agent.cursor = inbox.next_cursor;
                    counters.acks++;
                  }
                },
                "inbox",
              );
            }
            await sleep(500 + Math.random() * 500);
          }
        })(),
      );
    });
    for (const dash of dashboards) {
      loops.push(
        (async () => {
          while (running) {
            if (
              await timed(
                timings.history,
                () =>
                  request(
                    dash.token,
                    `${root}/messages/history?session_id=${dash.sessionId}&limit=50`,
                  ),
                "history",
              )
            )
              counters.history_reads++;
            if (await timed(timings.status, () => request(dash.token, `${root}/status`), "status"))
              counters.status_reads++;
            await sleep(1000);
          }
        })(),
      );
    }

    // Scenario: N sockets drop together and reconnect together.
    async function reconnectScenario() {
      const n = config.reconnectSockets;
      const clients = await Promise.all(
        Array.from({ length: n }, (_, i) => newClient(`reconnect-${i}`)),
      );
      const baseline = hub.ctx.wsHub.getSubscriberCount();
      const first = await Promise.allSettled(clients.map((c) => connect(c)));
      for (const r of first) if (r.status === "fulfilled") r.value.terminate();
      const deadline = Date.now() + 5000;
      while (hub.ctx.wsHub.getSubscriberCount() > baseline && Date.now() < deadline)
        await sleep(50);
      const afterDrop = hub.ctx.wsHub.getSubscriberCount();
      const started = performance.now();
      const second = await Promise.allSettled(clients.map((c) => connect(c)));
      const reconnectMs = performance.now() - started;
      const peak = hub.ctx.wsHub.getSubscriberCount();
      const ok = second.filter((r) => r.status === "fulfilled");
      for (const r of ok) r.value.terminate();
      return {
        sockets: n,
        first_connect_ok: first.filter((r) => r.status === "fulfilled").length,
        subscribers_baseline: baseline,
        subscribers_after_drop: afterDrop,
        reconnect_ok: ok.length,
        reconnect_failed: n - ok.length,
        reconnect_ms: Number(reconnectMs.toFixed(1)),
        subscribers_after_reconnect: peak,
      };
    }

    // Scenario: a socket that never reads must be closed by the Hub (1 MiB buffer cap), not buffered forever.
    async function slowClientScenario() {
      const writer = agents[0] as Client;
      const slow = await newClient("slow-reader");
      const socket = await connect(slow);
      const subscribersBefore = hub.ctx.wsHub.getSubscriberCount();
      const closedBefore = hub.ctx.ops.snapshot().websockets.slow_consumers_closed;
      socket.pause();
      const rssBefore = process.memoryUsage().rss;
      const body = "x".repeat(15000);
      const limitMs = 20000;
      const started = performance.now();
      let sent = 0;
      let closed = false;
      while (!closed && sent < 3000 && performance.now() - started < limitMs) {
        await Promise.all(
          Array.from({ length: 5 }, () =>
            request(writer.token, `${root}/messages`, "POST", {
              session_id: writer.sessionId,
              body,
              channel: "soak-slow",
            }).then(
              () => sent++,
              (error) => fail("slow-scenario write", error),
            ),
          ),
        );
        closed = hub.ctx.ops.snapshot().websockets.slow_consumers_closed > closedBefore;
      }
      const rssAfter = process.memoryUsage().rss;
      socket.terminate();
      return {
        closed_by_hub: closed,
        messages_sent_until_close: sent,
        seconds_until_close: Number(((performance.now() - started) / 1000).toFixed(2)),
        subscribers_before: subscribersBefore,
        subscribers_after: hub.ctx.wsHub.getSubscriberCount(),
        rss_delta_mib: mib(rssAfter - rssBefore),
      };
    }

    const started = performance.now();
    const sampleOnce = () => {
      const snap = hub.ctx.ops.snapshot();
      const mem = process.memoryUsage();
      return {
        t_seconds: Number(((performance.now() - started) / 1000).toFixed(1)),
        rss_mib: mib(mem.rss),
        heap_used_mib: mib(mem.heapUsed),
        db_bytes: snap.database.size_bytes,
        wal_bytes: snap.database.wal_bytes,
        event_loop_delay_ms: snap.event_loop_delay_ms,
        ws_active: snap.websockets.active_connections,
        requests_total: snap.requests.total,
        request_latency_ms: snap.requests.latency_ms,
        slow_consumers_closed: snap.websockets.slow_consumers_closed,
      };
    };
    const samples = [sampleOnce()];
    const sampler = setInterval(() => samples.push(sampleOnce()), config.sampleSeconds * 1000);

    const results = await Promise.allSettled([
      sleep(config.durationSeconds * 200).then(slowClientScenario),
      sleep(config.durationSeconds * 600).then(reconnectScenario),
    ]);
    await sleep(Math.max(0, started + config.durationSeconds * 1000 - performance.now()));
    running = false;
    await Promise.all(loops);
    clearInterval(sampler);
    samples.push(sampleOnce());
    const [slow, reconnect] = results.map((r) =>
      r.status === "fulfilled" ? r.value : { error: (r.reason as Error).message },
    ) as [
      Awaited<ReturnType<typeof slowClientScenario>> | { error: string },
      Awaited<ReturnType<typeof reconnectScenario>> | { error: string },
    ];

    const first = samples[0] as (typeof samples)[number];
    const last = samples[samples.length - 1] as (typeof samples)[number];
    const max = (pick: (s: (typeof samples)[number]) => number | null) =>
      Math.max(...samples.map((s) => pick(s) ?? 0));
    const checks = {
      no_request_errors: errorCount === 0,
      slow_client_closed_by_hub: "closed_by_hub" in slow && slow.closed_by_hub,
      reconnect_all_ok: "reconnect_failed" in reconnect && reconnect.reconnect_failed === 0,
    };
    const report = {
      date: new Date().toISOString(),
      node: process.version,
      platform: process.platform,
      cpu: os.cpus()[0]?.model,
      ram_gib: Number((os.totalmem() / 1024 ** 3).toFixed(1)),
      database: "SQLite on disk, WAL, temporary",
      config: {
        duration_seconds: config.durationSeconds,
        sample_seconds: config.sampleSeconds,
        agents: config.agents,
        dashboards: config.dashboards,
        reconnect_sockets: config.reconnectSockets,
      },
      elapsed_seconds: Number(((performance.now() - started) / 1000).toFixed(2)),
      counters: { ...counters, errors: errorCount },
      latency: {
        message: stats(timings.message),
        inbox: stats(timings.inbox),
        history: stats(timings.history),
        status: stats(timings.status),
      },
      scenarios: { slow_client: slow, reconnect },
      summary: {
        rss_mib: { first: first.rss_mib, last: last.rss_mib, max: max((s) => s.rss_mib) },
        heap_used_mib: {
          first: first.heap_used_mib,
          last: last.heap_used_mib,
          max: max((s) => s.heap_used_mib),
        },
        db_bytes_last: last.db_bytes,
        wal_bytes_max: max((s) => s.wal_bytes),
        event_loop_p99_ms_max: max((s) => s.event_loop_delay_ms.p99),
        event_loop_max_ms: max((s) => s.event_loop_delay_ms.max),
      },
      checks,
      errors,
      samples,
    };
    mkdirSync(path.dirname(config.output), { recursive: true });
    writeFileSync(
      config.output,
      `${JSON.stringify(report, null, 2)}
`,
    );
    // Only functional invariants fail the run; resource thresholds are a pilot decision (PHASE_11_PLAN, C).
    if (Object.values(checks).some((ok) => !ok))
      throw new Error(`Soak checks failed; inspect ${config.output}`);
    return report;
  } finally {
    running = false;
    for (const socket of sockets) socket.terminate();
    await hub.close();
    hub.ctx.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const report = await runSoak(parseSoakConfig());
    console.log(JSON.stringify({ ...report, samples: report.samples.length }, null, 2));
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
