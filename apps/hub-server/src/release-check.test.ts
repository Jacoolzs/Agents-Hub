import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { releaseCheck } from "../../../scripts/release-check.mjs";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function repo(versions: Record<string, string>, changelog: string | null) {
  const root = mkdtempSync(path.join(os.tmpdir(), "ah-release-"));
  dirs.push(root);
  const put = (file: string, content: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), content);
  };
  for (const [name, version] of Object.entries(versions))
    put(`${name === "." ? "" : `${name}/`}package.json`, JSON.stringify({ version }));
  put(
    "apps/hub-server/src/infrastructure/db/migrations.ts",
    "export const MIGRATIONS = [{ version: 1, sql: '' }, { version: 2, sql: '' }];",
  );
  if (changelog !== null) put("CHANGELOG.md", changelog);
  return root;
}

const good = "## [Unreleased]\n\n## [1.2.3] - sin publicar\n\n- Esquema conocido: v2\n";

describe("release-check", () => {
  it("passes with coherent versions, changelog section and schema", () => {
    const root = repo(
      { ".": "1.2.3", "apps/hub-server": "1.2.3", "packages/shared": "1.2.3" },
      good,
    );
    expect(releaseCheck(root, { allowDirty: true })).toEqual([]);
  });
  it("fails on mismatched workspace versions", () => {
    const root = repo({ ".": "1.2.3", "apps/hub-server": "1.2.4" }, good);
    expect(releaseCheck(root, { allowDirty: true }).join()).toContain("apps/hub-server=1.2.4");
  });
  it("fails without a changelog section or schema mention", () => {
    const root = repo({ ".": "1.2.3" }, "## [1.0.0]\n- Esquema conocido: v1\n");
    const problems = releaseCheck(root, { allowDirty: true }).join();
    expect(problems).toContain('"## [1.2.3]"');
    expect(problems).toContain("v2");
    expect(releaseCheck(repo({ ".": "1.2.3" }, null), { allowDirty: true }).join()).toContain(
      "CHANGELOG.md",
    );
  });
  it("fails on a dirty git tree unless --allow-dirty", () => {
    const root = repo({ ".": "1.2.3" }, good);
    execFileSync("git", ["init", "-q"], { cwd: root });
    expect(releaseCheck(root).join()).toContain("no está limpio");
    expect(releaseCheck(root, { allowDirty: true })).toEqual([]);
  });
});
