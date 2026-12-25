# One Writer, No Lies — standalone explainer

This directory contains the standalone DOM/CSS explainer for the shared deterministic simulation core and all six storyboard acts.

Compile the hand-written TypeScript with the repository's own TypeScript, from the repository root:

```sh
cd fable-explore/explainer && npx tsc
```

That command reproduces `dist/explainer.js`. Run `node check.mjs` afterward to exercise one reducer scenario per act headlessly.

`node check-page.mjs [path to a playwright index.mjs]` plays all six acts in a real browser at phone width, answers by keyboard, plays act 2 from start to end by keyboard alone, and opens the page once with scripts off. It uses Playwright's own Chromium, or the one named in `CHROMIUM`, and never starts Google Chrome. Playwright is not a dependency here; without it the check says so and stops. A path that does not work fails the check.
