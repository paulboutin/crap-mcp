import { z } from "zod";

export const suiteAttempt = z.object({
  suite: z.string(),
  run: z.string(),
  at: z.string(),
  completedAt: z.string().optional(),
  command: z.array(z.string()),
  report: z.string(),
  include: z.array(z.string()).optional(),
  toolchainCommand: z.array(z.string()).optional(),
  toolchain: z.string().optional(),
  status: z.enum(["running", "passed", "failed", "unverified"]),
  files: z.number().int().nonnegative().optional(),
  reportHash: z.string().optional(),
  error: z.string().optional(),
});

export type SuiteAttempt = z.infer<typeof suiteAttempt>;

export const coverageGroup = z.object({
  commit: z.string(),
  input: z.string(),
  runtime: z.object({
    executable: z.string(),
    version: z.string(),
    architecture: z.string(),
  }),
  suites: z.array(suiteAttempt),
});
