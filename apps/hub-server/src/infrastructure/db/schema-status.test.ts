import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAdmin } from "../../admin.js";
import { createDatabase } from "./database.js";
import { MIGRATIONS } from "./migrations.js";
import { KNOWN_SCHEMA_VERSION } from "./schema-status.js";

describe("schema guard, admin status and preflight (Phase 11 A1)", () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "agents-hub-schema-"));
    file = path.join(dir, "hub.sqlite");
    vi.stubEnv("DATABASE_URL", file);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function legacyDatabase(upTo: number) {
    const db = new DatabaseSync(file);
    db.exec(
      "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)",
    );
    for (const m of MIGRATIONS.filter((m) => m.version <= upTo)) {
      db.exec(m.sql);
      db.prepare("INSERT INTO schema_migrations VALUES (?, 'x')").run(m.version);
    }
    db.close();
  }
  const versions = () => {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      return db.prepare("SELECT version, applied_at FROM schema_migrations ORDER BY version").all();
    } finally {
      db.close();
    }
  };

  it("opens a current database and refuses a newer one without touching the file", () => {
    createDatabase(file).close();
    createDatabase(file).close();
    const future = new DatabaseSync(file);
    future.prepare("INSERT INTO schema_migrations VALUES (?, 'x')").run(MIGRATIONS.length + 1);
    future.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    future.close();
    const before = fs.readFileSync(file);
    expect(() => createDatabase(file)).toThrow(/esquema v\d+, más nuevo/);
    expect(fs.readFileSync(file).equals(before)).toBe(true);
  });

  it("status reports applied/known on a legacy database without migrating it", () => {
    legacyDatabase(3);
    const before = versions();
    const before_bytes = fs.readFileSync(file);
    const status = runAdmin(["status"]) as {
      schema: unknown;
      integrity: { ok: boolean };
      counts: { users: number };
    };
    expect(status.schema).toEqual({ applied: 3, known: KNOWN_SCHEMA_VERSION, state: "older" });
    expect(status.integrity.ok).toBe(true);
    expect(status.counts.users).toBe(0);
    expect(versions()).toEqual(before);
    expect(fs.readFileSync(file).equals(before_bytes)).toBe(true);
  });

  it("preflight passes on a healthy database and fails on future schema or corruption", () => {
    createDatabase(file).close();
    expect(runAdmin(["preflight"])).toMatchObject({ ok: true });
    const future = new DatabaseSync(file);
    future.prepare("INSERT INTO schema_migrations VALUES (?, 'x')").run(MIGRATIONS.length + 1);
    future.close();
    const result = runAdmin(["preflight"]) as {
      ok: boolean;
      checks: Array<{ name: string; ok: boolean }>;
    };
    expect(result.ok).toBe(false);
    expect(result.checks.find((c) => c.name === "schema_compatible")?.ok).toBe(false);

    fs.rmSync(`${file}-wal`, { force: true });
    fs.rmSync(`${file}-shm`, { force: true });
    fs.writeFileSync(file, Buffer.alloc(4096, 0x41));
    const corrupt = runAdmin(["preflight"]) as {
      ok: boolean;
      checks: Array<{ name: string; ok: boolean }>;
    };
    expect(corrupt.ok).toBe(false);
    expect(corrupt.checks.find((c) => c.name === "database_readable")?.ok).toBe(false);
  });
});
