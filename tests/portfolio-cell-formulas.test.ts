import JSZip from "jszip";
import { expect, test } from "vitest";
import { checkCellFormulas } from "../src/workbooks/check-cell-formulas.js";
import { createWorkbook } from "../src/workbooks/file-workbook.js";
test("inspect the same worksheet paths as the decoder and check cell formulas only", async () => {
	const book = createWorkbook();
	book.addWorksheet("Projects").addRows([["Score"], [8], [9]]);
	const zip = await JSZip.loadAsync(await book.xlsx.writeBuffer());
	const path = "xl/worksheets/sheet1.xml",
		xml = await zip.file(path)!.async("string");
	const bytes = () => zip.generateAsync({ type: "nodebuffer" });
	expect(xml).toContain("<v>8</v>");
	const validation =
		'<extLst><ext uri="x"><x14:formula1 xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"><xm:f xmlns:xm="http://schemas.microsoft.com/office/excel/2006/main">A1</xm:f></x14:formula1><q:c xmlns:q="urn:other"><q:f>external</q:f></q:c></ext></extLst>';
	zip.file(path, xml.replace("</worksheet>", validation + "</worksheet>"));
	await expect(checkCellFormulas(await bytes())).resolves.toBeUndefined();
	for (const open of [
		'<m:c xmlns:m="http://schemas.openxmlformats.org/spreadsheetml/2006/main"',
		'<c xmlns="urn:other"',
	]) {
		const changed = xml.replace(
			/<c r="A2"([^>]*)><v>8<\/v><\/c>/,
			open +
				' r="A2"$1><f>4+4</f><v>8</v></' +
				(open.startsWith("<m:") ? "m:c" : "c") +
				">",
		);
		expect(changed).not.toBe(xml);
		zip.file(path, changed);
		await expect(checkCellFormulas(await bytes())).rejects.toThrow(
			/formula representation/,
		);
	}
	zip.file(
		path,
		xml.replace("<v>8</v>", '<f t="array" ref="A2:A3">ROW()</f><v>8</v>'),
	);
	await expect(checkCellFormulas(await bytes())).resolves.toBeUndefined();
	for (const name of [path, "/" + path]) {
		zip.remove(path);
		zip.remove("/" + path);
		for (const formula of [
			'<f t="dataTable" ref="A2:A3"/>',
			"<f>1<![CDATA[+2]]></f>",
			'<f bx="1">4+4</f>',
			'<f t="array" ref=" ">4+4</f>',
			'<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Fallback><f bx="1">1</f></mc:Fallback></mc:AlternateContent>',
			"<f/>",
			"<f></f>",
			"<f>  </f>",
			'<m:f xmlns:m="http://schemas.openxmlformats.org/spreadsheetml/2006/main">1</m:f>',
		]) {
			zip.file(name, xml.replace("<v>8</v>", formula + "<v>8</v>"));
			await expect(checkCellFormulas(await bytes())).rejects.toThrow(
				/formula representation|data table/,
			);
		}
		zip.file(
			name,
			xml.replace(
				"<v>8</v>",
				'<f xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">4+4</f><v>8</v>',
			),
		);
		await expect(checkCellFormulas(await bytes())).resolves.toBeUndefined();
	}
	zip.file(path, xml);
	await expect(checkCellFormulas(await bytes())).rejects.toThrow(/Ambiguous/);
});

test("two records with the same worksheet name fail before map replacement", async () => {
	const zip = new JSZip();
	const sheet =
		'<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/></worksheet>';
	zip.file("xl/worksheets/sheet1.xml", sheet);
	zip.file("xl/worksheets/sheet2.xml", sheet);
	const bytes = await zip.generateAsync({ type: "nodebuffer" });
	const duplicate = Buffer.from(
		bytes.toString("latin1").replaceAll("sheet2.xml", "sheet1.xml"),
		"latin1",
	);
	await expect(checkCellFormulas(duplicate)).rejects.toThrow(/Ambiguous/);
});

test("every declared worksheet must be decoded and inspected", async () => {
	const book = createWorkbook();
	book.addWorksheet("Projects");
	book.addWorksheet("Summary");
	const zip = await JSZip.loadAsync(await book.xlsx.writeBuffer());
	const file = "xl/_rels/workbook.xml.rels",
		path = "xl/worksheets/sheet2.xml";
	const xml = await zip.file(file)!.async("string");
	const sheet = await zip.file(path)!.async("string");
	const bytes = () => zip.generateAsync({ type: "nodebuffer" });
	await expect(checkCellFormulas(await bytes())).resolves.toBeUndefined();
	const bookPart = "xl/workbook.xml",
		content = await zip.file(bookPart)!.async("string");
	for (const altered of [
		content.replace('sheetId="2"', 'sheetId="1"'),
		content.replace('sheetId="2"', 'sheetId="0"'),
		content
			.replace(
				"<sheets>",
				'<x:sheets xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
			)
			.replace("</sheets>", "</x:sheets>"),
	]) {
		expect(altered).not.toBe(content);
		zip.file(bookPart, altered);
		await expect(checkCellFormulas(await bytes())).rejects.toThrow(
			/declaration/,
		);
	}
	zip.file(bookPart, content);
	zip.file(
		file,
		xml
			.replace(
				"<Relationships ",
				'<x:Relationships xmlns:x="http://schemas.openxmlformats.org/package/2006/relationships" ',
			)
			.replace("</Relationships>", "</x:Relationships>"),
	);
	await expect(checkCellFormulas(await bytes())).rejects.toThrow(/declaration/);
	zip.file(file, xml.replace("sheet2.xml", "summary.xml"));
	zip.file("xl/worksheets/summary.xml", sheet);
	zip.remove(path);
	await expect(checkCellFormulas(await bytes())).rejects.toThrow(/declaration/);
});
