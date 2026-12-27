import type ExcelJS from "exceljs";
import { readWorkbook } from "../workbooks/file-workbook.js";
import { indexLabels } from "./portfolio-truth.js";
const CANONICAL_COLUMNS = [
	"Project Name",
	"Project Key",
	"Status",
	"Pipeline Stage",
	"Category",
	"Verdict",
	"Score",
	"Max Score",
	"Scoring Framework",
	"Stack",
	"Est. Effort",
	"Merged Into",
	"Notes",
	"Batch",
	"Key Integrations",
	"Date Scored",
	"Date Updated",
] as const;

type CanonicalColumn = (typeof CANONICAL_COLUMNS)[number];

export type WorkbookRow = Record<CanonicalColumn, string>;
function literal(cell: ExcelJS.Cell): string | undefined {
	if (cell.isMerged) return undefined;
	const value = cell.value;
	return typeof value === "string" ||
		(value && typeof value === "object" && "richText" in value)
		? cell.text
		: undefined;
}
export async function loadWorkbookRows(file: string) {
	const workbook = await readWorkbook(file);
	const worksheet = workbook.getWorksheet("Projects");
	if (!worksheet)
		throw new Error("Portfolio workbook lacks the Projects sheet");
	const headerIndex = new Map<string, number>();
	worksheet.getRow(1).eachCell((cell: ExcelJS.Cell, index: number) => {
		if (cell.isMerged) throw new Error("Merged portfolio workbook header");
		const name = cell.text;
		const value = cell.value;
		if (
			typeof value !== "string" &&
			!(value && typeof value === "object" && "richText" in value)
		)
			throw new Error("Unsupported portfolio workbook header");
		if (!name.trim()) return;
		if (headerIndex.has(name))
			throw new Error("Duplicate portfolio workbook header");
		headerIndex.set(name, index);
	});
	const identityColumn = headerIndex.get("Project Name");
	if (!identityColumn) throw new Error("Portfolio workbook lacks Project Name");
	const keys = new Set<string>();
	const duplicateKeys = new Set<string>();
	const keyColumn = headerIndex.get("Project Key");
	const rows: WorkbookRow[] = [];
	const blocked = new Set<string>();
	let malformed = 0;
	let unresolved = false;
	for (let rowIndex = 2; rowIndex <= worksheet.rowCount; rowIndex += 1) {
		const row = worksheet.getRow(rowIndex);
		if (keyColumn) {
			const key = row.getCell(keyColumn);
			const text = literal(key);
			if (text === undefined && (key.isMerged || key.value != null))
				unresolved = true;
			if (text) {
				if (keys.has(text)) duplicateKeys.add(text);
				keys.add(text);
			}
		}
		const cell = row.getCell(identityColumn);
		// ExcelJS can expose an obsolete cached result through text, even
		// for shared formulas or merged followers. It cannot establish uniqueness.
		const identity = cell.master.value;
		if (
			identity &&
			typeof identity === "object" &&
			("formula" in identity || "sharedFormula" in identity)
		) {
			unresolved = true;
			malformed++;
			continue;
		}
		if (cell.isMerged) {
			malformed++;
			if (cell.text) blocked.add(cell.text);
			continue;
		}
		const name = cell.text;
		const value = cell.value;
		if (
			!name.trim() ||
			!(
				typeof value === "string" ||
				(value && typeof value === "object" && "richText" in value)
			)
		) {
			if (name) blocked.add(name);
			else if (value != null && typeof value !== "string") unresolved = true;
			malformed++;
			continue;
		}
		const record = Object.fromEntries(
			CANONICAL_COLUMNS.map((column) => {
				const index = headerIndex.get(column);
				if (!index) return [column, ""];
				const field = row.getCell(index);
				if (field.isMerged) return [column, ""];
				if (
					(column === "Date Updated" || column === "Date Scored") &&
					field.value instanceof Date &&
					Number.isFinite(field.value.getTime())
				)
					return [column, field.value.toISOString().slice(0, 10)];
				if (
					(column === "Score" || column === "Max Score") &&
					typeof field.value === "number" &&
					Number.isFinite(field.value)
				)
					return [column, String(field.value)];
				return [column, literal(field) ?? ""];
			}),
		) as WorkbookRow;
		record["Project Name"] = name;
		rows.push(record);
	}
	if (unresolved) for (const row of rows) blocked.add(row["Project Name"]);
	const index = indexLabels(rows, (row) => row["Project Name"], blocked);
	return {
		evidence: [rows, [...blocked], malformed, unresolved, [...duplicateKeys]],
		get(name: string, key: string) {
			// Current inventory uniqueness cannot establish ownership of a legacy row.
			const row = index.get(name);
			return key && row?.["Project Key"] === key && !duplicateKeys.has(key)
				? row
				: undefined;
		},
		coverage: { ...index.coverage, rows: rows.length + malformed, malformed },
	};
}
