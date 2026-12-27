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
		zip.file(name, xml.replace("<v>8</v>", "<f>4+4</f><v>8</v>"));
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
