import JSZip from "jszip";
import { SaxesParser } from "saxes";

// The workbook decoder matches worksheet names by substring and strips a
// leading slash. Reject ambiguous aliases before any sheet is decoded.
export async function checkCellFormulas(bytes: Buffer) {
	// JSZip inserts each decoded central-directory entry into files. Check
	// before assignment, while duplicates are still observable.
	const zip = new JSZip();
	zip.files = new Proxy(zip.files, {
		set(entries, key, value) {
			if (Object.hasOwn(entries, key))
				throw new Error("Ambiguous duplicate workbook entry");
			return Reflect.set(entries, key, value);
		},
	});
	await zip.loadAsync(bytes, { createFolders: false });
	const seen = new Set<string>();
	for (const part of Object.values(zip.files)) {
		if (part.dir) continue;
		const match = /xl\/worksheets\/sheet(\d+)\.xml/.exec(part.name);
		if (!match) continue;
		const name = part.name.replace(/^\//, "");
		if (
			part.unsafeOriginalName !== part.name ||
			name !== match[0] ||
			seen.has(name) ||
			!/^([1-9]\d*)$/.test(match[1]!)
		)
			throw new Error("Ambiguous worksheet entry");
		seen.add(name);
		checkSheet(await part.async("string"));
	}
	if (!seen.size) throw new Error("No worksheet to inspect");
}
function checkSheet(xml: string) {
	const parser = new SaxesParser({ xmlns: true });
	const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
	const ancestry = ["worksheet", "sheetData", "row", "c"];
	const stack: boolean[] = [];
	let formula: string | undefined;
	let hasFormula = false;
	function unsupported(): never {
		throw new Error("Unsupported workbook formula representation");
	}
	parser.on("opentag", (tag) => {
		if (formula !== undefined) unsupported();
		const parentIsCell = stack.length === ancestry.length && stack.at(-1);
		const matched =
			(stack.at(-1) ?? true) && tag.local === ancestry[stack.length];
		if (
			(!stack.length && !matched) ||
			(matched && (tag.prefix || tag.uri !== ns))
		)
			unsupported();
		stack.push(matched);
		if (matched && stack.length === ancestry.length) hasFormula = false;
		if (!parentIsCell || tag.local !== "f") return;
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
		if (
			Object.keys(tag.attributes).some(
				(key) => key !== "t" && !(kind === "array" && key === "ref"),
			)
		)
			unsupported();
		if (kind === "array" && !tag.attributes["ref"]?.value.trim()) unsupported();
		formula = "";
	});
	parser.on("cdata", () => {
		if (formula !== undefined) unsupported();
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
