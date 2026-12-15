import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import type ExcelJS from "exceljs";

const require = createRequire(import.meta.url);
const bundle = fileURLToPath(
	new URL("../../vendor/exceljs.cjs", import.meta.url),
);
const excel = require(
	existsSync(bundle)
		? bundle
		: require.resolve("exceljs/dist/exceljs.bare.min.js"),
) as typeof ExcelJS;

export function createWorkbook(): ExcelJS.Workbook {
	return new excel.Workbook();
}

export async function readWorkbook(path: string): Promise<ExcelJS.Workbook> {
	const workbook = createWorkbook();
	await workbook.xlsx.load(
		(await readFile(path)) as unknown as Parameters<
			typeof workbook.xlsx.load
		>[0],
	);
	return workbook;
}

export async function writeWorkbookFile(
	workbook: ExcelJS.Workbook,
	path: string,
): Promise<void> {
	await writeFile(path, Buffer.from(await workbook.xlsx.writeBuffer()));
}
