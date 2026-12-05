import { defineRule, eslintCompatPlugin } from "@oxlint/plugins";
import type { ESTree, SourceCode, Scope } from "@oxlint/plugins";

const guidance =
  "Fix the underlying code and add a regression test for the observed failure. Update the project's AGENTS.md only for durable workflow or verification requirements; do not leave a repair instruction for the next agent.";

function permittedComment(comment: ESTree.Comment) {
  const value = comment.value.trim();

  if (comment.type === "Shebang") return true;

  return [
    /^(?:\*\s*)?(?:@license\b|@preserve\b|Copyright\b|SPDX-License-Identifier:)/i,
    /^[#@]\s*sourceMappingURL=\S+$/,
    /^[#@]__PURE__$/,
    /^prettier-ignore$/,
    /^\/\s*<reference\s+(?:types|path|lib)=["'][^"']+["']\s*\/>$/,
    /^(?:\*\s*)?@jsx(?:ImportSource\s+\S+|Runtime\s+(?:automatic|classic))\s*$/,
    /^@ts-check$/,
  ].some((pattern) => pattern.test(value));
}

const noComments = defineRule({
  meta: {
    type: "problem",
    schema: [],
    messages: {
      comment:
        "Ordinary source comments are disabled by project policy. Express intent in names and APIs, preserve reference material in project documentation, and encode behavior in tests. " +
        guidance,
    },
  },
  createOnce(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          if (!permittedComment(comment))
            context.report({ loc: comment.loc, messageId: "comment" });
        }
      },
    };
  },
});

const noUncheckedAssertion = defineRule({
  meta: {
    type: "problem",
    schema: [],
    messages: {
      assertion:
        "A type assertion does not verify a value, and a SAFETY comment is not evidence. Use checked narrowing, a validated boundary, or a precise API return type. " +
        guidance,
    },
  },
  createOnce(context) {
    const check = (node: ESTree.TSAsExpression | ESTree.TSTypeAssertion) => {
      const type = node.typeAnnotation;

      if (
        type.type === "TSTypeReference" &&
        type.typeName.type === "Identifier" &&
        type.typeName.name === "const"
      )
        return;

      context.report({ node, messageId: "assertion" });
    };

    return { TSAsExpression: check, TSTypeAssertion: check };
  },
});

const schedulers = new Set([
  "setTimeout",
  "setInterval",
  "requestAnimationFrame",
  "requestIdleCallback",
]);

const globals = new Set(["window", "globalThis", "self", "global"]);

function ambient(source: SourceCode, node: ESTree.IdentifierReference) {
  let scope: Scope | null = source.getScope(node);

  while (scope) {
    const binding = scope.set.get(node.name);

    if (binding) return binding.defs.length === 0;
    scope = scope.upper;
  }

  return true;
}

function schedulingCall(source: SourceCode, node: ESTree.CallExpression) {
  const callee = node.callee;

  if (callee.type === "Identifier")
    return schedulers.has(callee.name) && ambient(source, callee);

  if (callee.type !== "MemberExpression") return false;
  const object = callee.object;

  if (object.type !== "Identifier" || !globals.has(object.name)) return false;
  const property = callee.property;

  const name = callee.computed
    ? property.type === "Literal"
      ? property.value
      : null
    : property.type === "Identifier"
      ? property.name
      : null;

  return schedulers.has(String(name)) && ambient(source, object);
}

const noAmbientScheduling = defineRule({
  meta: {
    type: "problem",
    schema: [],
    messages: {
      scheduling:
        "This project prohibits direct ambient scheduling. Express ordering through the owning lifecycle, state transition, completion event, or an explicit scheduler API with cancellation. A delay or explanatory comment does not prove readiness. " +
        guidance,
    },
  },
  createOnce(context) {
    return {
      CallExpression(node) {
        if (schedulingCall(context.sourceCode, node))
          context.report({ node, messageId: "scheduling" });
      },
    };
  },
});

export default eslintCompatPlugin({
  meta: { name: "crap" },
  rules: {
    "no-comments": noComments,
    "no-unchecked-type-assertion": noUncheckedAssertion,
    "no-ambient-scheduling": noAmbientScheduling,
  },
});
