import { describe, expect, test } from "vitest";

import {
	mergedBuildLinks,
	selectLatestBuildEvidence,
} from "../src/notion/activity-refresh.js";

describe("activity refresh", () => {
	test("prefers the newest build session evidence when it is newer than workflow runs", () => {
		const selection = selectLatestBuildEvidence({
			buildSessions: [
				{
					id: "build-1",
					title: "Liminal build log",
					sessionDate: "2026-03-24",
					createdDate: "2026-03-24",
				},
			],
			workflowRuns: [{ occurredAt: "2026-03-22" }],
		});

		expect(selection.latest).toEqual({
			date: "2026-03-24",
			label: "Liminal build log",
			source: "build_session",
		});
		expect(selection.buildSessionCount).toBe(1);
	});

	test("falls back to workflow evidence when no build session exists", () => {
		const selection = selectLatestBuildEvidence({
			buildSessions: [],
			workflowRuns: [{ occurredAt: "2026-03-22" }],
		});

		expect(selection.latest).toEqual({
			date: "2026-03-22",
			label: "GitHub workflow run",
			source: "workflow_run",
		});
		expect(selection.buildSessionCount).toBe(0);
	});

	test("uses the build page created date when the session date is missing", () => {
		const selection = selectLatestBuildEvidence({
			buildSessions: [
				{
					id: "build-1",
					title: "Ghost Routes build log",
					sessionDate: "",
					createdDate: "2026-03-23",
				},
			],
			workflowRuns: [{ occurredAt: "2026-03-22" }],
		});

		expect(selection.latest).toEqual({
			date: "2026-03-23",
			label: "Ghost Routes build log",
			source: "build_session",
		});
	});
});

test("keeps direct links but withholds future dates before ranking build evidence", () => {
	const session = (id: string, sessionDate: string) => ({
		id,
		title: id,
		sessionDate,
		createdDate: "",
	});
	const choose = (...sessions: ReturnType<typeof session>[]) =>
		selectLatestBuildEvidence(
			{ buildSessions: sessions, workflowRuns: [{ occurredAt: "2099-01-01" }] },
			"2024-12-01",
		);
	const future = session("next", "2099-01-01");
	const mixed = choose(future, session("valid", "2024-11-30"));
	expect(mixed.latest.date).toBe("2024-11-30");
	expect(mixed.buildSessionIds).toEqual(["next", "valid"]);
	expect(choose(future).latest.date).toBe("");
	expect(choose(future).buildSessionIds).toEqual(["next"]);
});

test("never replaces a truncated project relation with visible links", () => {
	const old = "0123456789abcdef0123456789abcdef";
	const links = { type: "relation", relation: [{ id: old }] };
	expect(
		mergedBuildLinks({ ...links, has_more: true }, ["new"]),
	).toBeUndefined();
	expect(mergedBuildLinks(links, ["new"])).toBeUndefined();
	for (const marker of [
		{ incomplete: {} },
		{ unsupported: true },
		{ request_status: { type: "incomplete" } },
	]) {
		expect(
			mergedBuildLinks({ ...links, has_more: false, ...marker }, ["new"]),
		).toBeUndefined();
		expect(
			mergedBuildLinks(
				{ ...links, has_more: false, relation: [{ id: old, ...marker }] },
				["new"],
			),
		).toBeUndefined();
	}
	const all = mergedBuildLinks({ ...links, has_more: false }, ["new"]);
	expect(all).toHaveLength(2);
	expect(all).toContain("new");
});
test("allow 100 unique links, withhold 101", () => {
	const links = { type: "relation", has_more: false, relation: [] };
	const ids = Array.from({ length: 100 }, (_, i) => String(i));
	expect(mergedBuildLinks(links, [...ids, "1"])).toHaveLength(100);
	expect(mergedBuildLinks(links, [...ids, "extra"])).toBeUndefined();
});

test("limits both build and workflow instants within a Pacific day", () => {
	const future = "2026-03-23T17:00:00-07:00";
	const result = selectLatestBuildEvidence(
		{
			buildSessions: [
				{ id: "b", title: "Build", sessionDate: future, createdDate: "" },
			],
			workflowRuns: [{ occurredAt: future }, { occurredAt: "2026-03-22" }],
		},
		"2026-03-23",
		"2026-03-23T09:00:00-07:00",
	);
	expect(result.latest.date).toBe("2026-03-22");
});
