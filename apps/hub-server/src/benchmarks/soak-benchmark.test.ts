import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseSoakConfig, runSoak } from "./soak-benchmark.js";

const baseEvidence = path.resolve(
  import.meta.dirname,
  "../../../../docs/evidence/network-benchmark.json",
);
const hash = () =>
  existsSync(baseEvidence)
    ? createHash("sha256").update(readFileSync(baseEvidence)).digest("hex")
    : null;

describe("soak benchmark harness", () => {
  it("rejects long runs without SOAK_CONFIRM and refuses the base evidence path", () => {
    expect(() => parseSoakConfig({ SOAK_DURATION_SECONDS: "301" })).toThrow(/SOAK_CONFIRM=1/);
    expect(
      parseSoakConfig({ SOAK_DURATION_SECONDS: "301", SOAK_CONFIRM: "1" }).durationSeconds,
    ).toBe(301);
    expect(() => parseSoakConfig({ SOAK_DURATION_SECONDS: "0" })).toThrow();
    expect(() => parseSoakConfig({ SOAK_OUTPUT: "docs/evidence/network-benchmark.json" })).toThrow(
      /network-benchmark/,
    );
    expect(parseSoakConfig({}).output).toMatch(/soak-\d{8}T\d{6}Z\.json$/);
  });

  it("runs a reduced profile, writes a well-formed report and leaves the base evidence untouched", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "soak-test-"));
    const output = path.join(dir, "soak.json");
    const before = hash();
    try {
      const report = await runSoak(
        parseSoakConfig({
          SOAK_DURATION_SECONDS: "4",
          SOAK_SAMPLE_SECONDS: "1",
          SOAK_AGENTS: "4",
          SOAK_DASHBOARDS: "1",
          SOAK_RECONNECT_SOCKETS: "5",
          SOAK_OUTPUT: output,
        }),
      );
      const written = JSON.parse(readFileSync(output, "utf8")) as typeof report;
      expect(written.samples.length).toBeGreaterThanOrEqual(3);
      for (const s of written.samples) {
        expect(s.rss_mib).toBeGreaterThan(0);
        expect(s.heap_used_mib).toBeGreaterThan(0);
        expect(s.db_bytes).toBeGreaterThan(0);
        expect(s.event_loop_delay_ms).toHaveProperty("p99");
      }
      expect(written.counters.messages_sent).toBeGreaterThan(0);
      expect(written.counters.history_reads).toBeGreaterThan(0);
      expect(written.counters.errors).toBe(0);
      expect(written.scenarios.slow_client).toMatchObject({ closed_by_hub: true });
      expect(written.scenarios.reconnect).toMatchObject({ sockets: 5, reconnect_failed: 0 });
      expect(Object.values(written.checks).every(Boolean)).toBe(true);
      expect(hash()).toBe(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);
});
