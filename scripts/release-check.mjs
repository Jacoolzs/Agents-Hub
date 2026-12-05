import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const read = (root, file) => readFileSync(path.join(root, file), "utf8");

// Known schema = highest `version: N` in migrations.ts (source, so no build is needed).
function knownSchema(root) {
  const source = read(root, "apps/hub-server/src/infrastructure/db/migrations.ts");
  return Math.max(0, ...[...source.matchAll(/\bversion:\s*(\d+)/g)].map((m) => Number(m[1])));
}

/** Returns the list of problems (empty = ready). Reads only; never writes. */
export function releaseCheck(root, { allowDirty = false } = {}) {
  const problems = [];
  const versions = { ".": JSON.parse(read(root, "package.json")).version };
  for (const group of ["apps", "packages"]) {
    if (!existsSync(path.join(root, group))) continue;
    for (const name of readdirSync(path.join(root, group)))
      if (existsSync(path.join(root, group, name, "package.json")))
        versions[`${group}/${name}`] = JSON.parse(
          read(root, `${group}/${name}/package.json`),
        ).version;
  }
  const version = versions["."];
  const off = Object.entries(versions).filter(([, v]) => v !== version);
  if (off.length)
    problems.push(
      `Versiones distintas de ${version} (raíz): ${off.map(([n, v]) => `${n}=${v}`).join(", ")}`,
    );

  const changelog = existsSync(path.join(root, "CHANGELOG.md")) ? read(root, "CHANGELOG.md") : "";
  if (!changelog) problems.push("Falta CHANGELOG.md");
  else if (!new RegExp(`^## \\[${version.replace(/\./g, "\\.")}\\]`, "m").test(changelog))
    problems.push(`CHANGELOG.md no tiene la sección "## [${version}]"`);
  const schema = knownSchema(root);
  if (changelog && !new RegExp(`esquema[^\\n]*\\bv${schema}\\b`, "i").test(changelog))
    problems.push(
      `CHANGELOG.md no menciona el esquema conocido (esperado "esquema ... v${schema}")`,
    );

  if (!allowDirty) {
    try {
      const dirty = execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" });
      if (dirty.trim())
        problems.push("El árbol git no está limpio (usa --allow-dirty en local/CI)");
    } catch {
      problems.push("No se pudo consultar git status");
    }
  }
  return problems;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const root = path.resolve(
    args.find((a) => !a.startsWith("--")) ?? fileURLToPath(new URL("../", import.meta.url)),
  );
  const problems = releaseCheck(root, { allowDirty: args.includes("--allow-dirty") });
  for (const problem of problems) console.error(`release:check - ${problem}`);
  if (problems.length) process.exitCode = 1;
  else console.log("release:check OK");
}
