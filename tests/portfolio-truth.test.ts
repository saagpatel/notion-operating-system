import { describe, expect, test } from "vitest";
import {
	indexTruthProjects,
	resolveTruthProject,
} from "../src/portfolio-audit/portfolio-truth.js";

function project(
	key: string,
	path: string,
	title: string,
	attention = "parked",
	date?: string | null,
) {
	return {
		identity: { project_key: key, path, display_name: title },
		declared: { purpose: "Purpose " + key },
		derived: {
			attention_state: attention,
			last_meaningful_activity_at: date,
			stack: ["Rust"],
		},
	};
}

const first = project(
	"key-a",
	"A-B",
	"Twin",
	"active-infra",
	"2024-02-29T23:30:00-07:00",
);
const second = project("key-b", "AB", "Twin", "evidence-history", null);
const third = project("key-c", "Third", "Only", "future-status");

describe("portfolio identity", () => {
	test("keeps every row, including invalid identities and conflicting stable IDs, in either order", () => {
		const rows = [
			first,
			second,
			third,
			project("k", "d", "D"),
			project("k", "e", "E"),
			project("f", "ff", "F"),
			project("g", "./ff", "G"),
			null,
			{},
		];
		for (const projects of [rows, [...rows].reverse()]) {
			const index = indexTruthProjects({ projects });
			expect(index.coverage).toEqual({
				rows: 9,
				usable: 3,
				ambiguous: 4,
				unknown: 2,
				unknownActivity: 8,
			});
			expect(index.lookup({ title: "Twin" }).state).toBe("ambiguous");
			expect(index.lookup({ key: "key-b" }).row?.identity.path).toBe("AB");
			expect(index.lookup({ path: "./A-B/" }).row?.identity.project_key).toBe(
				"key-a",
			);
			for (const selector of [
				{ path: "d" },
				{ title: "F" },
				{ key: "k" },
				{ path: "ff" },
				{ key: "key-b", path: "A-B" },
				{ path: "typo", title: "Only" },
				{ key: "typo", title: "Only" },
				{ path: "../Third", title: "Only" },
				{ path: "third", title: "Only" },
			])
				expect(resolveTruthProject(index, selector).row).toBeUndefined();
		}
		expect(() => indexTruthProjects({ projects: [] })).toThrow(
			/no project rows/,
		);
	});
});

test("retains competing titles, and invalid keys", () => {
	const invalid = {
		identity: { project_key: 42, path: "bad", display_name: "Bad" },
	};
	const truth = indexTruthProjects({
		projects: [
			invalid,
			project("a", "new", "Alpha"),
			project("b", "old", "Beta"),
		],
	});
	expect(truth.lookup({ path: "bad" }).state).toBe("unknown");
	expect(truth.lookup({ title: "Alpha", path: "old" }).state).toBe("unknown");
	expect(
		truth.lookup({ title: "Renamed", path: "old" }).row?.identity.project_key,
	).toBe("b");
	expect(
		indexTruthProjects({
			projects: [invalid, project("z", "bad", "Other")],
		}).lookup({ key: "z" }).state,
	).toBe("ambiguous");
});

test("canonical paths stay exact and invalid selectors cannot fall back", async () => {
	const { indexIdentities } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const index = indexIdentities([0], () => ({
		path: "./repo/",
		key: "key",
		title: "Alpha",
	}));
	expect(index.lookup({ path: "repo" })).toMatchObject({
		state: "matched",
		row: 0,
		identity: { path: "repo" },
	});
	expect(index.lookup({ invalidKey: true, path: "repo" }).state).toBe(
		"unknown",
	);
	expect(
		indexTruthProjects({ projects: [project("a", "a\0b", "Bad")] }).lookup({
			key: "a",
		}).state,
	).toBe("unknown");
});
test("only omitted selectors permit title fallback and exact dotted paths win", () => {
	const plain = project("a", "repo", "Alpha"),
		dotted = project("b", "repo.", "Beta");
	const single = indexTruthProjects({ projects: [plain] });
	for (const selector of [
		{ key: "" },
		{ key: " " },
		{ key: " a" },
		{ path: "" },
	])
		expect(single.lookup({ ...selector, title: "Alpha" }).state).toBe(
			"unknown",
		);
	expect(single.lookup({ title: "Alpha" }).state).toBe("matched");
	expect(single.lookup({ path: "repo." }).state).toBe("unknown");
	for (const evidence of [{ key: "a" }, { title: "Alpha" }]) {
		expect(single.lookup({ path: "repo.", ...evidence }).state).toBe("matched");
		const both = indexTruthProjects({ projects: [plain, dotted] });
		expect(both.lookup({ path: "repo." }).row?.identity.project_key).toBe("b");
		expect(both.lookup({ path: "repo.", ...evidence }).state).toBe("unknown");
	}
});
test("malformed stored keys remain unknown for every selector", async () => {
	const { indexIdentities } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	for (const key of ["a\0b", " a", "a ", ""]) {
		const truth = indexTruthProjects({
			projects: [project(key, "repo", "Alpha")],
		});
		const direct = indexIdentities([1], () => ({
			key,
			path: "repo",
			title: "Alpha",
		}));
		expect(truth.coverage.unknown).toBe(1);
		for (const query of [{ key }, { path: "repo" }, { title: "Alpha" }]) {
			expect(truth.lookup(query).state).toBe("unknown");
			expect(direct.lookup(query).state).toBe("unknown");
		}
	}
});
test("invalid stored keys cannot alias a canonical one and present selectors are validated", () => {
	const a = project("a", "repo", "Alpha"),
		b = project(" a", "bad", "Bad");
	for (const projects of [
		[a, b],
		[b, a],
	]) {
		const truth = indexTruthProjects({ projects });
		expect(truth.coverage).toMatchObject({
			usable: 1,
			unknown: 1,
			ambiguous: 0,
		});
		expect(truth.lookup({ key: "a" }).state).toBe("matched");
		expect(truth.lookup({ path: "repo" }).state).toBe("matched");
		for (const field of ["key", "path"])
			expect(truth.lookup({ title: "Alpha", [field]: undefined }).state).toBe(
				"unknown",
			);
		expect(truth.lookup({ title: "Alpha" }).state).toBe("matched");
	}
});
