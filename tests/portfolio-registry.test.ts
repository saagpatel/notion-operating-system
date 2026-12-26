import { expect, test } from "vitest";
import {
	indexLabels,
	parseRegistry,
} from "../src/portfolio-audit/portfolio-truth.js";
test("withholds every ambiguous inventory match", () => {
	const labels = indexLabels(["A", "A", "A", "A+B", "AB"], (x) => x);
	expect(labels.get("A")).toBeUndefined();
	expect(labels.get("AB")).toBe("AB");
	expect(labels.get("A+B")).toBe("A+B");
});
test("preserves exact labels and blocks malformed duplicates", () => {
	const registry = parseRegistry(
		[
			"| Project | Status | Tool | Context Quality | Notes |",
			"|---|---|---|---|---|",
			" | Twin [A-B] | active | CLI | full | A\\|B |",
			"| Twin [AB] | parked | IDE | minimum | ok |",
			"| Echo | active | CLI | full | |",
			"| Echo | parked | CLI | full | |",
			"| Broken | parked | CLI | full | |",
			"| Broken |  | CLI | full | |",
			"| Short | active |",
			"| | | | | |",
		].join("\n"),
	);
	expect(registry.coverage).toEqual({
		rows: 8,
		unique: 2,
		ambiguous: 3,
		malformed: 3,
	});
	expect(registry.get("Twin [A-B]")?.status).toBe("active");
	expect(registry.get("Twin [AB]")?.status).toBe("parked");
	expect(registry.get("Twin [A-B]")?.notes).toBe("A|B");
	for (const label of ["Echo", "Broken", "Twin", "twinab"])
		expect(registry.get(label)).toBeUndefined();
});
test("requires a header separator and does not mistake data for headers", () => {
	const registry = parseRegistry(
		"| Project | Status | Tool | Notes |\n|---|---|---|---|\n| A | active | Project | Status |\n| B | parked | C | ok |",
	);
	expect(registry.get("B")?.status).toBe("parked");
	expect(registry.get("C")).toBeUndefined();
	expect(
		parseRegistry("| Project | Status |\n| A | active |\n| B | parked |").get(
			"B",
		),
	).toBeUndefined();
});

test("reserves duplicates from a second table with a missing separator", () => {
	const parsed = parseRegistry(
		[
			"| Project | Status |",
			"|---|---|",
			"| A | active |",
			"",
			"| Project | Status |",
			"| A | parked |",
			"| B | active |",
			"",
			"| Project | Status |",
			"|---|---|",
			"| C | active |",
		].join("\n"),
	);
	expect(parsed.get("A")).toBeUndefined();
	expect(parsed.get("B")).toBeUndefined();
	expect(parsed.get("C")?.status).toBe("active");
	expect(parsed.coverage).toMatchObject({
		rows: 4,
		malformed: 2,
		ambiguous: 1,
		unique: 1,
	});
});

test("reserves damaged edge cells without losing the rest of the table", () => {
	const rows = parseRegistry(
		"| Project | Status |\n|---|---|\n| A | active |\nA | parked |\n| B | active |",
	);
	expect(rows.get("A")).toBeUndefined();
	expect(rows.get("B")?.status).toBe("active");
	const escaped = parseRegistry(
		"| Status | Project |\n|---|---|\n| active | A\\| |\n| parked | A\\|",
	);
	expect(escaped.get("A|")).toBeUndefined();
	expect(escaped.get("A\\")).toBeUndefined();
	expect(escaped.coverage.malformed).toBe(1);
});
test("withholds shifted labels and recognizes tables after headings containing pipes", () => {
	const header = "| Notes | Project | Status |\n|---|---|---|\n";
	const first = header + "| ok | A | active |\n";
	expect(
		parseRegistry(first + "| left | right | A | parked |").get("A"),
	).toBeUndefined();
	expect(
		parseRegistry(
			first + "## Active | Archived\n" + header + "| ok | A | parked |",
		).get("A"),
	).toBeUndefined();
});
test("ignores indented and fenced examples containing registry tables", () => {
	const header = "| Project | Status |\n|---|---|\n";
	const example = header + "| A | parked |\n| B | parked |";
	for (const sample of [
		example.replace(/^/gm, "    "),
		"~~~md\n" + example + "\n~~~",
		"\x60\x60\x60\n" + example + "\n\x60\x60\x60",
	]) {
		const rows = parseRegistry(header + "| A | active |\n\n" + sample);
		expect(rows.get("A")?.status).toBe("active");
		expect(rows.get("B")).toBeUndefined();
	}
});
test("reserves split labels regardless of order without importing quoted examples", () => {
	const header = "| Project | Status |\n|---|---|\n";
	for (const label of ["A|B", "A | B", "A|B|C"]) {
		const valid = "| " + label.replaceAll("|", "\\|") + " | active |";
		const damaged = "| " + label + " | parked |";
		for (const rows of [
			[valid, damaged],
			[damaged, valid],
		])
			expect(
				parseRegistry(header + rows.join("\n")).get(label),
			).toBeUndefined();
	}
	const actual = header + "| A | active |";
	const quoted = "> | Project | Status |\n> |---|---|\n> | A | parked |";
	expect(parseRegistry(actual + "\n\n" + quoted).get("A")?.status).toBe(
		"active",
	);
	expect(
		parseRegistry(actual + "\n\n<!--\n" + header + "| A | parked |\n-->").get(
			"A",
		)?.status,
	).toBe("active");
});
test("reserves merged columns in either order without accepting partial label matches", () => {
	const header = "| Project | Status |\n|---|---|\n";
	for (const rows of [
		["| A | active |", "| A  parked |"],
		["| A  parked |", "| A | active |"],
	]) {
		expect(parseRegistry(header + rows.join("\n")).get("A")).toBeUndefined();
	}
	expect(
		parseRegistry(header + "| A\\|B | active |\n| XA|BY | parked |").get("A|B")
			?.status,
	).toBe("active");
	const note =
		"- Example\n\n  | Project | Status |\n  |---|---|\n  | A | parked |\n  | B | active |";
	const registry = parseRegistry(header + "| A | active |\n\n" + note);
	expect(registry.get("A")?.status).toBe("active");
	expect(registry.get("B")).toBeUndefined();
});
