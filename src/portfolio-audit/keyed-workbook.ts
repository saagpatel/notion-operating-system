import JSZip from "jszip";
import { SaxesParser } from "saxes";
import type ExcelJS from "exceljs";
import { readWorkbook } from "../workbooks/file-workbook.js";
import { validKey, indexLabels } from "./portfolio-truth.js";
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
// Array formula followers can be indistinguishable from literal cached cells.
// Inspect the master's reference without materializing unbounded rectangles.
function formulaRanges(sheet: ExcelJS.Worksheet) {
	const ranges: { left: number; right: number; top: number; bottom: number }[] =
		[];
	function point(ref: string) {
		const m = /^\$?([A-Z]{1,3})\$?([1-9]\d{0,6})$/i.exec(ref);
		if (!m) throw new Error("Invalid workbook formula reference");
		const col = Array.from(m[1]!.toUpperCase()).reduce(
				(n, c) => 26 * n + c.charCodeAt(0) - 64,
				0,
			),
			row = Number(m[2]);
		if (col > 16384 || row > 1048576)
			throw new Error("Invalid workbook formula extent");
		return { col, row };
	}
	sheet.eachRow((row, r) =>
		row.eachCell((cell, c) => {
			const value = cell.value;
			if (
				!value ||
				typeof value !== "object" ||
				!("shareType" in value) ||
				value.shareType !== "array" ||
				(cell.isMerged && cell.master !== cell)
			)
				return;
			if (!("ref" in value) || typeof value.ref !== "string")
				throw new Error("Missing workbook formula extent");
			const refs = value.ref.split(":");
			const a = point(refs[0]!),
				b = point(refs[1] ?? refs[0]!);
			if (
				refs.length > 2 ||
				a.col !== c ||
				a.row !== r ||
				a.col > b.col ||
				a.row > b.row
			)
				throw new Error("Invalid workbook array range");
			ranges.push({ left: c, right: b.col, top: r, bottom: b.row });
		}),
	);
	// Header checks only need to know if the first row is covered. The
	// remaining lookups use a fixed set of canonical columns.
	const headerEnd = ranges.reduce(
		(end, r) => (r.top === 1 ? Math.max(end, r.right) : end),
		0,
	);
	const columns = new Map<number, { top: number; bottom: number }[]>();
	return (row: number, col: number) => {
		if (row === 1) {
			if (headerEnd) throw new Error("Unsupported portfolio workbook header");
			return false;
		}
		let intervals = columns.get(col);
		if (!intervals) {
			intervals = [];
			// eachRow visits masters in ascending row order.
			for (const range of ranges) {
				if (col < range.left || col > range.right) continue;
				const last = intervals.at(-1);
				if (last && last.bottom >= range.top - 1)
					last.bottom = Math.max(last.bottom, range.bottom);
				else intervals.push({ top: range.top, bottom: range.bottom });
			}
			columns.set(col, intervals);
		}
		let low = 0,
			high = intervals.length;
		while (low < high) {
			const mid = Math.floor((low + high) / 2);
			if (intervals[mid]!.bottom < row) low = mid + 1;
			else high = mid;
		}
		return low < intervals.length && intervals[low]!.top <= row;
	};
}
// ExcelJS erases the extent of what-if tables. Reject workbooks containing
// these formulas before consulting any decoded cells, using the same bytes.
async function requireLiteralTables(bytes: Buffer) {
	const zip = await JSZip.loadAsync(bytes);
	for (const part of zip.file(/^xl\/worksheets\/[^/]+\.xml$/i)) {
		const parser = new SaxesParser({ xmlns: true });
		parser.on("opentag", (tag) => {
			if (tag.local !== "f") return;
			if (
				tag.prefix ||
				tag.uri !==
					"http://schemas.openxmlformats.org/spreadsheetml/2006/main" ||
				(tag.isSelfClosing &&
					tag.attributes["t"]?.value !== "shared" &&
					tag.attributes["t"]?.value !== "dataTable")
			)
				throw new Error("Unsupported workbook formula representation");
			if (tag.attributes["t"]?.value === "dataTable")
				throw new Error("Unsupported workbook data table");
		});
		parser.write(await part.async("string")).close();
	}
}
export async function loadWorkbookRows(file: string) {
	const workbook = await readWorkbook(file, requireLiteralTables);
	const worksheet = workbook.getWorksheet("Projects");
	if (!worksheet)
		throw new Error("Portfolio workbook lacks the Projects sheet");
	const covered = formulaRanges(worksheet);
	const headerIndex = new Map<string, number>();
	worksheet.getRow(1).eachCell((cell: ExcelJS.Cell, index: number) => {
		if (covered(1, index))
			throw new Error("Unsupported portfolio workbook header");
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
	const populated: ExcelJS.Row[] = [];
	worksheet.eachRow((row, number) => {
		if (number > 1) populated.push(row);
	});
	for (const row of populated) {
		const rowIndex = row.number;
		if (keyColumn) {
			const key = row.getCell(keyColumn);
			if (covered(rowIndex, keyColumn)) unresolved = true;
			const text = covered(rowIndex, keyColumn) ? undefined : literal(key);
			if (text === undefined && (key.isMerged || key.value != null))
				unresolved = true;
			if (text) {
				if (keys.has(text)) duplicateKeys.add(text);
				keys.add(text);
			}
		}
		if (covered(rowIndex, identityColumn)) {
			unresolved = true;
			malformed++;
			continue;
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
				if (!index || covered(rowIndex, index)) return [column, ""];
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
		rows.push(Object.freeze(record));
	}
	if (unresolved) for (const row of rows) blocked.add(row["Project Name"]);
	const index = indexLabels(rows, (row) => row["Project Name"], blocked);
	function get(name: string, key: string) {
		// Current inventory uniqueness cannot establish ownership of a legacy row.
		const row = index.get(name);
		return validKey(key) &&
			row?.["Project Key"] === key &&
			!duplicateKeys.has(key)
			? row
			: undefined;
	}
	const unique = rows.filter(
		(row) => get(row["Project Name"], row["Project Key"]) === row,
	).length;
	const ambiguous = rows.filter(
		(row) =>
			!index.get(row["Project Name"]) || duplicateKeys.has(row["Project Key"]),
	).length;
	return {
		get,

		evidence: [rows, [...blocked], malformed, unresolved, [...duplicateKeys]],
		coverage: {
			rows: rows.length + malformed,
			malformed,
			unique,
			ambiguous,
			missingKey: rows.length - unique - ambiguous,
		},
	};
}
