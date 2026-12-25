import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		include: ["tests/**/*.test.ts"],
		exclude: ["dist/**", "node_modules/**"],
		coverage: {
			// Only used with --coverage (npm run mutation:check does this).
			provider: "v8",
			// The files that hold the safety checks for Notion pages.
			include: [
				"src/publishing/publisher.ts",
				"src/utils/markdown.ts",
				"src/notion/weekly-refresh.ts",
				"src/internal/notion-maintenance/notion-hygiene-pass.ts",
				"src/cli/core-commands.ts",
			],
			reporter: ["text-summary"],
			// Measured on 2026-12-24 and rounded down, so that removing covered code does not
			// trip them. Raise these when coverage rises; never lower.
			thresholds: {
				statements: 35,
				branches: 33,
				functions: 38,
				lines: 35,
				"src/publishing/publisher.ts": { lines: 63 },
				"src/utils/markdown.ts": { lines: 89 },
				"src/notion/weekly-refresh.ts": { lines: 37 },
				"src/internal/notion-maintenance/notion-hygiene-pass.ts": {
					lines: 11,
				},
				"src/cli/core-commands.ts": { lines: 56 },
			},
		},
	},
});
