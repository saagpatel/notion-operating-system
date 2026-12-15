import { build } from "esbuild";
import { copyFile, mkdir, readFile, rm } from "node:fs/promises";
import { builtinModules } from "node:module";

const manifest = JSON.parse(await readFile("package.json", "utf8"));
const result = await build({
	entryPoints: ["node_modules/exceljs/lib/exceljs.bare.js"],
	bundle: true,
	packages: "external",
	platform: "node",
	format: "cjs",
	outfile: "dist/vendor/exceljs.cjs",
	metafile: true,
	write: false,
});
for (const input of Object.keys(result.metafile.inputs)) {
	if (
		!input.startsWith("node_modules/exceljs/lib/") ||
		input.includes("/stream/xlsx/")
	) {
		throw new Error("Unexpected bundled workbook input: " + input);
	}
}
for (const output of Object.values(result.metafile.outputs)) {
	for (const item of output.imports) {
		const root = item.path.split("/")[0];
		if (!builtinModules.includes(root) && !manifest.dependencies[root]) {
			throw new Error("Undeclared workbook dependency: " + item.path);
		}
	}
}
await mkdir("dist/vendor", { recursive: true });
await import("node:fs/promises").then(({ writeFile }) =>
	writeFile("dist/vendor/exceljs.cjs", result.outputFiles[0].contents),
);
await copyFile("node_modules/exceljs/LICENSE", "dist/vendor/EXCELJS-LICENSE");
await rm("dist/src/workbooks/file-workbook.d.ts", { force: true });
