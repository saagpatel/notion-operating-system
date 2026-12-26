import { vi } from "vitest";
// These unit tests exercise inline matching. Reader tests verify issuance.
vi.mock("../src/portfolio-audit/project-page-proof.js", () => ({
	pageProof: () => "inline",
	completeInventory: () => true,
}));
import { expect, test } from "vitest";
import {
	indexTruthProjects,
	joinProjectPages,
	selectorText,
} from "../src/portfolio-audit/portfolio-truth.js";
test("literals after the reference cap cannot exclude an omitted competitor", () => {
	const truth = indexTruthProjects({
		projects: [
			{
				identity: {
					project_key: "team-alpha",
					path: "team-alpha",
					display_name: "team-alpha",
				},
				derived: { attention_state: "parked" },
			},
		],
	});
	const a = {
		id: "1",
		title: "team-alpha",
		url: "",
		properties: {
			Name: { type: "title", title: [{ plain_text: "team-alpha" }] },
		},
	};
	for (const name of ["Project Key", "Local Path", "Name"]) {
		const fragments = [
			...Array.from({ length: 25 }, (_, i) => ({
				type: "mention",
				mention: {
					type: i % 2 ? "user" : "page",
					[i % 2 ? "user" : "page"]: { id: "1".repeat(32) },
				},
				plain_text: i === 0 ? "team-" : "",
			})),
			{ type: "text", plain_text: "!" },
		];
		const title = name === "Name";
		const b = {
			id: "2",
			title: title ? "team-!" : "Old",
			url: "",
			properties: {
				[name]: title
					? { type: "title", title: fragments }
					: { type: "rich_text", rich_text: fragments },
			},
		};
		if (name === "Local Path" || name === "Project Key")
			expect(selectorText(b, name)).toEqual({ complete: false, text: "team-" });
		for (const pages of [
			[a, b],
			[b, a],
		])
			expect(
				joinProjectPages(pages, truth.lookup)[pages.indexOf(a)]?.state,
			).toBe("ambiguous");
	}
});

test("local literal ownership vetoes legacy punctuation repair", () => {
	const truth = indexTruthProjects({
		projects: [
			{ identity: { project_key: "key", path: "repo", display_name: "Alpha" } },
		],
	});
	for (const selector of [
		{ title: "Alpha", path: "repo." },
		{ key: "key", path: "./repo./" },
	]) {
		for (const local of ["repo.", "./repo./"])
			expect(truth.lookup(selector, local).state).toBe("unknown");
		expect(truth.lookup(selector, "./repo/").state).toBe("matched");
	}
	expect(truth.lookup({ path: "repo." }, "./repo/").state).toBe("matched");
	expect(truth.lookup({ path: "repo." }, "").state).toBe("unknown");
});
