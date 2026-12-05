import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AppError } from "@agents-hub/shared";
import { createDatabase } from "./database.js";
import { KNOWN_SCHEMA_VERSION, appVersion, readAppliedVersion } from "./schema-status.js";

/**
 * Creates a consistent snapshot backup of the SQLite database synchronously
 * using the SQLite VACUUM INTO command.
 *
 * @param db Active DatabaseSync instance.
 * @param destinationFilePath Absolute or relative path for the backup file.
 */
export function backupDatabase(db: DatabaseSync, destinationFilePath: string): void {
  const dir = path.dirname(destinationFilePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  // Preserve previous backups and the live database; destinations must be new.
  if (fs.existsSync(destinationFilePath)) {
    throw new AppError("INVALID_INPUT", "Backup destination already exists");
  }

  try {
    // Escape single quotes for SQL string literal
    const sanitizedPath = destinationFilePath.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${sanitizedPath}';`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new AppError("INTERNAL_ERROR", `Failed to create database backup: ${message}`);
  }
}

// ---- Phase 11 A2: verified backups, manifest, retention, restore ----

const MANIFEST_SUFFIX = ".manifest.json";
export const manifestPath = (backup: string) => `${backup}${MANIFEST_SUFFIX}`;
// Counts only; never content.
const COUNT_TABLES = [
  "users",
  "projects",
  "memberships",
  "agent_sessions",
  "messages",
  "workspace_locks",
  "idempotency_records",
];

export interface BackupManifest {
  format: 1;
  created_at: string;
  app_version: string;
  schema_version: number;
  size_bytes: number;
  sha256: string;
  counts: Record<string, number>;
}

const fail = (message: string): never => {
  throw new AppError("INVALID_INPUT", message);
};

export function tableCounts(db: DatabaseSync, tables = COUNT_TABLES): Record<string, number> {
  const result: Record<string, number> = {};
  for (const table of tables) {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(table))
      result[table] = (db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get() as { n: number }).n;
  }
  return result;
}

export function sha256File(file: string): string {
  const hash = createHash("sha256");
  const fd = fs.openSync(file, "r");
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    for (;;) {
      const n = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (n === 0) break;
      hash.update(buffer.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

/** Opens the file read-only (never migrates) and checks integrity, FKs and schema <= known. */
function inspectBackup(file: string) {
  const sidecars = [`${file}-wal`, `${file}-shm`].filter((f) => !fs.existsSync(f));
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    if (db.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok")
      fail("Backup integrity check failed");
    if (db.prepare("PRAGMA foreign_key_check").all().length > 0)
      fail("Backup foreign key check failed");
    const applied = readAppliedVersion(db);
    if (applied > KNOWN_SCHEMA_VERSION)
      fail(`Backup schema v${applied} is newer than known v${KNOWN_SCHEMA_VERSION}`);
    return { schema_version: applied, counts: tableCounts(db) };
  } finally {
    db.close();
    // A read-only open of a WAL-flagged copy may leave sidecars we did not have before.
    for (const f of sidecars) fs.rmSync(f, { force: true });
  }
}

/** Returns undefined when absent; throws if present but malformed. */
export function readManifest(backup: string): BackupManifest | undefined {
  const file = manifestPath(backup);
  if (!fs.existsSync(file)) return undefined;
  let m: Partial<BackupManifest>;
  try {
    m = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fail("Backup manifest is not valid JSON");
  }
  if (
    m.format !== 1 ||
    typeof m.sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(m.sha256) ||
    typeof m.size_bytes !== "number" ||
    typeof m.schema_version !== "number" ||
    typeof m.created_at !== "string" ||
    typeof m.app_version !== "string" ||
    typeof m.counts !== "object" ||
    m.counts === null
  )
    return fail("Backup manifest is malformed");
  return m as BackupManifest;
}

/** Hash and size of the file must match its manifest (if any). */
function checkManifestFile(backup: string, manifest: BackupManifest | undefined) {
  if (!manifest) return;
  if (fs.statSync(backup).size !== manifest.size_bytes) fail("Backup size does not match manifest");
  if (sha256File(backup) !== manifest.sha256) fail("Backup SHA-256 does not match manifest");
}

/** Throws AppError if the backup is corrupt or disagrees with its manifest. */
export function verifyBackup(backup: string) {
  if (!fs.existsSync(backup)) fail("Backup file does not exist");
  const manifest = readManifest(backup);
  checkManifestFile(backup, manifest);
  const info = inspectBackup(backup);
  if (manifest) {
    if (manifest.schema_version !== info.schema_version)
      fail("Backup schema does not match manifest");
    if (JSON.stringify(manifest.counts) !== JSON.stringify(info.counts))
      fail("Backup counts do not match manifest");
  }
  return {
    backup,
    manifest: Boolean(manifest),
    size_bytes: fs.statSync(backup).size,
    ...info,
  };
}

/** VACUUM INTO + read-only verification + sibling manifest. Removes the copy if it does not verify. */
export function createVerifiedBackup(db: DatabaseSync, destination: string): BackupManifest {
  backupDatabase(db, destination);
  const manifestFile = manifestPath(destination);
  try {
    const info = inspectBackup(destination);
    const manifest: BackupManifest = {
      format: 1,
      created_at: new Date().toISOString(),
      app_version: appVersion(),
      schema_version: info.schema_version,
      size_bytes: fs.statSync(destination).size,
      sha256: sha256File(destination),
      counts: info.counts,
    };
    fs.writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx" });
    return manifest;
  } catch (error) {
    fs.rmSync(destination, { force: true });
    fs.rmSync(manifestFile, { force: true });
    throw error;
  }
}

export function openSourceDatabase(file: string): DatabaseSync {
  if (file === ":memory:" || !fs.existsSync(file)) fail("Source database does not exist");
  const db = new DatabaseSync(file); // no createDatabase: must not migrate
  db.exec("PRAGMA busy_timeout = 5000;");
  return db;
}

/** Restore contract: destination must be new. Validates the manifest when present. */
export function restoreBackup(source: string, target: string): void {
  if (
    source === target ||
    fs.existsSync(target) ||
    fs.existsSync(`${target}-wal`) ||
    fs.existsSync(`${target}-shm`)
  )
    throw new Error("Restore destination must be new");
  if (fs.existsSync(manifestPath(source))) verifyBackup(source);
  else {
    const check = new DatabaseSync(source, { readOnly: true });
    try {
      if (check.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok")
        throw new Error("Backup integrity check failed");
    } finally {
      check.close();
    }
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
}

export function restoreDrill(backup: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agents-hub-drill-"));
  try {
    const target = path.join(dir, "restored.sqlite");
    restoreBackup(backup, target);
    const manifest = readManifest(backup);
    const db = createDatabase(target);
    try {
      const counts = tableCounts(db, manifest ? Object.keys(manifest.counts) : undefined);
      const mismatches = manifest
        ? Object.entries(manifest.counts).filter(([t, n]) => counts[t] !== n)
        : [];
      return {
        ok: mismatches.length === 0,
        backup,
        compared_with_manifest: Boolean(manifest),
        counts,
        ...(mismatches.length
          ? { error: `Counts differ from manifest: ${mismatches.map(([t]) => t).join(", ")}` }
          : {}),
      };
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---- Retention by count: only exact-pattern names with a valid, matching manifest ----

const NAME_RE = /^agents-hub-(\d{8}T\d{6}Z)(?:-(\d+))?\.sqlite$/;

export function backupIntoDirectory(
  db: DatabaseSync,
  directory: string,
  keep = 7,
  now = new Date(),
) {
  if (!Number.isInteger(keep) || keep < 1) fail("--keep must be an integer >= 1");
  fs.mkdirSync(directory, { recursive: true });
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");
  // Suffix is above any same-second name already present (even if pruned ones freed lower slots),
  // so recency order by name stays monotonic.
  const sameStamp = fs
    .readdirSync(directory)
    .map((file) => NAME_RE.exec(file))
    .filter((m) => m?.[1] === stamp)
    .map((m) => Number(m?.[2] ?? 0) + 1);
  const name = `agents-hub-${stamp}${sameStamp.length ? `-${Math.max(...sameStamp)}` : ""}.sqlite`;
  const created = path.join(directory, name);
  const manifest = createVerifiedBackup(db, created);

  const candidates = fs
    .readdirSync(directory)
    .map((file) => ({ file, match: NAME_RE.exec(file) }))
    .filter((c): c is { file: string; match: RegExpExecArray } => c.match !== null)
    .filter(({ file }) => fs.lstatSync(path.join(directory, file)).isFile())
    .filter(({ file }) => {
      const full = path.join(directory, file);
      try {
        const m = readManifest(full);
        return (
          Boolean(m) && fs.statSync(full).size === m?.size_bytes && sha256File(full) === m?.sha256
        );
      } catch {
        return false;
      }
    })
    // Newest first: timestamp, then same-second suffix (none = 0).
    .sort(
      (a, b) =>
        String(b.match[1]).localeCompare(String(a.match[1])) ||
        Number(b.match[2] ?? 0) - Number(a.match[2] ?? 0),
    );
  const pruned: string[] = [];
  for (const { file } of candidates.slice(keep)) {
    if (file === name) continue;
    const full = path.join(directory, file);
    fs.rmSync(full);
    fs.rmSync(manifestPath(full), { force: true });
    pruned.push(file);
  }
  return {
    backup: created,
    manifest,
    kept: candidates.map((c) => c.file).filter((f) => !pruned.includes(f)),
    pruned,
  };
}
