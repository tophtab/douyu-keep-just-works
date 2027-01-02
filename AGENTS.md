# AGENTS.md

This repository's maintained runtime is the Docker WebUI (`src/docker/` + `src/core/`). Keep local verification in parity with `.github/workflows/docker.yml`, `.github/workflows/fnos-fpk.yml`, and `.github/workflows/dependency-security.yml`.

## Local Setup

- Node.js 24 (`npm ci` installs dependencies and activates the `simple-git-hooks` `pre-commit` hook via `prepare`; CI and Docker use `npm ci --ignore-scripts`)
- `.editorconfig` matches `@antfu/eslint-config` (UTF-8, LF, 2-space indent, tabs in `Makefile`, preserved trailing spaces in `*.md`)
- Docker (for image build and container smoke verification)
- Optional static analysis tools: `actionlint` and `shellcheck`

## Standard Validation Commands

Run these checks before opening or updating a pull request:

```bash
npm run lint
npm run type-check
npm run test:contracts
npm run build:docker
npm run audit:prod
```

Notes:
- `npm run lint` enforces `--max-warnings 0` across `src/`, `test/`, `eslint.config.mjs`, and `vite.config.ts`; use `npm run lint:fix` to apply autofixes locally.
- `npm run type-check` validates `tsconfig.docker.json`, `tsconfig.webui.json`, and `tsconfig.node.json` (`vite.config.ts`).
- `npm test` runs `npm run test:contracts && npm run build:docker` (self-contained, including `vue-tsc`).
- `npm run audit:prod` runs `npm audit --omit=dev --audit-level=high` (mirrors the scheduled/manual `audit-prod` job in `.github/workflows/dependency-security.yml`; PRs run incremental `actions/dependency-review-action` instead of blocking `docker.yml`).
- In CI (`docker.yml` `validate` job), `npm run type-check` runs first and `npm run build:docker:emit` compiles the WebUI bundle (`build:webui:bundle`) and Docker TypeScript output without repeating `vue-tsc`.

## Workflow & Shell Static Checks

When editing `.github/workflows/*.yml` or `packaging/fnos/**`:

```bash
actionlint
bash -n packaging/fnos/cmd/*
shellcheck packaging/fnos/cmd/*
```

CI runs `actionlint` (with integrated `shellcheck` on inline Bash) in `.github/workflows/docker.yml` (`validate`), and runs `bash -n` + `shellcheck` on `packaging/fnos/cmd/*` in `.github/workflows/fnos-fpk.yml` (`validate-package`).

## Docker Image & Offline Container Smoke Test

When editing `Dockerfile`, `package.json`, `package-lock.json`, build configs, or `src/**`, build the image and verify offline container startup, `/api/auth/status`, `/`, `HEALTHCHECK`, and graceful `SIGTERM` shutdown:

```bash
docker build -t douyu-keep-just-works:smoke-local .
docker run -d --name douyu-smoke-local -p 127.0.0.1:51417:51417 douyu-keep-just-works:smoke-local
curl -fsS http://127.0.0.1:51417/api/auth/status
curl -fsSI http://127.0.0.1:51417/
docker inspect --format '{{.State.Health.Status}}' douyu-smoke-local
docker kill --signal=SIGTERM douyu-smoke-local && docker wait douyu-smoke-local
docker rm -f douyu-smoke-local
```

## Security & Workflow Guardrails

- Pin every external GitHub Action in `.github/workflows/*.yml` to a full 40-character commit SHA with a trailing `# vX.Y.Z` version comment.
- Keep top-level `permissions: contents: read` (or `{}` for `stitch-auto-merge.yml`) and declare explicit `timeout-minutes` on every runner job.
- Pass GitHub context values into shell `run:` blocks via `env:` instead of direct `${{ ... }}` interpolation.
- Keep `.github/dependabot.yml` covering `docker`, `github-actions`, and `npm` targeting `master` with weekly grouped updates.
