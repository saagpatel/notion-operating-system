import JSZip from "jszip";
import { SaxesParser } from "saxes";

// The workbook decoder matches worksheet names by substring and strips a
// leading slash. Reject ambiguous aliases before any sheet is decoded.
export async function checkCellFormulas(bytes: Buffer) {
	const zip = await JSZip.loadAsync(bytes);
	const seen = new Set<string>();
	for (const part of Object.values(zip.files)) {
		if (part.dir) continue;
		const match = /xl\/worksheets\/sheet(\d+)\.xml/.exec(part.name);
		if (!match) continue;
		const name = part.name.replace(/^\//, "");
		if (name !== match[0] || seen.has(name) || !/^([1-9]\d*)$/.test(match[1]!))
			throw new Error("Ambiguous worksheet entry");
		seen.add(name);
		checkSheet(await part.async("string"));
	}
	if (!seen.size) throw new Error("No worksheet to inspect");
}
function checkSheet(xml: string) {
	const parser = new SaxesParser({ xmlns: true });
	const stack: string[] = [];
	let formula: string | undefined;
	let hasFormula = false;
	function unsupported(): never {
		throw new Error("Unsupported workbook formula representation");
	}
	parser.on("opentag", (tag) => {
		if (formula !== undefined) unsupported();
		const parent = stack.at(-1);
		stack.push(tag.local);
		if (tag.local === "c") hasFormula = false;
		if (parent !== "c" || tag.local !== "f") return;
		if (
			hasFormula ||
			tag.prefix ||
			tag.uri !== "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
		)
			unsupported();
		hasFormula = true;
		const kind = tag.attributes["t"]?.value ?? "normal";
		if (kind === "dataTable")
			throw new Error("Unsupported workbook data table");
		// Only allow direct formulas and arrays with explicit master expressions.
		// Shared followers cannot independently establish a literal.
		if (!["normal", "array"].includes(kind)) unsupported();
		if (kind === "array" && !tag.attributes["ref"]?.value) unsupported();
		formula = "";
	});
	parser.on("text", (text) => {
		if (formula !== undefined) formula += text;
	});
	parser.on("closetag", () => {
		if (formula !== undefined) {
			if (!formula.trim()) unsupported();
			formula = undefined;
		}
		stack.pop();
	});
	parser.write(xml).close();
}
