# Using OpenJobs

For job search or application tasks read [the OpenJobs skill](skills/openjobs/SKILL.md) and the guides it links in `skills/openjobs/references`. For an installed package use `./node_modules/.bin/openjobs` from the project root or `openjobs` on PATH. Only a source checkout contains `src/`. In a checkout run `bun install --frozen-lockfile`, then `node src/cli.ts`. Use `--json` and a private `--home`. A demo must stay offline. The optional cloud service is separate.

For code changes use Node 24 and Bun. Run `bun run typecheck`, `bun run test` and `bun run build`. Keep local commands independent of credentials or network access except explicit feed searches and `openjobs verify`. Test hosted features with synthetic data and mock responses. Never check in candidate data, private links, config directories, API keys or build output.
