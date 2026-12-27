import { test, expect } from "vitest";
import { matchProjectLabels } from "../src/portfolio-audit/unique-labels.js";
const holder = { title: "Dotted", id: "a".repeat(32), path: "R&D." };
const claimant = { title: "R&D", id: "b".repeat(32), path: "" };
const dotted = { projectName: "Dotted", relativePath: "R&D." };
const safe = { title: "Safe", id: "c".repeat(32), path: "Safe." };
const other = { projectName: "Safe", relativePath: "Safe" };
test("a historical title path vetoes both pages even after directory discovery", () => {
	const original = { ...holder, title: claimant.title, path: "" };
	const stored = original.title + ".";
	const renamed = { ...original, title: "Dotted", path: stored };
	for (const sources of [
		[],
		[{ projectName: "R and D", relativePath: "" }],
		[{ projectName: "R&D", relativePath: "Group/R&D" }],
	]) {
		for (const pair of [
			[renamed, claimant],
			[claimant, renamed],
		]) {
			const find = matchProjectLabels(
				[...sources, dotted, other],
				[...pair, safe],
				(p) => p.path,
			);
			expect(pair.map(find)).toEqual([null, null]);
			expect(find(safe)).toBe(other);
		}
	}
});
test("legacy source paths trim before punctuation and cannot establish ownership", () => {
	for (const relativePath of [" R&D", "R&D ", "R&D.  ", ""]) {
		const rival = {
			projectName: relativePath ? "Earlier" : "R&D",
			relativePath,
		};
		for (const sources of [
			[rival, dotted],
			[dotted, rival],
		]) {
			expect(
				matchProjectLabels(sources, [holder], (p) => p.path)(holder),
			).toBeNull();
		}
	}
	expect(matchProjectLabels([dotted], [holder], (p) => p.path)(holder)).toBe(
		dotted,
	);
	expect(
		matchProjectLabels([], [claimant], (p) => p.path)(claimant),
	).toBeUndefined();
});
test("raw rendered conflicts survive path rejection in both directions", () => {
	for (const title of [
		"Tools/",
		"../Tools",
		"/Tools",
		"Tools//Sub",
		"..",
		".",
		"Tools/../Sub",
	]) {
		const path = /[.!?]$/.test(title) ? title : title + ".";
		const a = { ...holder, path },
			b = { ...claimant, title };
		for (const pair of [
			[a, b],
			[b, a],
		]) {
			for (const sources of [
				[],
				[{ projectName: title, relativePath: "Valid" }],
			]) {
				const find = matchProjectLabels(sources, pair, (p) => p.path);
				expect(pair.map(find)).toEqual([null, null]);
			}
		}
	}
});
test("only the old writer trimmed, stored paths retain significant spaces", () => {
	const a = { ...holder, path: " Widget." },
		b = { ...claimant, title: "Widget" };
	const first = { ...dotted, relativePath: a.path },
		second = { projectName: b.title, relativePath: "Group/Widget" };
	for (const pair of [
		[a, b],
		[b, a],
	]) {
		const find = matchProjectLabels([first, second], pair, (p) => p.path);
		expect(find(a)).toBe(first);
		expect(find(b)).toBe(second);
	}
});
test("malformed rendered source path vetoes the renamed holder and claimant", () => {
	const a = { ...holder, path: ".." };
	const project = { projectName: claimant.title, relativePath: " .." };
	for (const pair of [
		[a, claimant],
		[claimant, a],
	]) {
		expect(
			pair.map(matchProjectLabels([project], pair, (p) => p.path)),
		).toEqual([null, null]);
	}
});
test("normalized fallback alone vetoes both pages without an exact text collision", () => {
	const alias = { ...holder, path: "./R&D." };
	for (const pair of [
		[alias, claimant],
		[claimant, alias],
	]) {
		const find = matchProjectLabels(
			[dotted, { projectName: "R&D", relativePath: "Group/R&D" }, other],
			[...pair, safe],
			(p) => p.path,
		);
		expect(pair.map(find)).toEqual([null, null]);
		expect(find(safe)).toBe(other);
	}
});
