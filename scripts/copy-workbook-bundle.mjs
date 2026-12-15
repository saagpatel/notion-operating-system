import { copyFile, mkdir, rm } from "node:fs/promises";

await mkdir("dist/vendor", { recursive: true });
await copyFile(
	"node_modules/exceljs/dist/exceljs.bare.min.js",
	"dist/vendor/exceljs.cjs",
);
await copyFile("node_modules/exceljs/LICENSE", "dist/vendor/EXCELJS-LICENSE");
await rm("dist/src/workbooks/file-workbook.d.ts", { force: true });
