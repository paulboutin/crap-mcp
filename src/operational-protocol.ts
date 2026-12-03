import { operationalPolicy } from "./operational-schema.ts";

// Fixed before measurements; a changed protocol creates an incompatible workload.
export const dogfoodProtocol = {
  version: "mcp-pinned-pages-v1",
  files: 100,
  functionsPerFile: 10,
  attempts: 120,
  spacingMs: 25,
  concurrency: 4,
  timeoutMs: 1000,
  durationMs: 10000,
  recoveryTimeoutMs: 3000,
};

export const dogfoodPolicy = operationalPolicy.parse({
  version: 1,
  profile: "Local MCP report experiment v1",
  workload: dogfoodProtocol.version,
  maxAgeSeconds: 86400,
  minDurationSeconds: 10,
  confidence: 0.95,
  axes: {
    scalability: [],
    performance: [
      {
        id: "page-p95",
        label: "Scheduled-arrival page latency p95",
        weight: 0.5,
        unit: "ms",
        direction: "lower",
        target: 25,
        failureThreshold: 250,
        mandatory: true,
        minSamples: 120,
        statistic: "p95",
      },
      {
        id: "page-p99",
        label: "Scheduled-arrival page latency p99",
        weight: 0.5,
        unit: "ms",
        direction: "lower",
        target: 50,
        failureThreshold: 500,
        mandatory: true,
        minSamples: 120,
        statistic: "p99",
      },
    ],
    reliability: [
      {
        id: "restart-ms",
        label: "One isolated process restart and report recovery",
        weight: 1,
        unit: "ms",
        direction: "lower",
        target: 1000,
        failureThreshold: 3000,
        mandatory: true,
        minSamples: 1,
        statistic: "scalar",
      },
    ],
  },
});

export function fixtureSources() {
  return Array.from({ length: dogfoodProtocol.files }, (_, file) => ({
    file: `part-${file}.ts`,
    source:
      Array.from(
        { length: dogfoodProtocol.functionsPerFile },
        (_, index) =>
          `export function choose${index}(n: number) { if (n > ${index}) return n; return ${file}; }`,
      ).join("\n") + "\n",
  }));
}
