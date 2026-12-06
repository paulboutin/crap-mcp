import { operationalPolicy } from "./operational-schema.ts";
import { palettePairs } from "./color-contrast.ts";
import {
  accessibilityCatalog,
  accessibilityIds,
  accessibilityRule,
} from "./accessibility-rules.ts";
import { ruleId, securityCatalog, securityIds } from "./security-rules.ts";
import { prepareLanguage } from "./syntax.ts";
import {
  adapter,
  installedAdapter,
  languageCatalog,
  refreshLanguageCatalog,
} from "./languages.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  teamFile,
  teamPath,
  directories,
  digest,
  readJson,
  writeJson,
  type Repo,
} from "./files.ts";

export const lintTemplate = z
  .object({
    rules: z.record(z.string(), z.string()),
    ignorePatterns: z.array(z.string()),
  })
  .parse(
    JSON.parse(
      readFileSync(new URL("../.oxlintrc.json", import.meta.url), "utf8"),
    ),
  );

const defaults = Object.keys(lintTemplate.rules);

export const catalog = [
  ...defaults,
  "crap/no-ambient-scheduling",
  "anti-slop/require-safety-comment-for-type-assertion",
  "eslint/eqeqeq",
  "eslint/no-console",
  "eslint/no-alert",
];

const ruleList = z
  .array(z.enum(catalog))
  .max(catalog.length)
  .refine(
    (names) => new Set(names).size === names.length,
    "Duplicate lint rules",
  )
  .refine(
    (names) =>
      !names.includes("crap/no-comments") ||
      !names.includes("anti-slop/require-safety-comment-for-type-assertion"),
    "The comment ban conflicts with required SAFETY comments. Use crap/no-unchecked-type-assertion instead of requiring a written justification.",
  );

export const targets = z
  .object({
    operational: operationalPolicy.nullable().optional(),
    maxCrap: z.number().positive().max(1000000),
    minCoverage: z.number().min(0).max(100),
    rules: ruleList,
    minColorblindScore: z.number().int().min(0).max(100).nullable().optional(),
    accessibilityPalette: palettePairs.optional(),
    minAccessibilityScore: z
      .number()
      .int()
      .min(0)
      .max(100)
      .nullable()
      .optional(),
    accessibilityRules: z
      .array(accessibilityRule)
      .max(accessibilityIds.length)
      .refine(
        (ids) => new Set(ids).size === ids.length,
        "Duplicate accessibility rules",
      )
      .optional(),
    minSecurityScore: z.number().int().min(0).max(100).nullable().optional(),
    securityRules: z
      .array(ruleId)
      .max(securityIds.length)
      .refine(
        (ids) => new Set(ids).size === ids.length,
        "Duplicate security rules",
      )
      .optional(),
    omitDirectories: directories.default([]),
    packs: z
      .array(
        z
          .string()
          .refine(
            (id) => installedAdapter(id)?.core === false,
            "Unknown optional pack",
          ),
      )
      .default([]),
    linters: z
      .array(
        z
          .string()
          .refine(
            (id) => Boolean(installedAdapter(id)?.linter),
            "Unknown native linter",
          ),
      )
      .default([]),
  })
  .strict();

export type Targets = z.infer<typeof targets>;

const change = z.object({
  at: z.string(),
  added: z.array(z.string()),
  removed: z.array(z.string()),
  maxCrap: z.number(),
  minCoverage: z.number(),
  reason: z.string().optional(),
});

const text = z.string().trim().min(1).max(2000);

export const observation = z.object({
  before: z.string(),
  after: z.string(),
  finding: text,
  conclusion: text,
  nextRule: text,
});

const lesson = observation.extend({
  evidence: z.array(z.string()),
  beforeSnapshot: z.string().nullable().optional(),
  afterSnapshot: z.string().nullable().optional(),
  beforeCommit: z.string().nullable(),
  afterCommit: z.string().nullable(),
});

const captured = z.object({
  snapshot: z.string(),
  at: z.string(),
  complete: z.boolean(),
  findings: z.array(
    z.object({
      id: z.string(),
      file: z.string(),
      symbol: z.string(),
      reason: z.string(),
    }),
  ),
});

const stored = z.object({
  settings: targets.extend({
    packs: z.array(z.string()).default([]),
    linters: z.array(z.string()).default([]),
  }),
  changes: z.array(change),
  lessons: z.array(lesson).default([]),
  capture: captured.nullable().default(null),
});

type State = z.infer<typeof stored>;

const manifest = stored.extend({ version: z.literal(1) }).strict();

function saveState(repo: Repo, state: State, shared: boolean) {
  const parsed = stored.parse(state);

  if (shared)
    writeJson(join(repo.root, teamFile), { version: 1, ...parsed }, true);
  else writeJson(join(repo.local, "quality-policy.json"), parsed);
}

export const edit = z
  .object({ revision: z.string(), settings: targets, reason: text.optional() })
  .strict();

export function qualityPolicy(repo: Repo) {
  const path = teamPath(repo.root);

  const state = (path
    ? readJson(path, manifest)
    : readJson(join(repo.local, "quality-policy.json"), stored)) ?? {
    lessons: [],
    capture: null,
    settings: {
      maxCrap: 30,
      minCoverage: 0,
      rules: defaults,
      securityRules: undefined,
      accessibilityRules: undefined,
      minAccessibilityScore: undefined,
      accessibilityPalette: undefined,
      minColorblindScore: undefined,
      minSecurityScore: undefined,
      omitDirectories: [],
      packs: [],
      linters: [],
    },
    changes: [],
  };

  return {
    ...state,
    shared: Boolean(path),
    revision: digest(JSON.stringify(state)),
    catalog,
    securityCatalog,
    accessibilityCatalog,
    analysisExclusions: repo.config.exclude,
    languages: languageCatalog().map(
      ({ id, core, extensions, bytes, linter }) => ({
        id,
        core,
        extensions,
        bytes,
        linter: linter?.name,
      }),
    ),
  };
}

export function projectSettings(repo: Repo) {
  let catalogError: string | undefined;

  try {
    refreshLanguageCatalog();
  } catch (error) {
    catalogError = "Could not refresh language packs: " + String(error);
  }

  return {
    ...qualityPolicy(repo),
    structure: repo.config.structure ?? null,
    catalogError,
  };
}

function operationalSelection(next: Targets, previous: Targets) {
  return next.operational === undefined
    ? previous.operational
    : next.operational;
}

export function updatePolicy(repo: Repo, input: z.infer<typeof edit>) {
  const current = qualityPolicy(repo);

  if (current.revision !== input.revision)
    throw Error("Settings changed. Reload before saving.");

  const settings = {
    ...input.settings,
    operational: operationalSelection(input.settings, current.settings),
    minColorblindScore:
      input.settings.minColorblindScore === undefined
        ? current.settings.minColorblindScore
        : input.settings.minColorblindScore,
    accessibilityPalette:
      input.settings.accessibilityPalette ??
      current.settings.accessibilityPalette,
    accessibilityRules:
      input.settings.accessibilityRules ?? current.settings.accessibilityRules,
    minAccessibilityScore:
      input.settings.minAccessibilityScore === undefined
        ? current.settings.minAccessibilityScore
        : input.settings.minAccessibilityScore,
    minSecurityScore:
      input.settings.minSecurityScore === undefined
        ? current.settings.minSecurityScore
        : input.settings.minSecurityScore,
    securityRules:
      input.settings.securityRules ?? current.settings.securityRules,
  };

  if (JSON.stringify(settings) === JSON.stringify(current.settings))
    return current;

  const before = enabled(current.settings);
  const after = enabled(settings);
  const added = after.filter((name) => !before.includes(name));
  const removed = before.filter((name) => !after.includes(name));

  const entry = {
    reason: input.reason,
    at: new Date().toISOString(),
    added,
    removed,
    maxCrap: settings.maxCrap,
    minCoverage: settings.minCoverage,
  };

  saveState(
    repo,
    {
      ...current,
      settings,
      changes: [entry, ...current.changes],
    },
    current.shared,
  );

  return qualityPolicy(repo);
}

function enabled(settings: Targets) {
  return [
    ...settings.rules,
    ...(settings.operational
      ? ["operational/" + digest(JSON.stringify(settings.operational))]
      : []),
    ...(settings.minColorblindScore == null
      ? []
      : ["colorblind/target:" + settings.minColorblindScore]),
    ...(settings.accessibilityPalette ?? []).map(
      (p) => "palette/" + p.label + " " + p.first + " " + p.second,
    ),
    ...(settings.minAccessibilityScore == null
      ? []
      : ["accessibility/target:" + settings.minAccessibilityScore]),
    ...(settings.accessibilityRules ?? accessibilityIds).map(
      (id) => "accessibility/" + id,
    ),
    ...(settings.minSecurityScore == null
      ? []
      : ["security/target:" + settings.minSecurityScore]),
    ...(settings.securityRules ?? securityIds).map((id) => "security/" + id),
    ...settings.omitDirectories.map((path) => "omit/" + path),
    ...settings.packs.map((id) => "pack/" + id),
    ...settings.linters.map((id) => "linter/" + id),
  ];
}

export async function applyPolicy(repo: Repo, input: z.infer<typeof edit>) {
  if (qualityPolicy(repo).revision !== input.revision)
    throw Error("Settings changed. Reload before saving.");
  await Promise.all(input.settings.packs.map(prepareLanguage));

  return updatePolicy(repo, input);
}

export const languageChange = z.object({
  project: z.string(),
  language: z.string(),
  enabled: z.boolean(),
  revision: z.string(),
  linter: z.boolean().optional(),
});

function toggle(ids: string[], id: string, on: boolean) {
  const set = new Set(ids);

  if (on) set.add(id);
  else set.delete(id);

  return [...set];
}

export function setLanguage(repo: Repo, q: z.infer<typeof languageChange>) {
  const pack = adapter(q.language);

  if (pack.core && !q.enabled)
    throw Error("Core languages are always enabled.");

  if (q.linter && (!pack.linter || !q.enabled))
    throw Error("Enable a language with a supported linter first.");
  const { settings } = qualityPolicy(repo);

  if (!pack.core) settings.packs = toggle(settings.packs, pack.id, q.enabled);

  if (q.linter !== undefined || !q.enabled)
    settings.linters = toggle(settings.linters, pack.id, q.linter === true);

  return applyPolicy(repo, { revision: q.revision, settings });
}

export function saveCapture(
  repo: Repo,
  revision: string,
  capture: State["capture"],
) {
  const state = qualityPolicy(repo);

  if (state.revision !== revision)
    throw Error("Settings changed. Reload before sharing.");
  saveState(repo, { ...state, capture }, true);

  return qualityPolicy(repo).revision;
}

export function saveLesson(
  repo: Repo,
  revision: string,
  input: z.infer<typeof lesson>,
) {
  const state = qualityPolicy(repo);

  if (state.revision !== revision)
    throw Error("Settings changed. Reload before recording.");

  const lessons = state.lessons.filter(
    (item) =>
      !(
        item.before === input.before &&
        item.after === input.after &&
        item.finding === input.finding
      ),
  );

  saveState(repo, { ...state, lessons: [input, ...lessons] }, state.shared);
}
