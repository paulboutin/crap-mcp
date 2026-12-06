# Working on crap-mcp

Use this server on its own source. In a fresh checkout run `npm ci && npm run build` first.
Before editing, save the current scan's snapshot ID (especially in a dirty worktree).
The development review, backlog triage, application security and accessibility review skills are in .agents/skills/.

Run `npm run check` before finishing. It lints with every generic vendored anti-slop rule,
builds TypeScript, records designated-suite coverage, and launches the built server over
stdio to inspect, scan and review itself. Set CRAP_BASE to your starting commit for the
CLI gate; use review_changes with the saved snapshot for existing uncommitted changes.
Keep missing evidence explicit. Do not weaken the risk thresholds to make CI pass.

For behavioral fixes, demonstrate the failing case in a regression test before the
repair and its passing result afterward. Fix the responsible API, lifecycle or
validation boundary. A comment, suppression or instruction for the next agent is
not a repair. Update this file when the contributor workflow changes, with the
command or check that enforces the requirement; keep detailed rationale in docs/.
Ordinary source comments are rejected by `crap/no-comments`. Legal notices and
the narrow functional directives listed in README.md are allowed. Replace type
assertions with checked narrowing or precise types; `crap/no-unchecked-type-assertion`
allows const assertions. Run `node --test test/comment-policy.test.ts` when changing
these rules, then the full `npm run check`. Scheduling restrictions are opt-in.

The `structure` policy in `.crap.json` enforces source locations and nonblank-line
limits through `npm run check`. Production files have a 400-line limit; tests have
an 800-line limit. Existing oversized files have exact baseline allowances: do not
grow them, lower their allowances as they shrink, and remove entries once the files
meet the normal limit. Renamed files do not inherit allowances. Keep new source in
the allowed directories. Do not compress formatting or split into numbered parts
to pass; separate responsibilities and verify behavior. Run
`node --test test/structure.test.ts` when changing this policy or its checker.
The designated suite runs at most two test files concurrently to bound contention
between its child-process and restart tests. Keep their timeout assertions intact.

End each coding session by calling review_changes with the starting snapshot and
format="markdown". Render its score heading and tables directly in the reply. Include its session score or unrated reason, evidence counts and
a representative before/after CRAP score in the user-visible reply. If MCP is
unavailable in the host, run npm run summary -- --markdown --snapshot <id> instead.
