# Contributing

Thank you for helping. This document covers the workflow and the rules that every change must meet.

## Setup

Node 24 (see `.node-version`) and pnpm 10. Then:

```sh
pnpm install
pnpm check && pnpm test && pnpm build
```

`pnpm dev` serves the standalone page; `pnpm e2e` runs the headless-Chrome checks against
`pnpm preview`.

## Changes to detection

- Add or extend a fixture in `fixtures/build.mjs` for every new failure mode. Fixtures are written
  by hand, deterministic, dependency-free and contain only fictional data. Run
  `pnpm fixtures:build`, commit the PDF, `manifest.json` and the new `expected.json` entry.
- Keep `expected.json` honest: it records what the checker does today, verified in Node and in
  Chrome.
- Any parse, render, timeout or resource error must leave the check `incomplete` or `failed`, which
  makes the result _Could not verify_. A failing check may never be hidden by a successful one.
- Prefer evidence over inference. A finding needs a `confidence` value that matches how it was
  found: `rendered`, `structural`, `pattern` or `literal`.

## Wording rules

The checker reports coverage, not assurance. Text shown to users, exported statements, README and
comments must not claim completeness or assurance: no words that promise a file is clean, no
percentages of certainty, no language of attestation or regulatory conformity, no promise that
nothing can leak.
The exact forbidden list lives in `tests/helpers/banned-words.ts`; `tests/banned-words.test.ts`
enforces it across the repository and `scripts/e2e-cdp.mjs` checks the rendered page. The record
the checker produces is called a coverage statement.

Other conventions: "automatic" means detection proposes and a person decides; "offline" means
nothing is uploaded and the page keeps working without a connection once loaded; no accuracy,
performance or batch-size claims without a reproducible measurement in the repository.

## Code

- TypeScript strict mode, `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess` are on.
- Core and check modules must stay free of DOM and Node dependencies; the browser and Node
  environments are injected (`src/core/env.ts`).
- Run `pnpm check` (types, ESLint, Prettier) and `pnpm test` before opening a pull request.
- Keep the bundle self-contained: no external scripts, fonts or telemetry.

## Licence of contributions

By contributing you agree that your contributions are licensed under the Apache License 2.0 that
covers this project (fixtures under CC BY 4.0).
