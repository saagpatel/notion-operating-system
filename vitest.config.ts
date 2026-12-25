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
			// Measured on 2026-12-24. Raise these when coverage rises; never lower.
			thresholds: {
				statements: 35.88,
				branches: 33.77,
				functions: 38.46,
				lines: 35.92,
				"src/publishing/publisher.ts": { lines: 63.63 },
				"src/utils/markdown.ts": { lines: 89.02 },
				"src/notion/weekly-refresh.ts": { lines: 37.31 },
				"src/internal/notion-maintenance/notion-hygiene-pass.ts": {
					lines: 11.26,
				},
				"src/cli/core-commands.ts": { lines: 56.14 },
			},
		},
	},
});
