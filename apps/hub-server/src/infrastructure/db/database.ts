import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AppError, decodeCursor } from "@agents-hub/shared";
import { createVerifiedBackup } from "./backup.js";
import { MIGRATIONS } from "./migrations.js";
import { KNOWN_SCHEMA_VERSION, readAppliedVersion } from "./schema-status.js";

export interface CreateDatabaseOptions {
  /** Directory for a verified pre-migration backup; off when omitted. */
  backupBeforeMigrate?: string;
}

/** Real startup (Hub/companion): backs up into `backups/` next to the file before migrating. */
export function createStartupDatabase(dbPath: string): DatabaseSync {
  return createDatabase(
    dbPath,
    dbPath === ":memory:"
      ? {}
      : { backupBeforeMigrate: path.join(path.dirname(path.resolve(dbPath)), "backups") },
  );
}

export function createDatabase(
  dbPath = ":memory:",
  options: CreateDatabaseOptions = {},
): DatabaseSync {
  if (dbPath !== ":memory:") {
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const db = new DatabaseSync(dbPath);

  // Downgrade guard: must run before any pragma or migration writes to the file.
  let applied: number;
  try {
    applied = readAppliedVersion(db);
  } catch (error) {
    db.close();
    throw error;
  }
  if (applied > KNOWN_SCHEMA_VERSION) {
    db.close();
    throw new AppError(
      "STATE_CONFLICT",
      `La base usa el esquema v${applied}, más nuevo que el v${KNOWN_SCHEMA_VERSION} que conoce esta versión de Agents-Hub. Actualiza Agents-Hub o restaura un backup compatible; no se ha modificado la base.`,
      undefined,
      { applied_schema: applied, known_schema: KNOWN_SCHEMA_VERSION },
    );
  }

  // Existing database with pending migrations: verified backup first; on failure nothing is migrated.
  if (options.backupBeforeMigrate && dbPath !== ":memory:" && applied > 0) {
    if (applied < KNOWN_SCHEMA_VERSION) {
      try {
        const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");
        createVerifiedBackup(
          db,
          path.join(
            options.backupBeforeMigrate,
            `pre-v${applied}-to-v${KNOWN_SCHEMA_VERSION}-${stamp}.sqlite`,
          ),
        );
      } catch (error) {
        db.close();
        throw error;
      }
    }
  }

  // WAL mode for concurrency and performance (in disk databases)
  if (dbPath !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA synchronous = NORMAL;");
  }
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");

  // Run migrations
  db.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)",
  );
  for (const migration of MIGRATIONS) {
    if (
      db.prepare("SELECT version FROM schema_migrations WHERE version = ?").get(migration.version)
    )
      continue;
    db.exec("BEGIN IMMEDIATE;");
    try {
      db.exec(migration.sql);
      if (migration.version === 2) {
        const rows = db
          .prepare("SELECT session_id, last_cursor FROM agent_sessions")
          .all() as Array<{ session_id: string; last_cursor: string | null }>;
        for (const row of rows)
          db.prepare("UPDATE agent_sessions SET last_sequence = ? WHERE session_id = ?").run(
            row.last_cursor ? (decodeCursor(row.last_cursor) ?? 0) : 0,
            row.session_id,
          );
      }
      db.prepare("INSERT INTO schema_migrations VALUES (?, ?)").run(
        migration.version,
        new Date().toISOString(),
      );
      db.exec("COMMIT;");
    } catch (error) {
      db.exec("ROLLBACK;");
      db.close();
      throw error;
    }
  }

  return db;
}
