---
"create-project-calavera": minor
---

`lint:types` now fails on an `oxlint-disable` or `eslint-disable` comment that names no rule or gives no reason after `--`, in the file, line, and next-line forms. Before, `suppression-needs-reason` read only `ast-grep-ignore` comments, so a linter finding could be silenced without saying why. The rule now also accepts a reason that starts with a slash, such as `-- /health must log`. The static rules are copied from `skills-autoresearch-typescript` at commit `c06e87f` (#1699, ADR-0036).

A project that Calavera manages gets the rule at its next apply. In a project that it does not manage, apply stops at the two changed files in `static-rules/` until you run it with `--force`. Preview that with `apply --dry-run --force`, because it also replaces other files Calavera writes.

`lint:types`, and `quality` with it, can then fail on comments that passed before. Add the rule and the reason: `// oxlint-disable-next-line <rule> -- <reason>`. The README shows what to do with generated files that start with a bare `/* eslint-disable */`.
