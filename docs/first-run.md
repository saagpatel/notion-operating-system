# First Run

This guide is the fast path for getting `Notion Operating System` working safely on a new machine.

## 1. Install

Use Node.js 26 (26.11.1 or later) and npm 11.21.0, as named in `.node-version` and `package.json`.

```bash
npm ci
```

`npm ci` builds the CLI. From this checkout, use `node dist/src/cli.js` wherever the examples below show `notion-os`.

## 2. Set up the primary profile's env file

The tracked primary profile uses `.env`. Create it from the template if it is missing.
Only the owner can read or write credential files created with `install -m 600`.

```bash
test -e .env || install -m 600 .env.example .env
```

Set or confirm `NOTION_TOKEN` in `.env` so the sandbox doctor can compare the two tokens. Optional credentials include `GITHUB_TOKEN` and the other provider tokens listed in `.env.example`.

## 3. Pick or confirm the active profile

Phase 3 adds workspace profiles.

- `config/profiles.json` lists the available profiles
- `config/profiles/<name>.json` defines the env file, destinations file, and control-tower file for that profile
- if the repo has not been migrated yet, the CLI still synthesizes an implicit `default` profile around the legacy layout

Helpful commands:

```bash
notion-os profiles list
notion-os profiles show
```

If you want to materialize the legacy layout into explicit profile files:

```bash
notion-os profiles migrate --write
```

The repo already includes a tracked `sandbox` profile descriptor and profile-owned JSON files. To make it usable on your machine, add a local env file for it:

```bash
test -e .env.sandbox || install -m 600 .env.example .env.sandbox
```

Set `NOTION_PROFILE=sandbox` in `.env.sandbox` or remove the `NOTION_PROFILE=` line. A blank assignment overrides `--profile sandbox` during startup and makes doctor select the default profile.

Set `NOTION_TOKEN` in `.env.sandbox` to a separate integration's token and point `config/profiles/sandbox/destinations.json` and the other sandbox target IDs at its workspace. Pass `--profile sandbox` on each sandbox command because the CLI selects the profile before it reads that profile's env file.

```bash
notion-os --profile sandbox profiles show
notion-os --profile sandbox doctor --json
```

Before continuing, verify that `runtime.profile.name` is `sandbox` and that `checks` includes both `sandbox-token-isolation` and `sandbox-target-isolation` with status `pass`.

The sandbox doctor now enforces that rule. It fails when:

- the sandbox token matches the primary token
- sandbox Notion target refs overlap the primary profile
- an env override like `NOTION_DESTINATIONS_PATH` masks the sandbox-owned destinations file

If you need to recreate the sandbox profile files from scratch, you can still use:

```bash
notion-os profiles clone --source default --target sandbox --write
notion-os profiles bootstrap --target sandbox --write
```

The recommended extra profile is `sandbox`. Use it as the proving environment before live changes to governance, signals, rollout, control-tower, or profile-lifecycle flows.

If your shell exports path overrides like `NOTION_DESTINATIONS_PATH`, remember that those environment variables win over the profile descriptor values. Unset them when you want a named profile to use only its own tracked config paths.

## 4. Check destination config

Make sure the active profile points at a destinations file with the aliases you expect.

Helpful command:

```bash
npm run destinations:check -- --profile sandbox
```

## 5. Run doctor

Use the doctor command before any live write:

```bash
npm run doctor -- --profile sandbox
```

This checks:

- Node version
- runtime config
- `.env` presence
- active profile selection and resolved profile paths
- destination config presence and schema validity
- Notion token presence
- Notion token access where possible
- destination reachability where possible

If you want machine-readable output:

```bash
npm run doctor -- --profile sandbox --json
```

## 6. Run the full verify gate

Before you trust a fresh setup for regular work, run:

```bash
npm run verify
```

That covers typecheck, tests, and the built package path.

For risky operational workflow changes, also rehearse from the sandbox profile before using live production state.

## 7. First dry-run publish

Start with a dry run instead of a live write:

```bash
npm run publish:notion -- --profile sandbox --destination weekly_reviews --file examples/content/weekly-review.md --dry-run
```

Or use a request file:

```bash
npm run publish:notion -- --profile sandbox --request ./examples/requests/weekly_review.dry-run.json
```

## 8. First live publish

Only switch to live after the dry run looks correct:

```bash
npm run publish:notion -- --profile sandbox --destination weekly_reviews --file examples/content/weekly-review.md --live
```

## 9. Explore the CLI

The installable CLI name is `notion-os`, and the in-repo `tsx src/cli.ts ...` entrypoint still works too.

```bash
notion-os --help
notion-os --profile default doctor
notion-os control-tower --help
notion-os execution --help
notion-os intelligence --help
notion-os signals --help
notion-os governance --help
notion-os rollout --help
```

## 10. Optional local pre-commit hook

If you want a fast local guardrail before commits:

```bash
npm run hooks:install
```

The hook is intentionally light. It rejects staged machine-local artifacts like `.env`, `logs/`, `tmp/`, `dist/`, and `node_modules/`, then runs `npm run typecheck`.

## 11. Logs and run summaries

Shared CLI commands now write lifecycle events and run summaries to the active log directory.

- default log location: `./logs`
- override with `NOTION_LOG_DIR`
- confirm the resolved sandbox log path in the doctor report: `npm run doctor -- --profile sandbox` (`Log dir:`)

## Safety defaults

- Dry-run first unless you intentionally want a live write
- Prefer destination aliases over raw Notion IDs
- Use the right workspace profile before any write
- Use `doctor` on a fresh machine before writing
- Treat portfolio-wide sync commands as explicit operator actions, not automatic follow-ups
