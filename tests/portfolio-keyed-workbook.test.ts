import { test, expect } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, rm } from "node:fs/promises";
import { loadWorkbookRows } from "../src/portfolio-audit/keyed-workbook.js";
import {
	createWorkbook,
	writeWorkbookFile,
} from "../src/workbooks/file-workbook.js";
test("workbook keys require one literal owner across plain and formatted text", async () => {
	const dir = await mkdtemp(join(tmpdir(), "book-"));
	try {
		const file = join(dir, "book.xlsx");
		const formatted = {
			richText: [{ text: "k-" }, { text: "1", font: { bold: true } }],
		};
		for (const mode of ["unique", "duplicate", "blank", "formula", "missing"]) {
			const book = createWorkbook();
			book.addWorksheet("Projects").addRows([
				[
					"Project Name",
					"Status",
					mode === "missing" ? "Other" : "Project Key",
				],
				["Alpha", "Ready", formatted],
				["Beta", "Paused", "k-2"],
				[
					"Gamma",
					"Unknown",
					mode === "duplicate"
						? "k-1"
						: mode === "formula"
							? { formula: '"k-1"', result: "k-3" }
							: mode === "blank"
								? null
								: "k-3",
				],
			]);
			await writeWorkbookFile(book, file);
			const result = await loadWorkbookRows(file);
			expect(result.get("Alpha", "k-1")?.Status).toBe(
				["unique", "blank"].includes(mode) ? "Ready" : undefined,
			);
			expect(result.get("Alpha", "k-2")).toBeUndefined();
			expect(result.get("Beta", "k-2")?.Status).toBe(
				["formula", "missing"].includes(mode) ? undefined : "Paused",
			);
			expect(result.get("Gamma", "k-1")).toBeUndefined();
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
