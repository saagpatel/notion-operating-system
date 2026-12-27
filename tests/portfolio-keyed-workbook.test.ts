import JSZip from "jszip";
import { readFile, writeFile } from "node:fs/promises";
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
			if (mode === "duplicate")
				expect(result.coverage).toMatchObject({
					unique: 1,
					ambiguous: 2,
					missingKey: 0,
				});
			if (mode === "missing")
				expect(result.coverage).toMatchObject({
					unique: 0,
					ambiguous: 0,
					missingKey: 3,
				});
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("native scores and dates survive without interpreting formulas as facts", async () => {
	const dir = await mkdtemp(join(tmpdir(), "facts-"));
	try {
		const file = join(dir, "scores.xlsx");
		const book = createWorkbook();
		book.addWorksheet("Projects").addRows([
			[
				"Project Name",
				"Project Key",
				"Score",
				"Max Score",
				"Date Scored",
				"Date Updated",
			],
			[
				"Alpha",
				"a",
				8,
				10,
				new Date("2024-01-02T00:00:00Z"),
				new Date("2024-01-03T00:00:00Z"),
			],
			["Beta", "b", 0, { formula: "1+1", result: 2 }],
		]);
		await writeWorkbookFile(book, file);
		const rows = await loadWorkbookRows(file);
		const alpha = rows.get("Alpha", "a")!;
		expect(Object.isFrozen(alpha)).toBe(true);
		expect(Reflect.set(alpha, "Project Key", "new")).toBe(false);
		expect(rows.get("Alpha", "new")).toBeUndefined();
		expect(rows.get("Alpha", "a")).toMatchObject({
			Score: "8",
			"Max Score": "10",
			"Date Scored": "2024-01-02",
			"Date Updated": "2024-01-03",
		});
		expect(rows.get("Beta", "b")).toMatchObject({
			Score: "0",
			"Max Score": "",
		});
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("exclude cached array followers and invalid identity spellings", async () => {
	const dir = await mkdtemp(join(tmpdir(), "array-"));
	try {
		const file = join(dir, "array.xlsx");
		for (const column of ["C", "D"]) {
			const book = createWorkbook();
			const sheet = book.addWorksheet("Projects");
			sheet.addRows([
				["Project Name", "Other", "Score", "Another", "Project Key"],
				["A", "x", 8, "x", "a"],
				["B", "x", 9, "x", "b"],
				["C", "", 0, "", " "],
				["D", "", 1, "", " d"],
			]);
			const fill = sheet.fillFormula.bind(sheet) as (
				range: string,
				formula: string,
				results: (string | number)[],
				kind: "array",
			) => void;
			if (column === "C") fill("C2:C3", "ROW()", [8, 9], "array");
			else fill("D2:E2", '"x"', ["A", "a"], "array");
			await writeWorkbookFile(book, file);
			const result = await loadWorkbookRows(file);
			expect(result.get("C", " ")).toBeUndefined();
			expect(result.get("D", " d")).toBeUndefined();
			if (column === "C") expect(result.get("B", "b")?.Score).toBe("");
			else expect(result.get("A", "a")).toBeUndefined();
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("sparse sheet coverage excludes gaps and what-if data tables cannot publish cached facts", async () => {
	const dir = await mkdtemp(join(tmpdir(), "sparse-"));
	try {
		const file = join(dir, "sparse.xlsx");
		const book = createWorkbook();
		const sheet = book.addWorksheet("Projects");
		sheet.addRows([
			["Project Name", "Project Key", "Score"],
			["Alpha", "a", 8],
		]);
		sheet.getRow(50000).values = ["Beta", "b", 9];
		await writeWorkbookFile(book, file);
		expect((await loadWorkbookRows(file)).coverage).toMatchObject({
			unique: 2,
			malformed: 0,
			rows: 2,
		});
		const zip = await JSZip.loadAsync(await readFile(file));
		const part = "xl/worksheets/sheet1.xml";
		const xml = await zip.file(part)!.async("string");
		zip.file(
			part,
			xml.replace(
				"<v>8</v>",
				'<m:f xmlns:m="http://schemas.openxmlformats.org/spreadsheetml/2006/main">4+4</m:f><v>8</v>',
			),
		);
		await writeFile(file, await zip.generateAsync({ type: "nodebuffer" }));
		await expect(loadWorkbookRows(file)).rejects.toThrow(
			/formula representation/,
		);
		const edited = xml.replace(
			"<v>8</v>",
			'<f t="dataTable" ref="C2:C50000" r1="F1"/><v>8</v>',
		);
		expect(edited).not.toBe(xml);
		zip.file(part, edited);
		await writeFile(file, await zip.generateAsync({ type: "nodebuffer" }));
		await expect(loadWorkbookRows(file)).rejects.toThrow(/data table/);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
