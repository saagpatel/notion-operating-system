import { homedir } from "node:os";
import path from "node:path";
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
				plain_text: i === 0 ? "team-" : i === 24 ? "a" : "",
			})),
			{ type: "text", plain_text: "!" },
		];
		const title = name === "Name";
		const b = {
			id: "2",
			title: title ? "team-a!" : "Old",
			url: "",
			properties: {
				[name]: title
					? { type: "title", title: fragments }
					: { type: "rich_text", rich_text: fragments },
			},
		};
		if (name === "Local Path" || name === "Project Key")
			expect(selectorText(b, name)).toEqual({
				complete: false,
				text: "team-a",
			});
		for (const pages of [
			[a, b],
			[b, a],
		])
			expect(
				joinProjectPages(pages, truth.lookup)[pages.indexOf(a)]?.state,
			).toBe("ambiguous");
		if (title) {
			fragments[24]!.plain_text = "b";
			b.title = "team-b!";
			expect(joinProjectPages([a, b], truth.lookup)[0]?.state).toBe("matched");
		}
	}
});

test("a partial title reserves a possible repair unless a literal path owns the dot", () => {
	const item = (path: string) => ({
		identity: { path, project_key: path, display_name: "Twin" },
	});
	const page = (id: string, title: string, path: string, partial = false) => ({
		id,
		title,
		url: "",
		properties: {
			Name: {
				type: "title",
				title: [{ plain_text: title }],
				has_more: partial,
			},
			"Local Path": { type: "rich_text", rich_text: [{ plain_text: path }] },
		},
	});
	const exact = page("a", "Twin", "dir/Twin"),
		partial = page("b", "Twi", "dir/Twin.", true);
	for (const incomplete of [true, false]) {
		Object.assign(partial.properties["Local Path"], { has_more: incomplete });
		for (const literal of [false, true]) {
			const truth = indexTruthProjects({
				projects: literal
					? [item("dir/Twin"), item("dir/Twin.")]
					: [item("dir/Twin")],
			});
			for (const pages of [
				[exact, partial],
				[partial, exact],
			])
				expect(
					joinProjectPages(pages, truth.lookup)[pages.indexOf(exact)]?.state,
				).toBe(literal ? "matched" : "ambiguous");
		}
	}
});

test("the resolver decides whether shared or blank-title dotted prefixes can claim a path", () => {
	const page = (
		id: string,
		title: string,
		path: string,
		has_more: boolean,
	) => ({
		id,
		title,
		url: "",
		properties: {
			Name: { type: "title", title: [{ plain_text: title }] },
			"Local Path": {
				type: "rich_text",
				rich_text: [{ plain_text: path }],
				has_more,
			},
		},
	});
	const twins = indexTruthProjects({
		projects: ["repo", "other", "third"].map((path) => ({
			identity: {
				path,
				project_key: path,
				display_name: path === "third" ? "Conflict" : "Twin",
			},
		})),
	});
	const exact = page("first", "Twin", "repo", false);
	for (const title of ["Twin", "Conflict"]) {
		const other = page("second", title, "repo.", true);
		for (const pages of [
			[exact, other],
			[other, exact],
		]) {
			expect(
				joinProjectPages(
					pages,
					twins.withLocalOwners([
						{ relativePath: "repo", projectName: "Twin" },
					]),
				)[pages.indexOf(exact)]?.state,
			).toBe(title === "Twin" ? "ambiguous" : "matched");
			expect(
				joinProjectPages(pages, twins.lookup)[pages.indexOf(exact)]?.state,
			).toBe("matched");
		}
	}
	const a = page("a", "Alpha", "repo", false);
	const b = page("b", "", "repo.", true);
	const truth = indexTruthProjects({
		projects: [
			{ identity: { project_key: "k", path: "repo", display_name: "Alpha" } },
		],
	});
	for (const variant of ["blank", "partial", "both"]) {
		b.title = variant === "blank" ? "" : "Loc";
		Object.assign(b.properties.Name, {
			has_more: variant !== "blank",
			title: [{ plain_text: b.title }],
		});
		b.properties["Local Path"].has_more = variant !== "partial";
		for (const pages of [
			[a, b],
			[b, a],
		]) {
			for (const spelling of [
				"repo",
				"./repo/",
				path.resolve(
					process.env.PROJECTS_ROOT ?? path.join(homedir(), "Projects"),
					"repo",
				),
			]) {
				const resolve = truth.withLocalOwners([
					{ relativePath: spelling, projectName: "Local" },
				]);
				const result = joinProjectPages(pages, resolve);
				expect(result[pages.indexOf(a)]?.state).toBe(
					variant === "blank" ? "matched" : "ambiguous",
				);
				expect(result[pages.indexOf(b)]?.state).toBe("unknown");
			}
			expect(
				joinProjectPages(pages, truth.lookup)[pages.indexOf(a)]?.state,
			).toBe("matched");
		}
	}
});

test("a complete dotted path can only reserve its literal and corroborated repair", () => {
	const project = (path: string, display_name: string) => ({
		identity: { path, project_key: path, display_name },
	});
	const index = indexTruthProjects({
		projects: [project("repo", "Published"), project("repo.tools", "Tools")],
	});
	const page = (
		id: string,
		title: string,
		path: string,
		partialTitle = false,
		partialPath = false,
	) => ({
		id,
		title,
		url: "",
		properties: {
			Name: {
				type: "title",
				title: [{ plain_text: title }],
				has_more: partialTitle,
			},
			"Local Path": {
				type: "rich_text",
				rich_text: [{ plain_text: path }],
				has_more: partialPath,
			},
		},
	});
	const exact = page("a", "Published", "repo"),
		tools = page("b", "Tools", "repo.tools");
	const local = { relativePath: "./repo/", projectName: "Local" };
	const resolve = index.withLocalOwners([
		local,
		{ relativePath: "repo.tools", projectName: "Tools" },
	]);
	expect(
		index.withLocalOwners([
			local,
			{ relativePath: "repo", projectName: "Other" },
		])({ key: "repo" }).state,
	).toBe("ambiguous");
	Object.assign(exact.properties, {
		"Project Key": { type: "rich_text", rich_text: [{ plain_text: "repo" }] },
	});
	expect(resolve({ key: "repo" })).toMatchObject({
		state: "matched",
		localTitle: "Local",
	});
	const unresolved = page("z", "Local", "");
	for (const pages of [
		[unresolved, exact],
		[exact, unresolved],
	]) {
		for (const localTitle of ["", " ", undefined]) {
			const result = joinProjectPages(pages, (selector) => {
				const m = resolve(selector);
				return m.state === "matched"
					? { ...m, localTitle: localTitle as string }
					: m;
			});
			expect(result[pages.indexOf(exact)]?.state).toBe("unknown");
		}
	}
	for (const prefix of ["Loc", "Local", "Other"])
		for (const partial of [true, false]) {
			const claim = page("c", prefix, "repo.", prefix !== "Local", partial);
			for (const pages of [
				[claim, exact, tools],
				[tools, exact, claim],
			]) {
				const result = joinProjectPages(pages, resolve);
				expect(result[pages.indexOf(claim)]?.state).toBe(
					prefix === "Local" && !partial ? "ambiguous" : "unknown",
				);
				expect(result[pages.indexOf(exact)]?.state).toBe(
					prefix !== "Other" ? "ambiguous" : "matched",
				);
				expect(result[pages.indexOf(tools)]?.state).toBe(
					partial ? "ambiguous" : "matched",
				);
			}
		}
});

test("unresolved local aliases propagate through title-only claims in either order", () => {
	const index = indexTruthProjects({
		projects: ["Alpha", "Beta", "Middle", "Delta"].map((name) => ({
			identity: { path: name, display_name: name, project_key: name },
		})),
	});
	const pages = ["Alpha", "Beta", "Middle", "Gamma", "Delta"].map((title) => ({
		id: title,
		url: "",
		title,
		properties: {
			Name: { type: "title", title: [{ plain_text: title }] },
			"Local Path": {
				type: "rich_text",
				rich_text: title === "Alpha" ? [{ plain_text: title }] : [],
			},
		},
	}));
	for (const order of [pages, [...pages].reverse()]) {
		const matches = joinProjectPages(order, (selector) => {
			const m = index.lookup(selector);
			if (m.state !== "matched") return m;
			return {
				...m,
				localTitle:
					m.identity.title === "Alpha"
						? "Beta"
						: m.identity.title === "Beta"
							? "Middle"
							: m.identity.title === "Middle"
								? "Gamma"
								: "Delta",
			};
		});
		expect(pages.map((p) => matches[order.indexOf(p)]?.state)).toEqual([
			"ambiguous",
			"ambiguous",
			"ambiguous",
			"unknown",
			"matched",
		]);
	}
});

test("local literal ownership vetoes legacy punctuation repair", () => {
	const truth = indexTruthProjects({
		projects: [
			{ identity: { project_key: "key", path: "repo", display_name: "Alpha" } },
		],
	});
	const resolve = truth.withLocalOwners([
		{ relativePath: "./repo/", projectName: "Local" },
	]);
	for (const selector of [
		{ title: "Alpha", path: "repo." },
		{ key: "key", path: "./repo./" },
	]) {
		for (const lookup of [truth.lookup, resolve]) {
			// @ts-expect-error Never ignore a legacy veto, even when the selector alone would repair.
			expect(lookup(selector, "repo.").state).toBe("unknown");
		}
		for (const local of ["repo.", "./repo./"])
			expect(
				truth.withLocalOwners([
					{ relativePath: "repo", projectName: "Local" },
					{ relativePath: local, projectName: "Alpha" },
				])(selector).state,
			).toBe("unknown");
		expect(resolve(selector).state).toBe("matched");
	}
	expect(resolve({ path: "repo.", title: "Local" }).state).toBe("matched");
	expect(resolve({ path: "repo." }).state).toBe("unknown");
	// @ts-expect-error A path-only adapter cannot authorize a repair.
	expect(truth.lookup({ path: "repo." }, "repo").state).toBe("unknown");
	// @ts-expect-error Bound resolvers accept no extra evidence either.
	expect(resolve({ path: "repo." }, "repo").state).toBe("unknown");
});
