import { relative } from "node:path";

const npmFixtures = new Set([
	"tests/package-surface.test.ts",
	"tests/notion-runtime-generation-script.test.ts",
	"tests/audit-report.test.ts",
]);

// Validate the whole batch before allowing any fixture to start.
export function startSelection(runner, selected, relativePath = relative) {
	const files = [...selected];
	for (const file of files) {
		const name = relativePath(".", file).replaceAll("\\", "/");
		if (npmFixtures.has(name))
			throw new Error(name + " uses npm fixtures. Run make check.");
	}
	return runner.start(files);
}
