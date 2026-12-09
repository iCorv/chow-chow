# ChowChow

A self-hosted recipe library, meal planner and shared grocery list for one household, with an AI kitchen assistant.

ChowChow is derived from [Norish](https://github.com/norish-recipes/norish) by Mike van Es and its contributors, forked at v0.28.0-beta and developed separately since. Like Norish it is licensed under the [GNU Affero General Public License v3.0](LICENSE): if you run a modified version as a network service, offer its source to the people who use it.

## What it adds to Norish

- **Assistant tab:** a chat that suggests recipes from the library by description, by pantry or from photos, plans meals and keeps a household memory.
- **Search at library scale:** pgvector embeddings and AI recipe profiles.
- **Metric at import:** every recipe is converted with AI to the owner's measurement system right after import, measured the way local cooks measure (grams, EL/TL), with a background sweep for the backlog.
- **Shopping lists:** all planned recipes combined into one list, merged with what is already on it and rounded to supermarket pack sizes.
- **Pantry from photos**, generated pictures for image imports, and JSON-LD images first for URL imports.

Not included: Norish's mobile app, docs site, landing page and browser extension.

## Run it

The image is `ghcr.io/icorv/chow-chow:<version>` (linux/amd64). It runs with PostgreSQL with pgvector (`pgvector/pgvector:pg18`), Valkey and Obscura; configure it with the environment variables in [.env.example](.env.example).

## Develop

pnpm workspaces and Turborepo, Node 26. See [AGENTS.md](AGENTS.md) for the layout and [CONTRIBUTING.md](CONTRIBUTING.md) for the architecture and the gates (`pnpm lint`, `pnpm typecheck`, `pnpm test:run`, `pnpm build`).

## Release

Push a tag `v<version>` from `main`; `.github/workflows/image.yml` builds and pushes `ghcr.io/icorv/chow-chow:<version>` and `:latest`.
