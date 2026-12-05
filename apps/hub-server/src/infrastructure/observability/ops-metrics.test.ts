import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { EventEnvelope } from "@agents-hub/shared";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../../app.js";
import { WebSocketHub } from "../../http/websocket/ws-hub.js";
import { backupIntoDirectory, manifestPath } from "../db/backup.js";
import { createDatabase } from "../db/database.js";
import { RateLimiter } from "../security/rate-limiter.js";
import { LatencyHistogram, OpsMetrics } from "./ops-metrics.js";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe("LatencyHistogram and counters", () => {
  it("approximates percentiles with fixed buckets", () => {
    const h = new LatencyHistogram();
    expect(h.summary()).toEqual({ count: 0, p50: null, p95: null, p99: null, max: null });
    for (let i = 0; i < 90; i++) h.record(0.5); // <= 1 ms
    for (let i = 0; i < 9; i++) h.record(40); // <= 50 ms
    h.record(9000); // overflow bucket reports the observed maximum
    expect(h.summary()).toEqual({ count: 100, p50: 1, p95: 50, p99: 50, max: 9000 });
    expect(h.percentile(1)).toBe(9000);
  });

  it("counts status classes and route templates, rate limits, slow consumers and failures", () => {
    const db = createDatabase(":memory:");
    cleanups.push(() => db.close());
    const ops = new OpsMetrics({ db, activeConnections: () => 3 });
    cleanups.push(() => ops.close());
    ops.recordRequest("GET", "/v1/projects/:projectId", 200, 3);
    ops.recordRequest("GET", "/v1/projects/:projectId", 404, 4);
    ops.recordRequest("POST", "/v1/x", 500, 5);
    ops.recordRateLimited();
    ops.recordSlowConsumerClosed();
    ops.recordMaintenanceFailure();
    const s = ops.snapshot();
    expect(s.requests.total).toBe(3);
    expect(s.requests.by_status_class).toMatchObject({ "2xx": 1, "4xx": 1, "5xx": 1 });
    expect(s.requests.by_route["GET /v1/projects/:projectId"]).toMatchObject({
      "2xx": 1,
      "4xx": 1,
    });
    expect(s.rate_limited).toBe(1);
    expect(s.websockets).toEqual({ active_connections: 3, slow_consumers_closed: 1 });
    expect(s.maintenance_failures).toBe(1);
    expect(s.database).toEqual({ size_bytes: null, wal_bytes: null });
    expect(s.backup).toEqual({ last_backup_at: null, age_seconds: null });
  });

  it("counts a slow consumer closed by the WebSocket hub", () => {
    let closed = 0;
    const hub = new WebSocketHub(10, 5, () => closed++);
    const socket = {
      readyState: 1,
      bufferedAmount: 1000,
      on: () => {},
      close: () => {},
      send: () => {},
    };
    hub.register({ socket: socket as never, projectId: "p", userId: "u" });
    hub.broadcast({ project_id: "p", type: "agent.heartbeat", payload: {} } as EventEnvelope);
    expect(closed).toBe(1);
    expect(hub.getSubscriberCount()).toBe(0);
  });
});

describe("ops metrics in the Hub", () => {
  it("records 200/401/429 and keeps identities and content out of the snapshot", async () => {
    const limiter = new RateLimiter({
      ipRule: { windowMs: 60_000, max: 1000 },
      identityRule: { windowMs: 60_000, max: 4 },
    });
    const app = buildApp({ CORS_ORIGINS: "http://localhost:5173" }, undefined, limiter);
    cleanups.push(() => app.close());
    const userId = "user-sentinel-7c1";
    const agentId = "agent-sentinel-9d2";
    const body = "BODY-SENTINEL-secret-payload";
    const token = app.ctx.authService.createToken(userId, "agents-hub");
    const auth = { authorization: `Bearer ${token}` };
    const project = app.ctx.projectService.createProject("Sentinel Project Name", userId).project;
    const session = app.ctx.sessionService.joinProject(project.project_id, agentId, userId);

    expect((await app.inject({ method: "GET", url: "/health/live" })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: "/v1/projects" })).statusCode).toBe(401);
    const sent = await app.inject({
      method: "POST",
      url: `/v1/projects/${project.project_id}/messages`,
      headers: auth,
      payload: { session_id: session.session_id, body, channel: "general" },
    });
    expect(sent.statusCode).toBe(201);
    let limited = 0;
    for (let i = 0; i < 6; i++) {
      const res = await app.inject({
        method: "GET",
        url: `/v1/projects/${project.project_id}`,
        headers: auth,
      });
      if (res.statusCode === 429) limited++;
    }
    expect(limited).toBeGreaterThan(0);

    const snapshot = app.ctx.ops.snapshot();
    expect(snapshot.requests.by_status_class["2xx"]).toBeGreaterThanOrEqual(2);
    expect(snapshot.requests.by_status_class["4xx"]).toBeGreaterThanOrEqual(1 + limited);
    expect(snapshot.requests.by_route["GET /health/live"]).toMatchObject({ "2xx": 1 });
    expect(snapshot.requests.by_route["POST /v1/projects"]).toMatchObject({ "4xx": 1 });
    expect(snapshot.requests.by_route["POST /v1/projects/:projectId/messages"]).toMatchObject({
      "2xx": 1,
    });
    expect(snapshot.rate_limited).toBe(limited);
    expect(snapshot.requests.latency_ms.count).toBe(snapshot.requests.total);
    // The consumer has not read anything: one event behind, no ids exposed.
    expect(snapshot.consumer_lag).toMatchObject({ sessions: 1, sessions_over_threshold: 0 });
    expect(snapshot.consumer_lag?.max_lag_events).toBeGreaterThanOrEqual(1);

    const serialized = JSON.stringify(snapshot);
    for (const secret of [
      userId,
      agentId,
      body,
      project.project_id,
      session.session_id,
      "Sentinel Project Name",
      token,
    ])
      expect(serialized).not.toContain(secret);
  });

  it("reports database size and the age of the newest valid backup (agents-hub-* and pre-v*)", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ops-metrics-"));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, "data.sqlite");
    const db = createDatabase(file);
    cleanups.push(() => db.close());
    const app = buildApp({ DATABASE_URL: file }, db);
    cleanups.push(() => app.close());
    expect(app.ctx.ops.snapshot().backup).toEqual({ last_backup_at: null, age_seconds: null });

    const backups = path.join(dir, "backups");
    const { backup } = backupIntoDirectory(db, backups);
    // The manifest records the real creation time; age it by one hour (its hash covers the copy only).
    const manifestFile = manifestPath(backup);
    const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
    manifest.created_at = new Date(Date.now() - 3600_000).toISOString();
    fs.writeFileSync(manifestFile, JSON.stringify(manifest));
    // A copy without manifest and a foreign file must not count.
    fs.writeFileSync(path.join(backups, "pre-v1-to-v2-20990101T000000Z.sqlite"), "x");
    fs.writeFileSync(path.join(backups, "notes.txt"), "x");
    const snapshot = app.ctx.ops.snapshot();
    expect(snapshot.database.size_bytes).toBeGreaterThan(0);
    expect(snapshot.backup.age_seconds).toBeGreaterThanOrEqual(3590);
    expect(snapshot.backup.age_seconds).toBeLessThan(3700);
    expect(JSON.stringify(snapshot)).not.toContain(dir);
  });
});
