import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const wsRequire = createRequire(require.resolve("@fastify/websocket"));
/** The `ws` copy that @fastify/websocket resolves (ws is not a direct dependency). */
export const WebSocket = wsRequire("ws") as typeof import("ws").WebSocket;

export function stats(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const percentile = (p: number) =>
    Number((sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0).toFixed(2));
  return {
    samples: samples.length,
    p50_ms: percentile(0.5),
    p95_ms: percentile(0.95),
    p99_ms: percentile(0.99),
  };
}
