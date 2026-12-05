import fs from "node:fs";
import path from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import type { DatabaseSync } from "node:sqlite";
import { readManifest } from "../db/backup.js";

/** Upper bounds in ms; one extra overflow bucket. Fixed, so recording is O(log-free) and O(1). */
const LATENCY_BOUNDS_MS = [1, 2, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000];
type StatusClass = "2xx" | "3xx" | "4xx" | "5xx" | "other";
// Route templates are bounded by the code; the cap only protects against surprises.
const MAX_ROUTE_KEYS = 200;
// Sessions whose checkpoint trails the project sequence by more than this are counted as lagging.
export const CONSUMER_LAG_THRESHOLD = 100;
const BACKUP_NAME = /^(?:agents-hub-\d{8}T\d{6}Z(?:-\d+)?|pre-v\d+-to-v\d+-\d{8}T\d{6}Z)\.sqlite$/;

export class LatencyHistogram {
  private counts = new Array<number>(LATENCY_BOUNDS_MS.length + 1).fill(0);
  private total = 0;
  private max = 0;

  record(ms: number): void {
    let i = 0;
    while (i < LATENCY_BOUNDS_MS.length && ms > (LATENCY_BOUNDS_MS[i] as number)) i++;
    this.counts[i] = (this.counts[i] as number) + 1;
    this.total++;
    if (ms > this.max) this.max = ms;
  }

  /** Approximate: upper bound of the bucket holding the quantile (observed max for the overflow bucket). */
  percentile(q: number): number | null {
    if (this.total === 0) return null;
    const target = Math.ceil(q * this.total);
    let seen = 0;
    for (let i = 0; i < this.counts.length; i++) {
      seen += this.counts[i] as number;
      if (seen >= target)
        return i < LATENCY_BOUNDS_MS.length ? (LATENCY_BOUNDS_MS[i] as number) : this.max;
    }
    return this.max;
  }

  summary() {
    return {
      count: this.total,
      p50: this.percentile(0.5),
      p95: this.percentile(0.95),
      p99: this.percentile(0.99),
      max: this.total ? Math.round(this.max * 100) / 100 : null,
    };
  }
}

export interface OpsMetricsOptions {
  db: DatabaseSync;
  /** Database file path; ":memory:" or undefined disables file sizes and backup age. */
  databasePath?: string | undefined;
  activeConnections: () => number;
  now?: () => number;
}

/** In-memory, administrator-only counters. Never holds identities, project names or content. */
export class OpsMetrics {
  private startedAt: number;
  private latency = new LatencyHistogram();
  private byClass: Record<StatusClass, number> = {
    "2xx": 0,
    "3xx": 0,
    "4xx": 0,
    "5xx": 0,
    other: 0,
  };
  private byRoute = new Map<string, Record<StatusClass, number>>();
  private rateLimited = 0;
  private slowConsumersClosed = 0;
  private maintenanceFailures = 0;
  private loopDelay = monitorEventLoopDelay({ resolution: 20 });

  constructor(private options: OpsMetricsOptions) {
    this.startedAt = (options.now ?? Date.now)();
    this.loopDelay.enable();
  }

  recordRequest(method: string, route: string, status: number, elapsedMs: number): void {
    const cls: StatusClass =
      status >= 200 && status < 600 ? (`${Math.floor(status / 100)}xx` as StatusClass) : "other";
    this.byClass[cls]++;
    const key = `${method} ${route}`;
    let entry = this.byRoute.get(key);
    if (!entry) {
      if (this.byRoute.size >= MAX_ROUTE_KEYS) {
        entry = this.byRoute.get("other") ?? this.newRouteEntry("other");
      } else entry = this.newRouteEntry(key);
    }
    entry[cls]++;
    this.latency.record(elapsedMs);
  }

  private newRouteEntry(key: string) {
    const entry: Record<StatusClass, number> = { "2xx": 0, "3xx": 0, "4xx": 0, "5xx": 0, other: 0 };
    this.byRoute.set(key, entry);
    return entry;
  }

  recordRateLimited(): void {
    this.rateLimited++;
  }
  recordSlowConsumerClosed(): void {
    this.slowConsumersClosed++;
  }
  recordMaintenanceFailure(): void {
    this.maintenanceFailures++;
  }

  /** Stops the event-loop sampler; safe to call repeatedly. */
  close(): void {
    this.loopDelay.disable();
  }

  snapshot() {
    const now = (this.options.now ?? Date.now)();
    const ms = (ns: number) => Math.round((ns / 1e6) * 100) / 100;
    const hasLoop = this.loopDelay.count > 0;
    return {
      generated_at: new Date(now).toISOString(),
      uptime_seconds: Math.floor((now - this.startedAt) / 1000),
      requests: {
        total: Object.values(this.byClass).reduce((a, b) => a + b, 0),
        by_status_class: { ...this.byClass },
        by_route: Object.fromEntries([...this.byRoute].map(([k, v]) => [k, { ...v }])),
        latency_ms: this.latency.summary(),
      },
      rate_limited: this.rateLimited,
      websockets: {
        active_connections: this.options.activeConnections(),
        slow_consumers_closed: this.slowConsumersClosed,
      },
      maintenance_failures: this.maintenanceFailures,
      event_loop_delay_ms: {
        p50: hasLoop ? ms(this.loopDelay.percentile(50)) : null,
        p99: hasLoop ? ms(this.loopDelay.percentile(99)) : null,
        max: hasLoop ? ms(this.loopDelay.max) : null,
      },
      database: this.databaseFiles(),
      backup: this.lastBackup(now),
      consumer_lag: this.consumerLag(),
    };
  }

  private file() {
    const p = this.options.databasePath;
    return p && p !== ":memory:" ? path.resolve(p) : undefined;
  }

  private databaseFiles() {
    const file = this.file();
    const size = (f: string) => {
      try {
        return fs.statSync(f).size;
      } catch {
        return null;
      }
    };
    return file
      ? { size_bytes: size(file), wal_bytes: size(`${file}-wal`) }
      : { size_bytes: null, wal_bytes: null };
  }

  /** Newest valid manifest in `<db dir>/backups` (agents-hub-* and pre-v* copies). Size is checked, the hash is not. */
  private lastBackup(now: number) {
    const file = this.file();
    let newest: number | null = null;
    if (file) {
      const dir = path.join(path.dirname(file), "backups");
      try {
        for (const name of fs.readdirSync(dir)) {
          if (!BACKUP_NAME.test(name)) continue;
          try {
            const full = path.join(dir, name);
            const manifest = readManifest(full);
            const created = manifest ? Date.parse(manifest.created_at) : Number.NaN;
            if (
              manifest &&
              !Number.isNaN(created) &&
              fs.statSync(full).size === manifest.size_bytes
            )
              newest = Math.max(newest ?? 0, created);
          } catch {
            // Malformed manifest or unreadable copy: not counted as a valid backup.
          }
        }
      } catch {
        // No backups directory yet.
      }
    }
    return {
      last_backup_at: newest === null ? null : new Date(newest).toISOString(),
      age_seconds: newest === null ? null : Math.max(0, Math.floor((now - newest) / 1000)),
    };
  }

  /** Aggregate only: how far non-disconnected sessions trail their project's event sequence. */
  private consumerLag() {
    try {
      const row = this.options.db
        .prepare(
          `SELECT COUNT(*) AS sessions,
                  COALESCE(MAX(MAX(ps.sequence - s.last_sequence, 0)), 0) AS max_lag,
                  COALESCE(SUM(CASE WHEN ps.sequence - s.last_sequence > ? THEN 1 ELSE 0 END), 0) AS over
           FROM agent_sessions s JOIN project_sequences ps ON ps.project_id = s.project_id
           WHERE s.status <> 'disconnected'`,
        )
        .get(CONSUMER_LAG_THRESHOLD) as { sessions: number; max_lag: number; over: number };
      return {
        sessions: row.sessions,
        max_lag_events: row.max_lag,
        sessions_over_threshold: row.over,
        threshold_events: CONSUMER_LAG_THRESHOLD,
      };
    } catch {
      return null; // database closed or schema unavailable
    }
  }
}
