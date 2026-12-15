import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createWorkbook,
	readWorkbook,
	writeWorkbookFile,
} from "../src/workbooks/file-workbook.js";
import { expect, test } from "vitest";

test("round-trips synthetic project workbooks through the file adapter", async () => {
	const workbook = createWorkbook();
	const sheet = workbook.addWorksheet("Projects");
	sheet.addRow(["Project Name", "Status"]);
	sheet.addRow(["Synthetic project", "Active"]);
	sheet.getCell("B2").font = { bold: true };
	sheet.getCell("C2").value = { formula: "1+1", result: 2 };
	const directory = await mkdtemp(join(tmpdir(), "notion-workbook-"));
	try {
		const file = join(directory, "projects.xlsx");
		await writeWorkbookFile(workbook, file);
		const fromFile = await readWorkbook(file);
		expect(fromFile.getWorksheet("Projects")?.getCell("B2").value).toBe(
			"Active",
		);
		expect(fromFile.getWorksheet("Projects")?.getCell("B2").font?.bold).toBe(
			true,
		);
		expect(fromFile.getWorksheet("Projects")?.getCell("C2").value).toEqual({
			formula: "1+1",
			result: 2,
		});
		const corrupt = join(directory, "corrupt.xlsx");
		await writeFile(corrupt, "not an xlsx archive");
		await expect(readWorkbook(corrupt)).rejects.toThrow();
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
