import { matchesGlob } from "node:path";
import { z } from "zod";

const glob = z
  .string()
  .min(1)
  .refine(
    (path) =>
      !/^(?:\/|!|[A-Za-z]:)/.test(path) &&
      !path.includes("\\") &&
      !path.split("/").some((part) => ["", ".", ".."].includes(part)),
    "Use a normalized repository-relative glob; use exclude for exclusions.",
  );

const exactPath = glob.refine(
  (path) => !/[*?{}[\]]/.test(path),
  "Baseline entries must name exact repository-relative files.",
);

const lineLimit = z.number().int().positive().max(1000000);

export const structurePolicy = z
  .object({
    include: z
      .array(glob)
      .min(1)
      .default([
        "**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs,swift,py,go,rs,java,kt,kts,c,h,cpp,hpp,cs,rb,php}",
      ]),
    exclude: z
      .array(glob)
      .default(["node_modules/**", "dist/**", "build/**", "coverage/**"]),
    allowedPaths: z.array(glob).min(1).optional(),
    maxLines: lineLimit.default(400),
    overrides: z
      .array(z.object({ files: glob, maxLines: lineLimit }).strict())
      .default([]),
    baseline: z.record(exactPath, lineLimit).default({}),
  })
  .strict();

export type StructurePolicy = z.infer<typeof structurePolicy>;

export function structureMatches(file: string, policy?: StructurePolicy) {
  return (
    !!policy &&
    policy.include.some((pattern) => matchesGlob(file, pattern)) &&
    !policy.exclude.some((pattern) => matchesGlob(file, pattern))
  );
}

export function fileLineLimit(file: string, policy: StructurePolicy) {
  return (
    policy.overrides.find((entry) => matchesGlob(file, entry.files))
      ?.maxLines ?? policy.maxLines
  );
}
