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
	const parts = new Map<string, JSZip.JSZipObject>();
	for (const part of Object.values(zip.files)) {
		if (part.dir) continue;
		const name = part.name.replace(/^\//, "");
		if (part.unsafeOriginalName !== part.name || parts.has(name))
			throw new Error("Ambiguous workbook path");
		parts.set(name, part);
		const match = /xl\/worksheets\/sheet(\d+)\.xml/.exec(part.name);
		if (!match) continue;

		if (name !== match[0] || seen.has(name) || !/^([1-9]\d*)$/.test(match[1]!))
			throw new Error("Ambiguous worksheet entry");
		seen.add(name);
		checkSheet(await part.async("string"));
	}
	if (!seen.size) throw new Error("No worksheet to inspect");
	const rels = parts.get("xl/_rels/workbook.xml.rels"),
		book = parts.get("xl/workbook.xml");
	if (!rels || !book) throw new Error("Missing workbook declarations");
	verifyTargets(await rels.async("string"), await book.async("string"), seen);
}
const office =
	"http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
function verifyTargets(rels: string, book: string, seen: Set<string>) {
	const ids = new Set<string>(),
		sheets = new Set<string>(),
		names = new Set<string>();
	function invalid(): never {
		throw new Error("Ambiguous worksheet declaration");
	}
	function pathCheck(
		parser: SaxesParser<{ xmlns: true }>,
		path: string[],
		ns: string,
	) {
		const stack: string[] = [];
		let container = false;
		parser.on("closetag", () => {
			stack.pop();
		});
		return (local: string, prefix: string, uri: string) => {
			if (local === "AlternateContent") invalid();
			const index = path.indexOf(local);
			if (!stack.length || index >= 0) {
				if (
					index !== stack.length ||
					prefix ||
					uri !== ns ||
					stack.some((key, i) => key !== path[i])
				)
					invalid();
				if (index === path.length - 2) {
					if (container) invalid();
					container = true;
				}
			}
			stack.push(local);
			return index === path.length - 1;
		};
	}
	const links = new SaxesParser({ xmlns: true });
	const relation = pathCheck(
		links,
		["Relationships", "Relationship"],
		"http://schemas.openxmlformats.org/package/2006/relationships",
	);
	links.on("opentag", (tag) => {
		if (!relation(tag.local, tag.prefix, tag.uri)) return;
		const id = tag.attributes["Id"]?.value ?? "",
			type = tag.attributes["Type"]?.value;
		if (!id || Object.hasOwn(Object.prototype, id) || ids.has(id)) invalid();
		ids.add(id);
		if (type !== office + "/worksheet") return;
		const target = tag.attributes["Target"]?.value ?? "";
		const name = target.startsWith("/") ? target.slice(1) : "xl/" + target;
		if (
			(tag.attributes["TargetMode"]?.value ?? "Internal") !== "Internal" ||
			!seen.delete(name)
		)
			invalid();
		sheets.add(id);
	});
	links.write(rels).close();
	if (seen.size) invalid();
	const declarations = new SaxesParser({ xmlns: true });
	const declared = pathCheck(
		declarations,
		["workbook", "sheets", "sheet"],
		main,
	);
	const sheetIds = new Set<number>();
	declarations.on("opentag", (tag) => {
		if (!declared(tag.local, tag.prefix, tag.uri)) return;
		const number = tag.attributes["sheetId"]?.value ?? "",
			numeric = Number(number);
		if (!/^[1-9]\d*$/.test(number) || numeric > 65534 || sheetIds.has(numeric))
			invalid();
		sheetIds.add(numeric);
		const id = tag.attributes["r:id"],
			name = tag.attributes["name"]?.value ?? "";
		if (
			tag.prefix ||
			tag.uri !== main ||
			id?.uri !== office ||
			!sheets.delete(id.value) ||
			!name.trim() ||
			names.has(name.toLowerCase())
		)
			invalid();
		names.add(name.toLowerCase());
	});
	declarations.write(book).close();
	if (sheets.size || !names.size) invalid();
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
		if (tag.local === "AlternateContent" && (stack.at(-1) ?? true))
			unsupported();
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
				(key) =>
					tag.attributes[key]?.uri !== "http://www.w3.org/2000/xmlns/" &&
					key !== "t" &&
					!(kind === "array" && key === "ref"),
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
