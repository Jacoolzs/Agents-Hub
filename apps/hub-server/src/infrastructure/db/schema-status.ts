import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { MIGRATIONS } from "./migrations.js";

export const KNOWN_SCHEMA_VERSION = MIGRATIONS.at(-1)?.version ?? 0;

// package.json of hub-server: three levels up from src/ or dist/ (also in the portable package).
export function appVersion(): string {
  const file = path.resolve(fileURLToPath(import.meta.url), "../../../../package.json");
  return (JSON.parse(fs.readFileSync(file, "utf8")) as { version: string }).version;
}

/** Highest applied migration, or 0 if the bookkeeping table is missing/empty. Read-only. */
export function readAppliedVersion(db: DatabaseSync): number {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'schema_migrations'").get()) return 0;
  const row = db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as {
    v: number | null;
  };
  return row.v ?? 0;
}

const fileSize = (file: string) => (fs.existsSync(file) ? fs.statSync(file).size : 0);
const MIN_FREE_BYTES = 64 * 1024 * 1024;

function freeBytes(file: string): number | null {
  try {
    const stats = fs.statfsSync(path.dirname(file));
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return null;
  }
}

function counts(db: DatabaseSync): Record<string, number> {
  const result: Record<string, number> = {};
  for (const table of ["users", "projects", "messages"]) {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(table))
      result[table] = (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  }
  return result;
}

/**
 * Read-only inspection of a database file; never migrates or writes. Opening/query failures
 * (missing, corrupt) are reported in `error` instead of thrown. `deep` runs integrity_check.
 */
export function readSchemaStatus(file: string, options: { deep?: boolean } = {}) {
  const base = {
    app_version: appVersion(),
    database: path.resolve(file),
    size_bytes: fileSize(file),
    wal_bytes: fileSize(`${file}-wal`),
    free_bytes: freeBytes(path.resolve(file)),
  };
  let db: DatabaseSync | undefined;
  try {
    const conn = new DatabaseSync(file, { readOnly: true });
    db = conn;
    const applied = readAppliedVersion(conn);
    const rows = (sql: string) => conn.prepare(sql).all() as Array<Record<string, unknown>>;
    const check = rows(options.deep ? "PRAGMA integrity_check" : "PRAGMA quick_check").map((r) =>
      String(Object.values(r)[0]),
    );
    return {
      ...base,
      schema: {
        applied,
        known: KNOWN_SCHEMA_VERSION,
        state:
          applied > KNOWN_SCHEMA_VERSION
            ? "newer"
            : applied < KNOWN_SCHEMA_VERSION
              ? "older"
              : "current",
      },
      journal_mode: String(Object.values(rows("PRAGMA journal_mode")[0] ?? {})[0]),
      integrity: {
        check: options.deep ? "integrity_check" : "quick_check",
        ok: check.join() === "ok",
      },
      foreign_key_violations: rows("PRAGMA foreign_key_check").length,
      counts: counts(conn),
    };
  } catch (error) {
    return { ...base, error: error instanceof Error ? error.message : String(error) };
  } finally {
    db?.close();
  }
}

export function preflight(file: string) {
  const s = readSchemaStatus(file, { deep: true });
  const checks: Array<{ name: string; ok: boolean; detail: string }> = [];
  if ("error" in s) {
    checks.push({ name: "database_readable", ok: false, detail: s.error });
  } else {
    checks.push({
      name: "schema_compatible",
      ok: s.schema.state !== "newer",
      detail: `applied=${s.schema.applied} known=${s.schema.known}${s.schema.state === "older" ? " (se migrará al arrancar)" : ""}`,
    });
    checks.push({ name: "integrity", ok: s.integrity.ok, detail: s.integrity.check });
    checks.push({
      name: "foreign_key_check",
      ok: s.foreign_key_violations === 0,
      detail: `${s.foreign_key_violations} violations`,
    });
  }
  const free = s.free_bytes;
  const needed = s.size_bytes + s.wal_bytes + MIN_FREE_BYTES;
  checks.push({
    name: "free_space",
    ok: free === null || free >= needed,
    detail:
      free === null ? "unavailable on this platform; skipped" : `free=${free} needed>=${needed}`,
  });
  return {
    ok: checks.every((c) => c.ok),
    checks,
    // shortcut: no reliable non-destructive signal that another Hub uses the DB; stop the Hub manually.
    not_checked: ["hub_in_use"],
  };
}
