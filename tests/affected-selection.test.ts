import { win32 } from "node:path";
import { expect, it, vi } from "vitest";
import { startSelection } from "../scripts/affected-selection.mjs";

it.each([
	"package-surface",
	"notion-runtime-generation-script",
	"audit-report",
])(
	"refuses a mixed Windows selection containing %s before running anything",
	(fixture) => {
		const runner = { start: vi.fn() };
		const ordinary = win32.resolve("tests", "cli.test.ts");
		const blocked = win32.resolve("tests", fixture + ".test.ts");
		expect(() =>
			startSelection(runner, [ordinary, blocked], win32.relative),
		).toThrow(/uses npm fixtures/);
		expect(runner.start).not.toHaveBeenCalled();
		startSelection(runner, [ordinary], win32.relative);
		expect(runner.start).toHaveBeenCalledExactlyOnceWith([ordinary]);
	},
);
