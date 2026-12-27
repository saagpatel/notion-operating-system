import { expect, test, vi } from "vitest";
import {
	indexTruthProjects,
	activityDate,
} from "../src/portfolio-audit/portfolio-truth.js";
import {
	planTruthRows,
	activityProperties,
} from "../src/internal/notion-maintenance/create-local-project-rows-from-truth.js";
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

function page(id: string, title: string, path = "", key = "") {
	const rich = (plain_text: string) => ({
		type: "rich_text",
		rich_text: [{ plain_text }],
	});
	return {
		id,
		title,
		url: "",
		properties: {
			Name: { type: "title", title: [{ plain_text: title }] },
			"Local Path": rich(path),
			"Project Key": rich(key),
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

test("rejects unsafe creation before a write and can skip an existing renamed row", () => {
	const index = indexTruthProjects({ projects: [first, second, third] });
	expect(() => planTruthRows(index, [{ title: "Twin" }], [], true)).toThrow(
		/ambiguous/,
	);
	expect(() =>
		planTruthRows(index, [{ key: "key-a" }, { path: "A-B" }], [], true),
	).toThrow(/Repeated/);
	expect(() =>
		planTruthRows(index, [{ key: "key-a" }], [page("old", "Twin")], true),
	).toThrow(/ambiguous/);
	expect(() =>
		planTruthRows(
			index,
			[{ key: "key-a" }],
			[page("old", "One", "A-B"), page("copy", "Two", "A-B")],
			true,
		),
	).toThrow(/Multiple/);
	const plans = planTruthRows(
		index,
		[{ path: "A-B" }, { key: "key-b" }, { title: "Only" }],
		[page("old", "Renamed", "A-B")],
		false,
	);
	expect(plans.map((plan) => [plan.action, plan.lastActive])).toEqual([
		["skip-existing", "2024-02-29"],
		["would-create", null],
		["would-create", null],
	]);
	expect(plans.map((plan) => activityProperties(plan.project))).toEqual([
		{ "Last Active": { date: { start: "2024-02-29" } } },
		{},
		{},
	]);
	for (const bad of [
		null,
		undefined,
		0,
		"2026-02-29",
		"2025-04-31T14:00:00Z",
		"yesterday",
		"2024-02-29 junk",
	])
		expect(activityDate(bad)).toBeNull();
});
test("withholds future activity until a valid observation arrives", () => {
	const properties = (day: string) =>
		activityProperties(
			indexTruthProjects(
				{ projects: [project("k", "p", "One", "parked", day)] },
				"2024-02-29",
			).rows[0]!,
		);
	expect(properties("2099-01-01")).toEqual({});
	expect(properties("2024-03-01")).toEqual({});
	expect(properties("2024-02-29")).toEqual({
		"Last Active": { date: { start: "2024-02-29" } },
	});
});

// These fixtures inject pages downstream of fetchAllPages. Issuance and
// rejection of unverified copies are covered at the reader boundary.
vi.mock("../src/portfolio-audit/project-page-proof.js", () => ({
	pageProof: () => "inline",
	completeInventory: () => true,
}));
