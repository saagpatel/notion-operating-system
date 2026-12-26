import { win32 } from "node:path";
import { expect, it, vi } from "vitest";
import { discover, startSelection } from "../scripts/affected-selection.mjs";

it.each([
	"package-surface",
	"notion-runtime-generation-script",
	"audit-report",
])(
	"refuses a mixed Windows selection containing %s before running anything",
	(fixture) => {
		const runner = { runTestSpecifications: vi.fn() };
		const ordinary = { moduleId: win32.resolve("tests", "cli.test.ts") };
		const blocked = { moduleId: win32.resolve("tests", fixture + ".test.ts") };
		expect(() =>
			startSelection(runner, [ordinary, blocked], win32.relative),
		).toThrow(/uses npm fixtures/);
		expect(runner.runTestSpecifications).not.toHaveBeenCalled();
		startSelection(runner, [ordinary], win32.relative);
		expect(runner.runTestSpecifications).toHaveBeenCalledExactlyOnceWith([
			ordinary,
		]);
	},
);

it("discovers Windows test paths and source importers using Vitest module IDs", async () => {
	const ordinary = { moduleId: "C:/repo/tests/cli.test.ts" };
	const importer = { moduleId: "C:/repo/tests/external-signal-sync.test.ts" };
	const gate = { moduleId: "C:/repo/tests/write-gate.test.ts" };
	const graph = new Map([
		[gate.moduleId, [gate]],
		[ordinary.moduleId, [ordinary]],
		["C:/repo/src/notion/external-signal-sync.ts", [importer]],
	]);
	const runner = {
		config: { related: undefined as string[] | undefined },
		async getRelevantTestSpecifications() {
			return graph.get(this.config.related?.[0] ?? "") ?? [];
		},
	};
	const selected = await discover(
		runner,
		["tests/cli.test.ts", "src/notion/external-signal-sync.ts"],
		(path) => win32.resolve("C:/repo", path),
	);
	const runTestSpecifications = vi.fn();
	startSelection({ runTestSpecifications }, selected.values(), win32.relative);
	expect(runTestSpecifications).toHaveBeenCalledExactlyOnceWith([
		ordinary,
		importer,
		gate,
	]);
	const windows = (path: string) => win32.resolve("C:/repo", path);
	const testsOnly = await discover(runner, ["tests/cli.test.ts"], windows);
	expect([...testsOnly.values()]).toEqual([ordinary]);
	graph.set(gate.moduleId, [ordinary]);
	await expect(
		discover(runner, ["src/notion/external-signal-sync.ts"], windows),
	).rejects.toThrow(/Missing static write gate/);
	expect(runner.config.related).toBeUndefined();
});

it("executes exact specs without expanding a case-insensitive filename filter", () => {
	const selected = { moduleId: "tests/AUDIT-REPORT.test.ts" };
	const blocked = { moduleId: "tests/audit-report.test.ts" };
	const runner = {
		start: vi.fn(() => [selected, blocked]),
		runTestSpecifications: vi.fn(),
	};
	startSelection(runner, [selected]);
	expect(runner.start).not.toHaveBeenCalled();
	expect(runner.runTestSpecifications).toHaveBeenCalledExactlyOnceWith([
		selected,
	]);
});
