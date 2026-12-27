import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import type ExcelJS from "exceljs";

const require = createRequire(import.meta.url);
const bundle = fileURLToPath(
	new URL("../../vendor/exceljs.cjs", import.meta.url),
);

export function createWorkbook(): ExcelJS.Workbook {
	const excel = require(
		import.meta.url.endsWith(".ts")
			? require.resolve("exceljs/lib/exceljs.bare.js")
			: bundle,
	) as typeof ExcelJS;
	return new excel.Workbook();
}

export async function readWorkbook(
	path: string,
	inspect?: (bytes: Buffer) => Promise<void>,
): Promise<ExcelJS.Workbook> {
	const workbook = createWorkbook();
	const bytes = await readFile(path);
	await inspect?.(bytes);
	await workbook.xlsx.load(
		bytes as unknown as Parameters<typeof workbook.xlsx.load>[0],
	);
	return workbook;
}

export async function writeWorkbookFile(
	workbook: ExcelJS.Workbook,
	path: string,
): Promise<void> {
	await writeFile(path, Buffer.from(await workbook.xlsx.writeBuffer()));
}
