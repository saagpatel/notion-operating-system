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
		'<extLst><ext uri="x"><x14:formula1 xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"><xm:f xmlns:xm="http://schemas.microsoft.com/office/excel/2006/main">A1</xm:f></x14:formula1></ext></extLst>';
	zip.file(path, xml.replace("</worksheet>", validation + "</worksheet>"));
	await expect(checkCellFormulas(await bytes())).resolves.toBeUndefined();
	for (const name of [path, "/" + path]) {
		zip.remove(path);
		zip.remove("/" + path);
		for (const formula of [
			'<f t="dataTable" ref="A2:A3"/>',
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
