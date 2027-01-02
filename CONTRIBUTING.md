# Contributing

Thanks for taking the time to improve this project. The maintained runtime is
the Docker WebUI, so contributions should keep the Docker deployment path
working first.

## Local Setup

Requirements:

- Node.js 24
- npm
- Docker, when validating image builds or Compose behavior

Install dependencies (this also runs the `prepare` script to install the local
`pre-commit` Git hook via `simple-git-hooks` and `lint-staged`; CI and Docker
builds use `npm ci --ignore-scripts` to skip hook installation):

```bash
npm ci
```

The repository includes an `.editorconfig` aligned with `@antfu/eslint-config`
(UTF-8, LF, 2-space indentation, tabs in `Makefile`, preserved trailing spaces
in `*.md`). When you commit staged changes, the `pre-commit` hook runs strict
ESLint (`--max-warnings 0`) on staged JS/TS/Vue/config files and runs
`npm run type-check` whenever TypeScript, Vue, or `tsconfig.*.json` files change.

Run the main quality checks:

```bash
npm run lint
npm run lint:fix
npm run type-check
npm test
npm run audit:prod
```

`npm run lint` enforces `--max-warnings 0` across `src/`, `test/`,
`eslint.config.mjs`, and `vite.config.ts` (`npm run lint:fix` applies autofixes
over the same targets). `npm run type-check` checks `tsconfig.docker.json`,
`tsconfig.webui.json`, and `tsconfig.node.json` (`vite.config.ts`). `npm test`
runs the lightweight contract tests and then `npm run build:docker`, including
the Vite-built Docker WebUI assets. `npm run audit:prod` runs
`npm audit --omit=dev --audit-level=high` against production dependencies. CI
also builds the Docker image and runs an offline container smoke test verifying
`GET /api/auth/status`, `GET /`, the built-in `HEALTHCHECK`, and graceful
`SIGTERM` shutdown before publishing.

Dependency security is split into two automated workflows:

- `.github/workflows/dependency-security.yml` runs `actions/dependency-review-action`
  on pull requests targeting `master` to block newly introduced `high`/critical
  runtime vulnerabilities without blocking unrelated PRs, and runs
  `npm run audit:prod` on a weekly schedule and via `workflow_dispatch`.
- `.github/dependabot.yml` opens weekly grouped update PRs for `docker`,
  `github-actions`, and `npm` targeting `master`.

To reproduce the container smoke test locally after building the image:

```bash
docker build -t douyu-keep-just-works:smoke-local .
docker run -d --name douyu-smoke-local -p 127.0.0.1:51417:51417 douyu-keep-just-works:smoke-local
curl -fsS http://127.0.0.1:51417/api/auth/status
curl -fsSI http://127.0.0.1:51417/
docker inspect --format '{{.State.Health.Status}}' douyu-smoke-local
docker kill --signal=SIGTERM douyu-smoke-local && docker wait douyu-smoke-local
docker rm -f douyu-smoke-local
```

## Docker-First Development

- Shared Douyu logic belongs in `src/core/`.
- Docker WebUI, Express routes, scheduler wiring, config file IO, and logs
  belong in `src/docker/`.
- Docker WebUI source lives in `src/docker/webui/` and is built by Vite
  into `build/docker/docker/webui/`.
- The Docker image must continue to build with `npm run build:docker`.
- Do not add Electron, Yarn desktop release, or renderer packaging work unless
  desktop support is explicitly restored.

## Pull Requests

Before opening a pull request:

- Keep the change focused and explain the user-visible impact.
- Run lint, type-check, and test checks (`npm test` covers `build:docker`).
- Update README, CHANGELOG, or examples when behavior changes.
- Call out any config shape or migration impact.
- Include WebUI screenshots for visual changes.

Do not create release commits, git tags, GitHub releases, or publish Docker
images from a normal contribution branch.

## Release Process

Write CHANGELOG entries in Chinese. When a release tag is pushed, the release
workflow creates the GitHub Release with `--generate-notes` if it does not
exist, using merged PR titles; edit the generated release notes afterward when
a curated Chinese summary is needed.

Maintainers should use the standard `npm version <version>` release flow so
package metadata, lockfile metadata, the release commit, and the git tag stay in
sync.

Before running `npm version`, update `CHANGELOG.md` with the dated release
notes and commit any changelog or release-prep changes that should be part of
the release. For a changelog-only prep commit:

```bash
git add CHANGELOG.md
git commit -m "chore: prepare release <version>"
```

Confirm the working tree is clean, then run the local release checks. Do not
use `npm version --force`; if npm reports a dirty working tree, stop and commit
or stash the pending changes first.

```bash
git status --short
npm run lint
npm run type-check
npm test
npm run audit:prod
```

Create the package metadata changes, release commit, and tag from that clean
tree:

```bash
npm version <version> -m "chore: release %s"
```

After npm creates the release commit and tag, push the branch and tag
separately:

```bash
git push origin master
git push origin v<version>
```

The release tag must use `vX.Y.Z` or `VX.Y.Z`. Pushing the tag triggers the
Docker release workflow, which publishes the version tag and `latest`. After
the multi-architecture image is available, the same workflow builds the fnOS
FPK and attaches it with a checksum to the tag's GitHub Release.

## Reporting Bugs

For login, cookie, or task failures, include:

- Docker image tag
- Deployment method, such as Docker Compose or another container platform
- Sanitized logs
- Which task failed
- Whether manual cookies or QR login is used
- Relevant cron/config shape with secrets removed

Never paste Douyu cookies, WebUI passwords, or a raw
`config.json` file into a public issue.

## Requesting Features

Describe the problem first, then the behavior you want. For Docker or WebUI
changes, include the expected deployment or screen flow.
