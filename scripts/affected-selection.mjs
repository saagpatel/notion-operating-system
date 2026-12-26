import { relative, resolve } from "node:path";

const npmFixtures = new Set([
	"tests/package-surface.test.ts",
	"tests/notion-runtime-generation-script.test.ts",
	"tests/audit-report.test.ts",
]);

// Vitest compares module IDs with forward slashes, including on Windows.
export async function discover(runner, paths, absolute = resolve) {
	const selected = new Map();
	const inputs = new Set(paths);
	// The write gate reads source files that Vitest cannot see as imports.
	const gate = "tests/write-gate.test.ts";
	const needsGate = [...inputs].some((path) => path.startsWith("src/"));
	if (needsGate) inputs.add(gate);
	try {
		for (const path of inputs) {
			runner.config.related = [absolute(path).replaceAll("\\", "/")];
			const specs = await runner.getRelevantTestSpecifications();
			if (!specs.length)
				throw new Error("No related tests for " + path + ". Run make check.");
			for (const spec of specs) selected.set(absolute(spec.moduleId), spec);
		}
	} finally {
		runner.config.related = undefined;
	}
	if (needsGate && !selected.has(absolute(gate)))
		throw new Error("Missing static write gate. Run make check.");
	return selected;
}

// Validate the whole batch before allowing any fixture to start.
export function startSelection(runner, selected, relativePath = relative) {
	const files = [...selected];
	for (const { moduleId: file } of files) {
		const name = relativePath(".", file).replaceAll("\\", "/");
		if (npmFixtures.has(name))
			throw new Error(name + " uses npm fixtures. Run make check.");
	}
	return runner.runTestSpecifications(files);
}
