import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { verifyBackup } from "./backup.js";
import { createDatabase, createStartupDatabase } from "./database.js";
import { MIGRATIONS } from "./migrations.js";
import { KNOWN_SCHEMA_VERSION } from "./schema-status.js";

describe("backup before migrate (Phase 11 A3)", () => {
  let dir: string;
  let file: string;
  let backups: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "agents-hub-premigrate-"));
    file = path.join(dir, "hub.sqlite");
    backups = path.join(dir, "backups");
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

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
  const sqliteBackups = () =>
    fs.existsSync(backups) ? fs.readdirSync(backups).filter((f) => f.endsWith(".sqlite")) : [];

  it("backs up a legacy v3 database before migrating it", () => {
    legacyDatabase(3);
    createDatabase(file, { backupBeforeMigrate: backups }).close();
    const names = sqliteBackups();
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(
      new RegExp(`^pre-v3-to-v${KNOWN_SCHEMA_VERSION}-\\d{8}T\\d{6}Z\\.sqlite$`),
    );
    const backup = path.join(backups, names[0] as string);
    expect(verifyBackup(backup)).toMatchObject({ manifest: true, schema_version: 3 });
    expect(versions().at(-1)?.version).toBe(KNOWN_SCHEMA_VERSION);
  });

  it("aborts without migrating when the backup directory is unusable", () => {
    legacyDatabase(3);
    const before = versions();
    fs.writeFileSync(backups, "not a directory");
    expect(() => createDatabase(file, { backupBeforeMigrate: backups })).toThrow();
    expect(versions()).toEqual(before);
  });

  it("makes no backup for a new database, a current one, :memory: or without the option", () => {
    createDatabase(file, { backupBeforeMigrate: backups }).close(); // new
    createDatabase(file, { backupBeforeMigrate: backups }).close(); // nothing pending
    createDatabase(":memory:", { backupBeforeMigrate: backups }).close();
    expect(fs.existsSync(backups)).toBe(false);

    fs.rmSync(file);
    legacyDatabase(3);
    createDatabase(file).close(); // option absent
    expect(fs.existsSync(backups)).toBe(false);
  });

  it("startup helper enables backups/ next to the database and skips :memory:", () => {
    legacyDatabase(3);
    createStartupDatabase(file).close();
    expect(sqliteBackups()).toHaveLength(1);
    createStartupDatabase(":memory:").close();
  });
});
