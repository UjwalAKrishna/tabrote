# Contributing to tabrote

Thanks for considering a contribution. This document covers local setup, the branch and commit conventions, and how to open a pull request.

## Setup

Requirements: Node.js 22.18 or newer and npm.

```sh
git clone https://github.com/UjwalAKrishna/tabrote.git
cd tabrote
npm ci
```

Before opening a pull request, run the same checks CI runs:

```sh
npm run lint
npm run typecheck
npm test
npm run build
npx playwright install chromium
npm run test:e2e
```

All must pass. The browser tests use ports 18800 to 18899. Set `CHANNEL=msedge` or `CHANNEL=chrome` to try another installed browser.

## Branches

Branch from `develop` and use one of these prefixes, followed by a short kebab-case description:

- `feat/` for new behaviour
- `fix/` for bug fixes
- `core/` for foundational repository and tooling work
- `docs/` for documentation changes
- `chore/` for maintenance that does not change behaviour
- `refactor/` for internal restructuring without behaviour changes

Example: `fix/select-in-iframe`.

## Commits

Commits follow [Conventional Commits](https://www.conventionalcommits.org/):

```
<type>(<scope>): <short imperative summary>
```

- Keep each commit to one logical change.
- Use a lower-case subject with no trailing full stop.
- Add a body only when the reason for the change is not obvious from the subject.

Examples:

```
feat(automa): convert the hover block
fix(page): find labels inside shadow roots
docs(readme): explain secret inputs
```

## Pull requests

- Open pull requests against `develop`, not `main`.
- Keep pull requests focused. Split unrelated changes into separate pull requests.
- Describe what changed and how you tested it. The pull request template lists the expected sections.
- Make sure CI passes on Linux, macOS and Windows before requesting review.

## Scope

tabrote is intentionally small. Features outside [SPEC.md](SPEC.md) are unlikely to be accepted, and nothing that needs a server or hides automation from a site will be. Open an issue to discuss a proposal before writing code.

A change to the permissions or the content security policy in `scripts/build.mjs` needs its own pull request that explains why.

The Automa importer is written from exported files only. Please do not contribute code taken from Automa, whose licence does not fit this project.

## Conduct

Participation in this project is governed by the [Code of Conduct](CODE_OF_CONDUCT.md).
