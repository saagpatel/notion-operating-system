import { expect, test } from "vitest";
import {
	indexTruthProjects,
	resolveTruthProject,
} from "../src/portfolio-audit/portfolio-truth.js";
function row(
	path: string,
	display_name: string,
	activity_status: string,
	archived = false,
) {
	return {
		identity: { project_key: path, path, display_name },
		derived: { activity_status, archived, context_quality: "full" },
		declared: { tool_provenance: "editor", notes: path + " | notes" },
	};
}
test("joins registry fields by unique paths even when labels collide or contain Markdown", () => {
	const projects = [
		row("dir/a", "Twin", "active"),
		row("dir/b", "Twin", "stale"),
		row("A+B", "A+B", "recent"),
		row("AB", "AB", "active", true),
		row("pipes", "A|B", "new-state"),
	];
	for (const order of [projects, [...projects].reverse()]) {
		const truth = indexTruthProjects({ projects: order });
		const get = (path: string) =>
			resolveTruthProject(truth, { path }).row?.registry;
		expect(get("dir/a")).toEqual({
			status: "active",
			tool: "editor",
			contextQuality: "full",
			notes: "dir/a | notes",
		});
		expect(get("dir/b")?.status).toBe("parked");
		expect(get("A+B")?.status).toBe("recent");
		expect(get("AB")?.status).toBe("archived");
		expect(get("pipes")?.status).toBe("");
		expect(get("Twin")).toBeUndefined();
	}
});
test("withholds duplicate paths and preserves reported findings with partial coverage", () => {
	const item = row("one", "A", "recent");
	expect(
		indexTruthProjects({ projects: [item, item] }).lookup({ path: "one" }).row,
	).toBeUndefined();
	const truth = indexTruthProjects({
		projects: [
			{
				...item,
				security: { code_scanning_high: 2 },
				derived: { activity_status: "active" },
			},
		],
	});
	expect(truth.lookup({ path: "one" }).row?.registry).toMatchObject({
		status: "",
		notes: expect.stringContaining("[security: 2 high code]"),
	});
});

test("preserves nested findings without relying on compatibility mirrors", () => {
	const item = row("one", "A", "recent");
	for (const mirror of [undefined, 0, 5]) {
		const security = {
			code_scanning_high: mirror,
			providers: {
				code_scanning: { counts: { high: 2 } },
				secret_scanning: { counts: { open: 1 } },
			},
		};
		const truth = indexTruthProjects({ projects: [{ ...item, security }] });
		expect(truth.lookup({ path: "one" }).row?.registry.notes).toContain(
			"[security: 2 high code / 1 open secrets]",
		);
	}
});
