import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { expect, test } from "vitest";

test("reads synthetic project workbooks with the patched unzipper", async () => {
	const workbook = new ExcelJS.Workbook();
	const sheet = workbook.addWorksheet("Projects");
	sheet.addRow(["Project Name", "Status"]);
	sheet.addRow(["Synthetic project", "Active"]);
	sheet.getCell("B2").font = { bold: true };
	sheet.getCell("C2").value = { formula: "1+1", result: 2 };
	const bytes = await workbook.xlsx.writeBuffer();

	const reopened = new ExcelJS.Workbook();
	await reopened.xlsx.load(bytes);
	expect(reopened.getWorksheet("Projects")?.getCell("A2").value).toBe(
		"Synthetic project",
	);

	const directory = await mkdtemp(join(tmpdir(), "notion-workbook-"));
	try {
		const file = join(directory, "projects.xlsx");
		await workbook.xlsx.writeFile(file);
		const fromFile = new ExcelJS.Workbook();
		await fromFile.xlsx.readFile(file);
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
		await expect(
			new ExcelJS.Workbook().xlsx.readFile(corrupt),
		).rejects.toThrow();
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
