import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAdmin } from "../../admin.js";
import { backupDatabase, backupIntoDirectory } from "./backup.js";
import { createDatabase } from "./database.js";
import { MIGRATIONS } from "./migrations.js";

describe("SQLite Hot Backup (Phase 6 Operations)", () => {
  const tmpDir = path.join(os.tmpdir(), `agents-hub-backup-test-${Date.now()}`);

  afterEach(() => {
    if (fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("creates a consistent hot backup using VACUUM INTO", () => {
    const db = createDatabase(":memory:");
    db.prepare("INSERT INTO users (user_id, username, created_at) VALUES (?, ?, ?)").run(
      "user-backup-1",
      "backup-tester",
      new Date().toISOString(),
    );

    const backupFile = path.join(tmpDir, "backup.sqlite");
    backupDatabase(db, backupFile);

    expect(fs.existsSync(backupFile)).toBe(true);
    expect(fs.statSync(backupFile).size).toBeGreaterThan(0);

    // Open the backup database and verify integrity and contents
    const backupDb = new DatabaseSync(backupFile);
    const row = backupDb
      .prepare("SELECT user_id, username FROM users WHERE user_id = ?")
      .get("user-backup-1") as { user_id: string; username: string };

    expect(row).toBeDefined();
    expect(row.user_id).toBe("user-backup-1");
    expect(row.username).toBe("backup-tester");

    backupDb.close();
    db.close();
  });

  it("preserves an existing backup instead of deleting it", () => {
    const db = createDatabase(":memory:");
    const backupFile = path.join(tmpDir, "existing.sqlite");
    try {
      backupDatabase(db, backupFile);
      const original = fs.readFileSync(backupFile);
      expect(() => backupDatabase(db, backupFile)).toThrow(/already exists/);
      expect(fs.readFileSync(backupFile)).toEqual(original);
    } finally {
      db.close();
    }
  });
});

describe("Verified backups, retention and restore drill (Phase 11 A2)", () => {
  let dir: string;
  let source: string;
  const NOW = new Date("2026-05-01T10:20:30.123Z");

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "agents-hub-a2-"));
    source = path.join(dir, "hub.sqlite");
    vi.stubEnv("DATABASE_URL", source);
    const db = createDatabase(source);
    db.prepare("INSERT INTO users VALUES (?, ?, ?)").run("u1", "ana", "2026-01-01T00:00:00.000Z");
    db.prepare("INSERT INTO projects VALUES (?, ?, ?, ?, ?)").run(
      "p1",
      "P",
      "u1",
      "2026-01-01T00:00:00.000Z",
      "2026-01-01T00:00:00.000Z",
    );
    db.close();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const flipByte = (file: string) => {
    const bytes = fs.readFileSync(file);
    bytes[bytes.length - 1] = (bytes.at(-1) ?? 0) ^ 0xff;
    fs.writeFileSync(file, bytes);
  };

  it("writes a manifest whose hash, size and counts match the backup", () => {
    const backup = path.join(dir, "out", "b.sqlite");
    const result = runAdmin(["backup", backup]) as { status: string; sha256: string };
    expect(result.status).toBe("created");
    const manifest = JSON.parse(fs.readFileSync(`${backup}.manifest.json`, "utf8"));
    expect(manifest.sha256).toBe(
      createHash("sha256").update(fs.readFileSync(backup)).digest("hex"),
    );
    expect(manifest.sha256).toBe(result.sha256);
    expect(manifest.size_bytes).toBe(fs.statSync(backup).size);
    expect(manifest.schema_version).toBe(MIGRATIONS.length);
    expect(manifest.counts).toMatchObject({ users: 1, projects: 1, messages: 0 });
    expect(Date.parse(manifest.created_at)).not.toBeNaN();
    expect(runAdmin(["verify-backup", backup])).toMatchObject({ ok: true, manifest: true });
    expect(fs.readdirSync(path.join(dir, "out")).sort()).toEqual([
      "b.sqlite",
      "b.sqlite.manifest.json",
    ]);
  });

  it("flags a corrupted backup in verify-backup, restore and restore-drill", () => {
    const backup = path.join(dir, "b.sqlite");
    runAdmin(["backup", backup]);
    flipByte(backup);
    expect(runAdmin(["verify-backup", backup])).toMatchObject({ ok: false });
    expect(() => runAdmin(["restore", backup, path.join(dir, "r.sqlite")])).toThrow(/SHA-256/);
    expect(fs.existsSync(path.join(dir, "r.sqlite"))).toBe(false);
    expect(runAdmin(["restore-drill", backup])).toMatchObject({ ok: false });
  });

  it("does not migrate an old-schema source when backing up", () => {
    const old = path.join(dir, "old.sqlite");
    const legacy = new DatabaseSync(old);
    legacy.exec(
      "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)",
    );
    for (const m of MIGRATIONS.filter((m) => m.version <= 3)) {
      legacy.exec(m.sql);
      legacy.prepare("INSERT INTO schema_migrations VALUES (?, 'x')").run(m.version);
    }
    legacy.close();
    vi.stubEnv("DATABASE_URL", old);
    const versions = (file: string) => {
      const db = new DatabaseSync(file, { readOnly: true });
      try {
        return db.prepare("SELECT * FROM schema_migrations ORDER BY version").all();
      } finally {
        db.close();
      }
    };
    const before = versions(old);
    const backup = path.join(dir, "old-backup.sqlite");
    expect(runAdmin(["backup", backup])).toMatchObject({ schema_version: 3 });
    expect(versions(old)).toEqual(before);
    expect(versions(backup)).toEqual(before);
    expect(runAdmin(["verify-backup", backup])).toMatchObject({ ok: true });
  });

  it("refuses a missing source instead of creating an empty database", () => {
    vi.stubEnv("DATABASE_URL", path.join(dir, "missing.sqlite"));
    expect(() => runAdmin(["backup", path.join(dir, "b.sqlite")])).toThrow(/does not exist/);
    expect(fs.existsSync(path.join(dir, "missing.sqlite"))).toBe(false);
  });

  it("backup-dir keeps N newest, never deletes foreign, manifest-less or tampered files", () => {
    const out = path.join(dir, "backups");
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(out, "notes.txt"), "mine");
    fs.writeFileSync(path.join(out, "agents-hub-20200101T000000Z.sqlite"), "no manifest");
    // Name pattern but a manifest that does not match the file contents.
    const tampered = path.join(out, "agents-hub-20200102T000000Z.sqlite");
    runAdmin(["backup", tampered]);
    flipByte(tampered);
    // Correct manifest but a name outside the exact pattern.
    const oddName = path.join(out, "agents-hub-latest.sqlite");
    runAdmin(["backup", oddName]);
    for (let i = 0; i < 4; i++) {
      const result = runAdmin(["backup-dir", out, "--keep", "2"]) as {
        kept: string[];
        backup: string;
      };
      expect(fs.existsSync(result.backup)).toBe(true);
      expect(result.kept.length).toBeLessThanOrEqual(2);
    }
    const files = fs.readdirSync(out);
    const sqlite = files.filter((f) => /^agents-hub-\d{8}T\d{6}Z(-\d+)?\.sqlite$/.test(f));
    // 2 kept + the manifest-less copy + the tampered copy
    expect(sqlite.length).toBe(4);
    for (const f of [
      "notes.txt",
      "agents-hub-20200101T000000Z.sqlite",
      "agents-hub-20200102T000000Z.sqlite",
      "agents-hub-20200102T000000Z.sqlite.manifest.json",
      "agents-hub-latest.sqlite",
      "agents-hub-latest.sqlite.manifest.json",
    ])
      expect(files).toContain(f);
    expect(files.filter((f) => f.endsWith(".manifest.json")).length).toBe(4);
    expect(() => runAdmin(["backup-dir", out, "--keep", "0"])).toThrow();
    expect(() => runAdmin(["backup-dir", out, "--keep"])).toThrow();
  });

  it("gives unique names within the same second and prunes by recency, not name order", () => {
    const out = path.join(dir, "same-second");
    const db = new DatabaseSync(source);
    try {
      const names = [1, 2, 3, 4].map((_) =>
        path.basename(backupIntoDirectory(db, out, 10, NOW).backup),
      );
      expect(new Set(names).size).toBe(4);
      expect(names[0]).toBe("agents-hub-20260501T102030Z.sqlite");
      expect(names[1]).toBe("agents-hub-20260501T102030Z-1.sqlite");
      const last = backupIntoDirectory(db, out, 2, NOW);
      expect(last.pruned.sort()).toEqual([
        "agents-hub-20260501T102030Z-1.sqlite",
        "agents-hub-20260501T102030Z-2.sqlite",
        "agents-hub-20260501T102030Z.sqlite",
      ]);
      expect(last.kept).toContain("agents-hub-20260501T102030Z-4.sqlite");
      expect(last.kept).toContain("agents-hub-20260501T102030Z-3.sqlite");
    } finally {
      db.close();
    }
  });

  it("restore-drill keeps memberships, live locks, session checkpoints and idempotency", () => {
    const db = new DatabaseSync(source);
    const t = "2026-01-01T00:00:00.000Z";
    db.prepare("INSERT INTO memberships VALUES (?, ?, ?, ?, ?)").run("m1", "p1", "u1", "owner", t);
    db.prepare(
      "INSERT INTO agent_sessions (session_id, agent_id, project_id, user_id, status, last_cursor, last_seen_at, created_at, last_sequence) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run("s1", "agent", "p1", "u1", "active", "cursor-7", t, t, 7);
    const lock = db.prepare("INSERT INTO workspace_locks VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
    lock.run("l-live", "p1", "agent", '["a.ts"]', "r", 300, "2999-01-01T00:00:00.000Z", t);
    lock.run("l-dead", "p1", "agent", '["b.ts"]', "r", 300, "2000-01-01T00:00:00.000Z", t);
    db.prepare("INSERT INTO idempotency_records VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
      "u1",
      "p1",
      "send",
      "k",
      "h",
      "{}",
      t,
      "2999-01-01T00:00:00.000Z",
    );
    db.close();
    const backup = path.join(dir, "drill.sqlite");
    runAdmin(["backup", backup]);
    const drill = runAdmin(["restore-drill", backup]) as {
      ok: boolean;
      counts: Record<string, number>;
    };
    expect(drill.ok).toBe(true);
    expect(drill.counts).toMatchObject({
      memberships: 1,
      agent_sessions: 1,
      workspace_locks: 2,
      idempotency_records: 1,
    });

    // Same backup restored for real: invariants on the data itself.
    const restored = path.join(dir, "restored.sqlite");
    runAdmin(["restore", backup, restored]);
    const check = createDatabase(restored);
    try {
      expect(check.prepare("SELECT role FROM memberships WHERE user_id = 'u1'").get()).toEqual({
        role: "owner",
      });
      expect(
        check
          .prepare("SELECT last_cursor, last_sequence FROM agent_sessions WHERE session_id = 's1'")
          .get(),
      ).toEqual({ last_cursor: "cursor-7", last_sequence: 7 });
      expect(
        check
          .prepare("SELECT lock_id FROM workspace_locks WHERE expires_at > ?")
          .all("2026-05-01T00:00:00.000Z"),
      ).toEqual([{ lock_id: "l-live" }]);
      expect(
        check
          .prepare("SELECT COUNT(*) AS n FROM idempotency_records WHERE expires_at > ?")
          .get("2026-05-01T00:00:00.000Z"),
      ).toEqual({ n: 1 });
    } finally {
      check.close();
    }
  });
});
