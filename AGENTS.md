# AGENTS.md

## Programmatic capability parity

- For each meaningful user-visible data read or domain action, provide a documented, typed, tested programmatic equivalent where appropriate. Share domain logic, validation, and authorization across callers. Do not weaken authorization, expose privileged operations outside existing authorization/trust boundaries, or add endpoints for presentation-only behavior. New features should demonstrate parity or document a concise rationale.
- Somaris uses the existing trusted-LAN HTTP API/MCP boundary; preserve current route access and operation-specific protections.

## Fallow changed-code audit

Somaris dashboard TypeScript, browser service worker, and UI tests. Keep Rust and existing UI checks unchanged. Compiled `ui/*.mjs` modules are excluded; analyze their `.mts` sources instead.

After staging JavaScript or TypeScript changes, run `npm ci` if needed and `npm run fallow:audit -- --staged` using the lockfile-installed tool. Review new findings; fix or explain them and report the verdict before committing. If the audit cannot run, say so; do not suppress findings or substitute a global tool. Continue running the existing tests, type checks, and security checks.


Before pushing or declaring the PR ready, also audit the full proposed PR delta (including previously committed changes), using the same installed tool and scope. Set `TARGET_BRANCH` to the actual PR target branch before running the commands (for example, `main`). Refresh the target branch and obtain its merge base with your branch; from the repository root run:

```sh
: "${TARGET_BRANCH:?Set TARGET_BRANCH to the actual PR target branch}" &&
  git fetch --no-tags origin "refs/heads/$TARGET_BRANCH" &&
  base=$(git merge-base HEAD FETCH_HEAD) &&
  npm run fallow:audit -- --base "$base"
```

Do not confuse a successful staged audit with a clean full-PR audit. Report the actual verdict (clean, warnings, introduced findings, or execution error), distinguishing new findings from inherited findings. Fix or explain new findings without weakening tests or adding broad suppressions; if the target or audit cannot be resolved, report that limitation instead of claiming a pass. CI reporting is advisory; its green job status alone is not proof of a clean audit.

CI runs the same advisory audit against the actual pull request merge base. A reported finding is advisory; an execution error is reported separately. This does not replace or change existing required checks.
