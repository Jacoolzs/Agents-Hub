import path from "node:path";
import { loadConfig } from "@agents-hub/config";
import { AppError, UuidSchema } from "@agents-hub/shared";
import { AuditService } from "./application/services/audit-service.js";
import { AuthService } from "./http/auth/auth-service.js";
import {
  backupIntoDirectory,
  createVerifiedBackup,
  manifestPath,
  openSourceDatabase,
  restoreBackup,
  restoreDrill,
  verifyBackup,
} from "./infrastructure/db/backup.js";
import { createDatabase } from "./infrastructure/db/database.js";
import { preflight, readSchemaStatus } from "./infrastructure/db/schema-status.js";
import { SqliteAuditRepository } from "./infrastructure/repositories/sqlite-audit-repository.js";

const DEFAULT_SCOPES = [
  "projects:read",
  "projects:write",
  "sessions:write",
  "messages:read",
  "messages:write",
  "locks:read",
  "locks:write",
  "members:read",
  "members:write",
];

export function runAdmin(args: string[]): unknown {
  const config = loadConfig();
  const [command, value, extra, ...rest] = args;
  if (command === "restore") {
    if (!value || !extra) throw new Error("Usage: restore <backup-path> <new-db-path>");
    const target = path.resolve(extra);
    restoreBackup(path.resolve(value), target);
    return {
      database: target,
      status: "restored",
      next_step: "Start the Hub with DATABASE_URL set to this new path",
    };
  }
  // These never migrate: the source is opened directly, not through createDatabase.
  if (command === "backup" || command === "backup-dir") {
    if (!value) throw new Error("Specify a new backup path or directory");
    const source = openSourceDatabase(config.DATABASE_URL);
    try {
      if (command === "backup") {
        const backup = path.resolve(value);
        const manifest = createVerifiedBackup(source, backup);
        return {
          backup,
          status: "created",
          manifest: manifestPath(backup),
          schema_version: manifest.schema_version,
          size_bytes: manifest.size_bytes,
          sha256: manifest.sha256,
        };
      }
      if (extra !== undefined && (extra !== "--keep" || !/^\d+$/.test(rest[0] ?? "")))
        throw new Error("Usage: backup-dir <directory> [--keep N]");
      return {
        status: "created",
        ...backupIntoDirectory(source, path.resolve(value), extra ? Number(rest[0]) : 7),
      };
    } finally {
      source.close();
    }
  }
  if (command === "verify-backup" || command === "restore-drill") {
    if (!value) throw new Error(`Usage: ${command} <backup-path>`);
    try {
      return command === "verify-backup"
        ? { ok: true, ...verifyBackup(path.resolve(value)) }
        : restoreDrill(path.resolve(value));
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
  // status/preflight open the database read-only and never migrate it.
  if (command === "status") return readSchemaStatus(config.DATABASE_URL);
  if (command === "preflight") return preflight(config.DATABASE_URL);
  if (!["create-user", "issue-token", "revoke-token", "list-users"].includes(command ?? ""))
    throw new Error(
      "Commands: create-user <username>, issue-token <user-id> [project-id], revoke-token <token-id>, backup <new-path>, backup-dir <dir> [--keep N], verify-backup <backup>, restore <backup> <new-db>, restore-drill <backup>, list-users, status, preflight",
    );
  const db = createDatabase(config.DATABASE_URL);
  const auth = new AuthService(db);
  const audit = new AuditService(new SqliteAuditRepository(db));
  try {
    if (command === "create-user") {
      if (!value || !/^[A-Za-z0-9._-]{1,80}$/.test(value))
        throw new Error("Username must contain 1–80 letters, digits, dot, underscore or hyphen");
      if (db.prepare("SELECT 1 FROM users WHERE username = ?").get(value))
        throw new Error("Username already exists; use list-users and issue-token");
      const userId = crypto.randomUUID();
      db.prepare("INSERT INTO users VALUES (?, ?, ?)").run(userId, value, new Date().toISOString());
      const token = auth.createToken(
        userId,
        "agents-hub",
        DEFAULT_SCOPES,
        config.AUTH_TOKEN_TTL_SECONDS,
      );
      audit.logAction(userId, "user.provision", userId, "success", crypto.randomUUID());
      audit.logAction(
        userId,
        "token.issue",
        auth.verifyToken(token).tokenId,
        "success",
        crypto.randomUUID(),
      );
      return { user_id: userId, username: value, token, expires_in: config.AUTH_TOKEN_TTL_SECONDS };
    }
    if (command === "issue-token") {
      if (!value || !db.prepare("SELECT 1 FROM users WHERE user_id = ?").get(value))
        throw new Error("Unknown user ID");
      if (extra) {
        UuidSchema.parse(extra);
        auth.checkProjectPermission(value, extra);
      }
      const scopes = extra ? DEFAULT_SCOPES.filter((s) => s !== "projects:write") : DEFAULT_SCOPES;
      const token = auth.createToken(
        value,
        "agents-hub",
        scopes,
        config.AUTH_TOKEN_TTL_SECONDS,
        extra,
      );
      audit.logAction(
        value,
        "token.issue",
        auth.verifyToken(token).tokenId,
        "success",
        crypto.randomUUID(),
        extra,
      );
      return {
        user_id: value,
        token,
        expires_in: config.AUTH_TOKEN_TTL_SECONDS,
        ...(extra ? { project_id: extra } : {}),
      };
    }
    if (command === "revoke-token") {
      if (!value || !auth.revokeToken(value)) throw new Error("Unknown token ID");
      audit.logAction("local-admin", "token.revoke", value, "success", crypto.randomUUID());
      return { revoked: true };
    }
    return db.prepare("SELECT user_id, username, created_at FROM users").all();
  } finally {
    db.close();
  }
}

if (process.env.NODE_ENV !== "test") {
  try {
    const result = runAdmin(process.argv.slice(2));
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (
      ["preflight", "verify-backup", "restore-drill"].includes(process.argv[2] ?? "") &&
      (result as { ok: boolean }).ok === false
    )
      process.exitCode = 1;
  } catch (error) {
    // AppError messages are written by us (no secrets), e.g. the downgrade guard.
    if (error instanceof AppError) console.error(error.message);
    console.error(
      "Administrative command failed. Check command arguments, DB path and existing resources.",
    );
    process.exitCode = 1;
  }
}
