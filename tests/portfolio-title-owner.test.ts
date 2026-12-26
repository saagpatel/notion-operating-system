import { test, expect } from "vitest";
import {
	joinProjectPages,
	selectorText,
	indexIdentities,
	pageIdentity,
	recordHydratedTitle,
} from "../src/portfolio-audit/portfolio-truth.js";
function fixture() {
	const cell = {
		type: "title",
		id: "title",
		has_more: false,
		title: Array.from({ length: 25 }, () => ({ plain_text: "a" })),
	};
	const page = {
		id: "a".repeat(32),
		url: "",
		title: "a".repeat(25),
		properties: { Name: cell },
	};
	return { cell, page };
}
test("hydration stays bound to the same page and property", () => {
	const { cell, page } = fixture();
	expect(pageIdentity(page)).toBeUndefined();
	recordHydratedTitle(page, cell);
	expect(
		pageIdentity({ ...page, id: "AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA" })
			?.title,
	).toBe(page.title);
	expect(pageIdentity({ ...page, id: "b".repeat(32) })).toBeUndefined();
	expect(
		pageIdentity({ ...page, properties: { Other: cell } }),
	).toBeUndefined();
	expect(
		pageIdentity({
			...page,
			properties: { Name: cell, Other: { type: "rich_text", id: "title" } },
		}),
	).toBeUndefined();
	expect(() =>
		recordHydratedTitle({ ...page, id: "b".repeat(32) }, cell),
	).toThrow();
	page.id = "b".repeat(32);
	expect(pageIdentity(page)).toBeUndefined();
	page.id = "a".repeat(32);
	cell.title.pop();
	page.title = page.title.slice(1);
	expect(pageIdentity(page)).toBeUndefined();
	expect(() => recordHydratedTitle(page, cell)).toThrow();
});
test("incomplete and disputed titles cannot be recorded", () => {
	const { cell, page } = fixture();
	cell.has_more = true;
	expect(() => recordHydratedTitle(page, cell)).toThrow();
	cell.has_more = false;
	page.title = "other";
	expect(() => recordHydratedTitle(page, cell)).toThrow();
});

test("a failed clone or missing entry cannot publish a partial registration", () => {
	const { page, cell } = fixture();
	delete cell.title[1];
	page.title = "a".repeat(24);
	expect(() => recordHydratedTitle(page, cell)).toThrow();
	cell.title[1] = { plain_text: "a" };
	page.title += "a";
	Object.assign(cell, { bad: () => 0 });
	expect(() => recordHydratedTitle(page, cell)).toThrow();
	Reflect.deleteProperty(cell, "bad");
	recordHydratedTitle(page, cell);
	expect(pageIdentity(page)?.title).toBe(page.title);
});
test("a competing title disputes the keyed match in both property orders", () => {
	const { page, cell } = fixture();
	recordHydratedTitle(page, cell);
	const extra = {
		type: "title",
		has_more: true,
		title: [{ plain_text: "Other" }],
	};
	const keyed = {
		url: "",
		title: page.title,
		id: "b".repeat(32),
		properties: {
			Name: { type: "title", title: [{ plain_text: page.title }] },
			"Project Key": { type: "rich_text", rich_text: [{ plain_text: "key" }] },
		},
	};
	const { lookup } = indexIdentities(
		[{ key: "key", path: "demo", title: page.title }],
		(x) => x,
	);
	expect(joinProjectPages([keyed], lookup)[0]?.state).toBe("matched");
	for (const properties of [
		{ Other: extra, Name: cell },
		{ Name: cell, Other: extra },
	]) {
		expect(
			joinProjectPages([{ ...page, properties }, keyed], lookup)[1]?.state,
		).toBe("ambiguous");
	}
});

test("shallow copies cannot reuse a removed title", () => {
	const { page, cell } = fixture();
	recordHydratedTitle(page, cell);
	const copy = { ...page };
	Reflect.deleteProperty(page.properties, "Name");
	expect(pageIdentity(page)).toBeUndefined();
	expect(pageIdentity(copy)).toBeUndefined();
});
test("an unrelated registered cell cannot supply a key in either order", () => {
	const { page, cell } = fixture();
	const other = fixture();
	other.page.id = "b".repeat(32);
	recordHydratedTitle(page, cell);
	recordHydratedTitle(other.page, other.cell);
	const key = Object.assign(other.cell, {
		id: "key",
		type: "rich_text",
		rich_text: [{ plain_text: "foreign" }],
	});
	for (const properties of [
		{ Name: cell, "Project Key": key },
		{ "Project Key": key, Name: cell },
	]) {
		const { lookup } = indexIdentities(
			[{ key: "other", title: page.title, path: "demo" }],
			(x) => x,
		);
		const keyed = {
			url: "",
			title: page.title,
			id: "c".repeat(32),
			properties: {
				Name: { type: "title", title: [{ plain_text: page.title }] },
				"Project Key": {
					type: "rich_text",
					rich_text: [{ plain_text: "other" }],
				},
			},
		};
		expect(joinProjectPages([keyed], lookup)[0]?.state).toBe("matched");
		expect(
			joinProjectPages([{ ...page, properties }, keyed], lookup)[1]?.state,
		).toBe("ambiguous");
		expect(pageIdentity({ ...page, properties })).toBeUndefined();
	}
});

test("accepted copies stay bound after replacing the properties object", () => {
	const { page, cell } = fixture();
	recordHydratedTitle(page, cell);
	const copy = { ...page };
	expect(pageIdentity(copy)?.title).toBe(page.title);
	Object.assign(copy, { properties: {} });
	expect(pageIdentity(copy)).toBeUndefined();
});

test("a title ID under either selector cannot disambiguate a namesake", () => {
	const { page, cell } = fixture();
	recordHydratedTitle(page, cell);
	const { lookup } = indexIdentities(
		[{ key: "other", title: page.title, path: "demo" }],
		(x) => x,
	);
	const keyed = {
		url: "",
		title: page.title,
		id: "c".repeat(32),
		properties: {
			Name: { type: "title", title: [{ plain_text: page.title }] },
			"Project Key": {
				type: "rich_text",
				rich_text: [{ plain_text: "other" }],
			},
		},
	};
	for (const name of ["Project Key", "Local Path"] as const) {
		const disputed = {
			...page,
			properties: {
				Name: cell,
				[name]: {
					id: cell.id,
					type: "rich_text",
					rich_text: [{ plain_text: "foreign" }],
				},
			},
		};
		expect(selectorText(disputed, name)).toEqual({ complete: false, text: "" });
		expect(joinProjectPages([disputed, keyed], lookup)[1]?.state).toBe(
			"ambiguous",
		);
	}
});

test("the first lookup of a detached spread copy cannot use stale text", () => {
	const { page, cell } = fixture();
	recordHydratedTitle(page, cell);
	const copy = { ...page, properties: {} };
	const { lookup } = indexIdentities(
		[{ key: "real", title: page.title, path: "demo" }],
		(x) => x,
	);
	expect(pageIdentity(copy)).toBeUndefined();
	expect(joinProjectPages([copy], lookup)[0]?.state).not.toBe("matched");
	for (const name of ["Project Key", "Local Path"] as const) {
		const properties = {
			[name]: {
				id: cell.id,
				type: "rich_text",
				rich_text: [{ plain_text: "foreign" }],
			},
		};
		Object.assign(page, { properties });
		expect(selectorText(page, name)).toEqual({ complete: false, text: "" });
		expect(selectorText({ ...page, properties }, name)).toEqual({
			complete: false,
			text: "",
		});
	}
});

test("a reused wrapper must carry the requirement through its first spread", () => {
	const { page, cell } = fixture();
	recordHydratedTitle(page, cell);
	const { id, url, title, properties } = page;
	const wrapper = { id, url, title, properties };
	expect(pageIdentity(Object.freeze({ ...wrapper }))).toBeUndefined();
	expect(pageIdentity(wrapper)?.title).toBe(title);
	const detached = { ...wrapper, properties: {} };
	expect(pageIdentity(detached)).toBeUndefined();
	const { lookup } = indexIdentities([{ path: "demo", title }], (x) => x);
	expect(joinProjectPages([detached], lookup)[0]?.state).not.toBe("matched");
});
test("selector-only views cannot establish title ownership", () => {
	const { page, cell } = fixture();
	recordHydratedTitle(page, cell);
	for (const name of ["Project Key", "Local Path"] as const) {
		const properties = {
			Name: cell,
			[name]: {
				id: "key",
				type: "rich_text",
				rich_text: [{ plain_text: "alpha" }],
			},
		};
		expect(
			pageIdentity({ ...page, id: "b".repeat(32), properties }),
		).toBeUndefined();
		expect(selectorText({ properties }, name)).toEqual({
			complete: false,
			text: "",
		});
		expect(pageIdentity({ ...page, properties })).toBeUndefined();
		expect(selectorText({ properties }, name)).toEqual({
			complete: false,
			text: "",
		});
	}
});

test("verified selector views carry the same requirement on spread", () => {
	const { page, cell } = fixture();
	const rich = {
		id: "key",
		type: "rich_text",
		rich_text: [{ plain_text: "alpha" }],
	};
	Object.assign(page.properties, {
		"Project Key": rich,
		"Local Path": { ...rich, id: "path" },
	});
	recordHydratedTitle(page, cell);
	for (const name of ["Project Key", "Local Path"] as const) {
		const view = { properties: page.properties };
		expect(selectorText(Object.freeze({ ...view }), name).complete).toBe(false);
		expect(selectorText(view, name)).toEqual({ complete: true, text: "alpha" });
		const detached = {
			...view,
			properties: { [name]: { ...rich, id: cell.id } },
		};
		expect(selectorText(detached, name)).toEqual({ complete: false, text: "" });
	}
});

test("rejecting a wrapper cannot make its next read or spread ordinary", () => {
	const { page, cell } = fixture();
	recordHydratedTitle(page, cell);
	const wrong = {
		id: "b".repeat(32),
		url: "",
		title: page.title,
		properties: page.properties,
	};
	expect(pageIdentity(wrong)).toBeUndefined();
	Object.assign(wrong, { properties: {} });
	const { lookup } = indexIdentities(
		[{ path: "demo", title: page.title }],
		(x) => x,
	);
	for (const candidate of [wrong, { ...wrong }]) {
		expect(pageIdentity(candidate)).toBeUndefined();
		expect(joinProjectPages([candidate], lookup)[0]?.state).not.toBe("matched");
	}
	for (const name of ["Project Key", "Local Path"] as const) {
		const properties = {
			[name]: {
				id: "title",
				type: "rich_text",
				rich_text: [{ plain_text: "foreign" }],
			},
		};
		expect(selectorText({ properties }, name)).toEqual({
			complete: false,
			text: "",
		});
	}
});

test("detached title and selector copies cannot establish identity", () => {
	const { page, cell } = fixture();
	const rich = { type: "rich_text", rich_text: [{ plain_text: "alpha" }] };
	Object.assign(page.properties, {
		"Project Key": { ...rich, id: "key" },
		"Local Path": { ...rich, id: "path" },
	});
	recordHydratedTitle(page, cell);
	const frozen = Object.freeze({
		id: page.id,
		title: page.title,
		url: "",
		properties: page.properties,
	});
	expect(pageIdentity(frozen)).toBeUndefined();
	const copy = { ...frozen, properties: {} };
	expect(pageIdentity(copy)).toBeUndefined();
	const { lookup } = indexIdentities(
		[{ path: "demo", title: page.title }],
		(x) => x,
	);
	expect(joinProjectPages([copy], lookup)[0]?.state).not.toBe("matched");
	const { Name, ...properties } = page.properties;
	expect(Name).toBe(cell);
	for (const name of ["Project Key", "Local Path"] as const)
		expect(selectorText({ properties }, name)).toEqual({
			complete: false,
			text: "",
		});
});

test("mixed ownership cannot transplant either selector", () => {
	const a = fixture(),
		b = fixture();
	b.page.id = "b".repeat(32);
	for (const [key, { page, cell }] of [
		["first", a],
		["second", b],
	] as const) {
		for (const name of ["Project Key", "Local Path"])
			Object.assign(page.properties, {
				[name]: { type: "rich_text", rich_text: [{ plain_text: key }] },
			});
		recordHydratedTitle(page, cell);
	}
	const mixed = {
		...b.page,
		properties: { ...a.page.properties, Name: b.cell },
	};
	for (const name of ["Project Key", "Local Path"] as const) {
		expect(selectorText(mixed, name).complete).toBe(false);
		expect(selectorText(a.page, name).text).toBe("first");
		expect(selectorText(b.page, name).text).toBe("second");
	}
});

test("rejection leaves ordinary properties independent", () => {
	const { page, cell } = fixture();
	recordHydratedTitle(page, cell);
	const ordinary = {
		...fixture().page,
		properties: {
			Name: { type: "title", title: [{ plain_text: page.title }] },
		},
	};
	expect(
		pageIdentity({ ...page, properties: ordinary.properties }),
	).toBeUndefined();
	expect(pageIdentity(ordinary)?.title).toBe(page.title);
});

test("a frozen registration can retry with its original properties", () => {
	const { page, cell } = fixture();
	expect(() => recordHydratedTitle(Object.freeze(page), cell)).toThrow();
	const retry = { ...page };
	recordHydratedTitle(retry, cell);
	expect(pageIdentity(retry)?.title).toBe(page.title);
});

test("a winning title marker cannot acquire a missing selector from another page", () => {
	for (const name of ["Project Key", "Local Path"] as const) {
		const a = fixture(),
			b = fixture();
		b.page.id = "b".repeat(32);
		Object.assign(a.page.properties, {
			[name]: { type: "rich_text", rich_text: [{ plain_text: "foreign" }] },
		});
		recordHydratedTitle(a.page, a.cell);
		recordHydratedTitle(b.page, b.cell);
		const mixed = {
			...b.page,
			properties: { ...a.page.properties, ...b.page.properties },
		};
		expect(selectorText(mixed, name).complete).toBe(false);
		const { lookup } = indexIdentities(
			[{ key: "foreign", path: "foreign", title: b.page.title }],
			(x) => x,
		);
		const result = joinProjectPages([mixed], lookup);
		expect(result).toHaveLength(1);
		expect(result[0]?.state).not.toBe("matched");
	}
});

test("an ordinary page cannot borrow a verified selector", () => {
	for (const name of ["Project Key", "Local Path"] as const) {
		const { page, cell } = fixture();
		const foreign = {
			type: "rich_text",
			rich_text: [{ plain_text: "foreign" }],
		};
		Object.assign(page.properties, { [name]: foreign });
		recordHydratedTitle(page, cell);
		const target = {
			id: "b".repeat(32),
			url: "",
			title: "Short",
			properties: {
				Name: { type: "title", title: [{ plain_text: "Short" }] },
				[name]: foreign,
			},
		};
		expect(selectorText(target, name).complete).toBe(false);
		expect(pageIdentity(target)).toBeUndefined();
	}
});

test("equal replacement cells do not inherit or transfer proof", () => {
	const { page, cell } = fixture();
	const key = { type: "rich_text", rich_text: [{ plain_text: "alpha" }] };
	Object.assign(page.properties, { "Project Key": key });
	recordHydratedTitle(page, cell);
	expect(pageIdentity(page)?.key).toBe("alpha");
	const replacement = structuredClone(key);
	Object.assign(page.properties, { "Project Key": replacement });
	expect(pageIdentity(page)).toBeUndefined();
	expect(
		selectorText({ properties: { "Project Key": replacement } }, "Project Key")
			.complete,
	).toBe(false);
});
