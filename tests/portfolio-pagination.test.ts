import { DirectNotionClient } from "../src/notion/direct-notion-client.js";
import { expect, test, vi } from "vitest";
import { fetchAllPages } from "../src/notion/local-portfolio-control-tower-live.js";
const projectSchema = {
	id: "5".repeat(32),
	properties: { Name: { id: "title", type: "title" } },
};
function withColumns(...names: string[]) {
	return {
		...projectSchema,
		properties: {
			...projectSchema.properties,
			...Object.fromEntries(
				names.map((name) => [name, { type: "rich_text", id: name }]),
			),
		},
	};
}
test("requires complete project enumeration and preserves exact names", async () => {
	const request = vi.fn();
	const read = () =>
		fetchAllPages(
			{ request } as unknown as Parameters<typeof fetchAllPages>[0],
			"5".repeat(32),
			"Name",
			{ exactProjectIdentity: true, projectSchema },
		);
	for (const response of [
		{ results: [], has_more: true },
		{
			results: [],
			has_more: false,
			next_cursor: null,
			request_status: {
				type: "incomplete",
				incomplete_reason: "query_result_limit_reached",
			},
		},
		{ results: [] },
		{ has_more: false },
		{ has_more: false, results: [], next_cursor: "bad" },
	]) {
		request.mockResolvedValueOnce(response);
		await expect(read()).rejects.toThrow();
	}
	const part = { results: [], has_more: true, next_cursor: "first" };
	request.mockResolvedValueOnce(part).mockResolvedValueOnce(part);
	await expect(read()).rejects.toThrow(/pagination/);
	const page = {
		parent: { data_source_id: projectSchema.id },
		in_trash: false,
		id: "0123456789ab4def8123456789abcdef",
		url: "",
		properties: {
			Name: { id: "title", type: "title", title: [{ plain_text: "Alpha " }] },
		},
	};
	request
		.mockResolvedValueOnce(part)
		.mockResolvedValueOnce({ results: [page], has_more: false });
	request.mockResolvedValueOnce({ results: [page], has_more: false });
	expect((await read())[0]?.title).toBe("Alpha ");
	request.mockResolvedValueOnce({
		results: [
			{
				...page,
				properties: {
					...page.properties,
					Other: { ...page.properties.Name, id: "other" },
				},
			},
		],
		has_more: false,
	});
	await expect(read()).rejects.toThrow(/title schema/);
	const { registerProjectPage } =
		await import("../src/portfolio-audit/project-page-proof.js");
	const preview = {
		...page.properties.Name,
		has_more: false,
		title: Array.from({ length: 25 }, () => ({ plain_text: "x" })),
	};
	await expect(
		registerProjectPage({
			...page,
			title: "x".repeat(25),
			properties: { Name: preview },
		}),
	).rejects.toThrow(/Unverified/);
	const broken = {
		...page,
		properties: {
			...page.properties,
			"Project Key": { type: "rich_text", rich_text: [{ type: "text" }] },
		},
	};
	request.mockResolvedValueOnce({ results: [broken], has_more: false });
	await expect(read()).rejects.toThrow(/Unreadable/);
	request.mockResolvedValueOnce({ results: [broken], has_more: false });
	expect(
		await fetchAllPages(
			{ request } as unknown as Parameters<typeof fetchAllPages>[0],
			"5".repeat(32),
			"Name",
			{
				exactProjectIdentity: true,
				projectSchema,
				retainPartialSelectors: true,
			},
		),
	).toHaveLength(1);
	const capped = Array.from({ length: 25 }, (_, i) => ({
		plain_text: i === 0 ? "Alpha" : "",
	}));
	for (const field of ["Name", "Local Path", "Project Key"]) {
		const properties = {
			...page.properties,
			[field]:
				field === "Name"
					? { type: "title", title: capped }
					: { type: "rich_text", rich_text: capped },
		};
		request.mockResolvedValueOnce({
			results: [{ ...page, properties }],
			has_more: false,
		});
		await expect(read()).rejects.toThrow(
			field === "Name" ? /title schema/ : /Unreadable project identity/,
		);
	}
	const moved = {
		...page,
		parent: { data_source_id: projectSchema.id },
		in_trash: false,
		id: "01234567-89AB-4DEF-8123-456789ABCDEF",
		properties: {
			Name: { id: "title", type: "title", title: [{ plain_text: "Beta" }] },
		},
	};
	request
		.mockResolvedValueOnce({ ...part, results: [page] })
		.mockResolvedValueOnce({
			results: [moved],
			has_more: true,
			next_cursor: "second",
		})
		.mockResolvedValueOnce({ results: [], has_more: false });
	await expect(read()).rejects.toThrow(/repeated project page/);
});

test("an explicit continuation requires additional fragments and stable sibling identities", async () => {
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	const page = {
		parent: { data_source_id: projectSchema.id },
		in_trash: false,
		id: "1".repeat(32),
		last_edited_time: "2026-01-01",
		properties: {
			Name: {
				id: "title",
				type: "title",
				has_more: true,
				title: [{ plain_text: "Alpha" }],
			},
		},
	};
	const query = vi.fn().mockResolvedValue({ results: [page], has_more: false });
	const hydrate = vi.fn().mockResolvedValue([{ plain_text: "Alpha" }]);
	const revision = vi.fn().mockResolvedValue({
		id: page.id,
		parentDataSourceId: "5".repeat(32),
		inTrash: false,
		lastEditedTime: page.last_edited_time,
		properties: page.properties,
	});
	Object.assign(client, {
		queryDataSourcePages: query,
		retrieveFullTitle: hydrate,
		retrievePageState: revision,
	});
	const read = () =>
		fetchAllPages(client, "5".repeat(32), "Name", {
			exactProjectIdentity: true,
			projectSchema,
			retainPartialSelectors: true,
		});
	await expect(read()).rejects.toThrow(/Incomplete project title/);
	hydrate.mockResolvedValue([{ plain_text: "Alpha" }, { plain_text: " beta" }]);
	const { pageIdentity } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	revision.mockResolvedValueOnce({
		id: page.id,
		parentDataSourceId: projectSchema.id,
		inTrash: false,
		lastEditedTime: page.last_edited_time,
		properties: {
			...page.properties,
			Other: { ...page.properties.Name, id: "different" },
		},
	});
	await expect(read()).rejects.toThrow(/changed during/);
	const hydrated = (await read())[0]!;
	expect(pageIdentity(hydrated)?.title).toBe("Alpha beta");
	expect(Object.keys(hydrated.properties)).toEqual(["Name"]);
	expect(Object.keys(JSON.parse(JSON.stringify(hydrated.properties)))).toEqual([
		"Name",
	]);
	expect(
		Object.values(hydrated.properties).every(
			(cell) => typeof cell.type === "string",
		),
	).toBe(true);
	const cloned = structuredClone(hydrated);
	cloned.properties["Project Key"] = {
		type: "rich_text",
		rich_text: [{ plain_text: "foreign" }],
	};
	expect(pageIdentity(cloned)).toBeUndefined();
	const {
		joinProjectPages,
		indexIdentities,
		selectorText: readSelector,
	} = await import("../src/portfolio-audit/portfolio-truth.js");
	const bag = structuredClone(hydrated.properties);
	bag.Name = { type: "title", title: [{ plain_text: hydrated.title }] };
	bag["Project Key"] = cloned.properties["Project Key"];
	expect(readSelector({ properties: bag }, "Project Key").complete).toBe(false);
	const { lookup } = indexIdentities(
		[{ title: hydrated.title, path: "demo", key: "foreign" }],
		(x) => x,
	);
	const matches = joinProjectPages([{ ...hydrated, properties: bag }], lookup);
	expect(matches).toHaveLength(1);
	expect(matches[0]?.state).not.toBe("matched");
	const wrong = {
		id: "other",
		type: "rich_text",
		rich_text: [{ plain_text: "foreign" }],
	};
	Object.assign(page.properties, { "Project Key": wrong });
	const [normalized] = await fetchAllPages(client, projectSchema.id, "Name", {
		exactProjectIdentity: true,
		projectSchema: withColumns("Project Key"),
		retainPartialSelectors: true,
	});
	expect(normalized!.properties["Project Key"]?.type).toBe("missing");
	const { selectorText } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	expect(selectorText(normalized!, "Local Path").complete).toBe(true);
	expect(
		pageIdentity({
			...normalized!,
			properties: { ...normalized!.properties, "Project Key": wrong },
		}),
	).toBeUndefined();
	Reflect.deleteProperty(page.properties, "Project Key");
	expect(() => {
		hydrated.title = "Alpha";
	}).toThrow();
	expect(() => hydrated.properties.Name!.title!.pop()).toThrow();
	expect(pageIdentity(hydrated)?.title).toBe("Alpha beta");
	hydrate.mockResolvedValue([{ plain_text: "Alpha" }, { plain_text: " beta" }]);
	revision.mockResolvedValueOnce({
		id: page.id,
		parentDataSourceId: "5".repeat(32),
		inTrash: false,
		lastEditedTime: page.last_edited_time,
		properties: {
			...page.properties,
			"Project Key": {
				type: "rich_text",
				rich_text: [{ plain_text: "changed" }],
			},
		},
	});
	await expect(read()).rejects.toThrow(/changed during/);
	for (const flag of ["in_trash", "archived"]) {
		query.mockResolvedValueOnce({
			results: [
				{
					...page,
					in_trash: flag === "archived" ? true : false,
					[flag]: "false",
				},
			],
			has_more: false,
		});
		await expect(read()).rejects.toThrow(/lifecycle/);
		query.mockResolvedValueOnce({
			results: [
				{ ...page, in_trash: flag === "archived" ? true : false, [flag]: true },
			],
			has_more: false,
		});
		expect(await read()).toEqual([]);
	}
	const plain = Array.from({ length: 26 }, () => ({
		type: "text",
		plain_text: "abc",
	}));
	const literal = {
		Name: { type: "title", id: "title", title: plain, has_more: false },
	};
	query.mockResolvedValueOnce({
		results: [{ ...page, properties: literal }],
		has_more: false,
	});
	revision.mockResolvedValueOnce({
		id: page.id,
		parentDataSourceId: "5".repeat(32),
		inTrash: false,
		lastEditedTime: page.last_edited_time,
		properties: literal,
	});
	hydrate.mockResolvedValueOnce([
		...plain,
		{ type: "text", plain_text: "suffix" },
	]);
	await expect(read()).rejects.toThrow(/Inconsistent project title length/);
	const mixed = Array.from({ length: 26 }, (_, i) => ({
		type: "mention",
		mention: {
			type: i === 25 ? "user" : "date",
			...(i === 25 ? {} : { date: { start: "2026-01-01" } }),
			...(i === 25 ? { user: { id: "4".repeat(32) } } : {}),
		},
		plain_text: i === 25 ? "Anonymous" : "date",
	}));
	const properties = { Name: { type: "title", id: "title", title: mixed } };
	query.mockResolvedValueOnce({
		results: [{ ...page, properties }],
		has_more: false,
	});
	revision.mockResolvedValueOnce({
		id: page.id,
		parentDataSourceId: "5".repeat(32),
		inTrash: false,
		lastEditedTime: page.last_edited_time,
		properties,
	});
	hydrate.mockResolvedValueOnce(
		mixed.map((m, i) => (i === 25 ? { ...m, plain_text: "changed" } : m)),
	);
	await expect(read()).rejects.toThrow(/Inconsistent project title/);

	query
		.mockResolvedValueOnce({ results: [page], has_more: false })
		.mockResolvedValueOnce({ results: [], has_more: false });
	await expect(read()).rejects.toThrow(/inventory changed/);
});
test("hydration respects explicit completion and concrete reference targets", async () => {
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	for (const type of ["page", "user"]) {
		const ref = (n: number, plain_text: string) => ({
			type: "mention",
			mention: { type, [type]: { id: String(n).repeat(32) } },
			plain_text,
		});
		const prefix = Array.from({ length: 25 }, () => ref(1, "a"));
		const preview = ref(1, type === "page" ? "Untitled" : "Anonymous");
		for (const conflict of ["complete", "target", "ok"]) {
			const Name = {
				id: "title",
				type: "title",
				title: conflict === "complete" ? prefix : [...prefix, preview],
			};
			const page = {
				parent: { data_source_id: projectSchema.id },
				in_trash: false,
				id: "3".repeat(32),
				last_edited_time: "2026-01-01",
				properties: { Name },
			};
			Object.assign(client, {
				queryDataSourcePages: async () => ({
					results: [page],
					has_more: false,
				}),
				retrieveFullTitle: async () => [
					...prefix,
					ref(conflict === "target" ? 2 : 1, "resolved"),
				],
				retrievePageState: async () => ({
					id: page.id,
					parentDataSourceId: "5".repeat(32),
					inTrash: false,
					lastEditedTime: page.last_edited_time,
					properties: {
						Name: conflict === "complete" ? { ...Name, has_more: false } : Name,
					},
				}),
			});
			const read = fetchAllPages(client, "5".repeat(32), "Name", {
				exactProjectIdentity: true,
				projectSchema,
				retainPartialSelectors: true,
			});
			if (conflict === "ok")
				expect((await read)[0]?.title).toBe("a".repeat(25) + "resolved");
			else await expect(read).rejects.toThrow(/changed during|Inconsistent/);
		}
	}
});
test("hydrated mention targets are mandatory and stable across inventory reads", async () => {
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	const prefix = Array.from({ length: 25 }, () => ({
		type: "text",
		plain_text: "a",
	}));
	const page = {
		parent: { data_source_id: projectSchema.id },
		in_trash: false,
		id: "1".repeat(32),
		last_edited_time: "2026-01-01",
		properties: {
			Name: { id: "title", type: "title", title: prefix, has_more: true },
		},
	};
	const mention = (id?: string) => ({
		type: "mention",
		plain_text: "Untitled",
		mention: { type: "page", page: { id } },
	});
	const hydrate = vi.fn();
	Object.assign(client, {
		queryDataSourcePages: async () => ({ results: [page], has_more: false }),
		retrieveFullTitle: hydrate,
		retrievePageState: async () => ({
			id: page.id,
			parentDataSourceId: "5".repeat(32),
			inTrash: false,
			lastEditedTime: page.last_edited_time,
			properties: page.properties,
		}),
	});
	const read = () =>
		fetchAllPages(client, "5".repeat(32), "Name", {
			exactProjectIdentity: true,
			projectSchema,
			retainPartialSelectors: true,
		});
	hydrate.mockResolvedValue([...prefix, mention()]);
	await expect(read()).rejects.toThrow(/reference target/);
	hydrate.mockResolvedValue([...prefix, mention("2".repeat(32))]);
	expect((await read())[0]?.title).toBe("a".repeat(25) + "Untitled");
	hydrate.mockResolvedValueOnce([...prefix, mention("3".repeat(32))]);
	await expect(read()).rejects.toThrow(/inventory changed/);
});
test("rejects unexplained suffixes and missing references before the cap", async () => {
	const ref = (id?: string) => ({
		plain_text: "Untitled",
		type: "mention",
		mention: { type: "page", page: { id } },
	});
	const refs = Array.from({ length: 25 }, () => ref("1".repeat(32)));
	const full = [...refs, { type: "text", plain_text: "Alpha" }];
	for (const kind of ["suffix", "missing", "placeholder", "contradictory"]) {
		const client = Object.create(
			DirectNotionClient.prototype,
		) as DirectNotionClient;
		const title =
			kind === "suffix"
				? full
				: kind === "missing"
					? [ref(), ...full.slice(1)]
					: [
							...refs,
							kind === "contradictory"
								? { ...ref(), equation: { expression: "Beta" } }
								: ref(),
						];
		const page = {
			parent: { data_source_id: projectSchema.id },
			in_trash: false,
			id: "3".repeat(32),
			last_edited_time: "2026-01-01",
			properties: { Name: { id: "title", type: "title", title } },
		};
		Object.assign(client, {
			queryDataSourcePages: async () => ({ results: [page], has_more: false }),
			retrievePageState: async () => ({
				id: page.id,
				parentDataSourceId: "5".repeat(32),
				inTrash: false,
				lastEditedTime: page.last_edited_time,
				properties: page.properties,
			}),
			retrieveFullTitle: async () =>
				kind === "suffix"
					? [...full, { type: "text", plain_text: " Beta" }]
					: kind === "missing"
						? full
						: [...refs, { ...ref("2".repeat(32)), plain_text: "Beta" }],
		});
		const result = fetchAllPages(client, "5".repeat(32), "Name", {
			exactProjectIdentity: true,
			projectSchema,
			retainPartialSelectors: true,
		});
		if (kind === "placeholder")
			expect((await result)[0]?.title).toBe("Untitled".repeat(25) + "Beta");
		else await expect(result).rejects.toThrow(/Inconsistent/);
	}
});
test("compares ordered selector references across paginated scans", async () => {
	for (const target of ["database", "user", "page"])
		for (const name of ["Local Path", "Project Key"]) {
			const request = vi.fn();
			for (const id of ["1", "2"]) {
				const page = {
					parent: { data_source_id: projectSchema.id },
					in_trash: false,
					id: "3".repeat(32),
					properties: {
						Name: {
							id: "title",
							type: "title",
							title: [{ plain_text: "Alpha" }],
						},
						[name]: {
							id: name,
							type: "rich_text",
							rich_text: [
								{
									type: "mention",
									plain_text: "same",
									mention: { type: target, [target]: { id: id.repeat(32) } },
								},
							],
						},
					},
				};
				request
					.mockResolvedValueOnce({
						results: [],
						has_more: true,
						next_cursor: "next",
					})
					.mockResolvedValueOnce({ results: [page], has_more: false });
			}
			await expect(
				fetchAllPages(
					{ request } as unknown as Parameters<typeof fetchAllPages>[0],
					"5".repeat(32),
					"Name",
					{ exactProjectIdentity: true, projectSchema: withColumns(name) },
				),
			).rejects.toThrow(/inventory changed/);
		}
});
test("compares link targets even when project labels match", async () => {
	const request = vi.fn();
	for (const href of [
		"https://example.invalid/a",
		"https://example.invalid/b",
	]) {
		const page = {
			parent: { data_source_id: projectSchema.id },
			in_trash: false,
			id: "3".repeat(32),
			properties: {
				Name: {
					id: "title",
					type: "title",
					title: [
						{
							type: "text",
							plain_text: "Alpha",
							href,
							text: { link: { url: href } },
						},
					],
				},
			},
		};
		request
			.mockResolvedValueOnce({
				results: [],
				has_more: true,
				next_cursor: "next",
			})
			.mockResolvedValueOnce({ results: [page], has_more: false });
	}
	await expect(
		fetchAllPages(
			{ request } as unknown as Parameters<typeof fetchAllPages>[0],
			"5".repeat(32),
			"Name",
			{ exactProjectIdentity: true, projectSchema },
		),
	).rejects.toThrow(/inventory changed/);
});
test("a filtered namesake cannot establish uniqueness", async () => {
	const request = vi.fn().mockResolvedValue({
		results: [
			{
				parent: { data_source_id: projectSchema.id },
				in_trash: false,
				id: "1".repeat(32),
				properties: {
					Name: {
						id: "title",
						type: "title",
						title: [{ plain_text: "Alpha" }],
					},
				},
			},
		],
		has_more: false,
	});
	await expect(
		fetchAllPages(
			{ request } as unknown as Parameters<typeof fetchAllPages>[0],
			"5".repeat(32),
			"Name",
			{
				exactProjectIdentity: true,
				projectSchema,
				filter: { property: "Active", checkbox: { equals: true } },
			},
		),
	).rejects.toThrow(/filters/);
	expect(request).not.toHaveBeenCalled();
});
test("keeps date selectors and withholds capped reference claims without dropping pages", async () => {
	const { selectorText, pageIdentity } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const rich = (id: string, rich_text: unknown[]) => ({
		id,
		type: "rich_text",
		rich_text,
	});
	const page = {
		parent: { data_source_id: projectSchema.id },
		in_trash: false,
		id: "3".repeat(32),
		properties: {
			Name: { id: "title", type: "title", title: [{ plain_text: "Alpha" }] },
			"Local Path": rich("Local Path", [
				{
					type: "mention",
					plain_text: "today",
					mention: { type: "date", date: { start: "2026-01-01" } },
				},
			]),
			"Project Key": rich(
				"Project Key",
				Array.from({ length: 26 }, (_, i) => ({
					type: "mention",
					plain_text: i === 25 ? "Untitled" : "a",
					mention: {
						type: "page",
						page: i === 25 ? undefined : { id: "1".repeat(32) },
					},
				})),
			),
		},
	};
	const request = vi
		.fn()
		.mockResolvedValue({ results: [page], has_more: false });
	const [row] = await fetchAllPages(
		{ request } as unknown as Parameters<typeof fetchAllPages>[0],
		"5".repeat(32),
		"Name",
		{
			exactProjectIdentity: true,
			projectSchema: withColumns("Local Path", "Project Key"),
			retainPartialSelectors: true,
		},
	);
	expect(selectorText(row!, "Local Path")).toEqual({
		complete: true,
		text: "today",
	});
	expect(selectorText(row!, "Project Key")).toEqual({
		complete: false,
		text: "a".repeat(25),
	});
	expect(pageIdentity(row!)).toBeUndefined();
});
test("rejects disagreement between inline and hydrated dates with identical labels", async () => {
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	const date = (start: string) => ({
		type: "mention",
		plain_text: "Monday",
		mention: { type: "date", date: { start } },
	});
	const page = {
		parent: { data_source_id: projectSchema.id },
		in_trash: false,
		id: "1".repeat(32),
		last_edited_time: "2026-01-01",
		properties: {
			Name: {
				type: "title",
				id: "title",
				has_more: true,
				title: [date("2026-01-05")],
			},
		},
	};
	Object.assign(client, {
		queryDataSourcePages: async () => ({ results: [page], has_more: false }),
		retrievePageState: async () => ({
			id: page.id,
			parentDataSourceId: "5".repeat(32),
			inTrash: false,
			lastEditedTime: page.last_edited_time,
			properties: page.properties,
		}),
		retrieveFullTitle: async () => [
			date("2026-01-12"),
			{ plain_text: " beta" },
		],
	});
	await expect(
		fetchAllPages(client, "5".repeat(32), "Name", {
			exactProjectIdentity: true,
			projectSchema,
			retainPartialSelectors: true,
		}),
	).rejects.toThrow(/Inconsistent/);
});
test("preserves preview selectors and neighboring pages while checking target URLs", async () => {
	const request = vi.fn();
	const read = () =>
		fetchAllPages(
			{ request } as unknown as Parameters<typeof fetchAllPages>[0],
			"5".repeat(32),
			"Name",
			{
				exactProjectIdentity: true,
				projectSchema: withColumns("Local Path"),
				retainPartialSelectors: true,
			},
		);
	for (const url of ["a", "a", "a", "b"]) {
		const Name = {
			id: "title",
			type: "title",
			title: [{ plain_text: "Alpha" }],
		};
		const preview = {
			type: "mention",
			mention: {
				type: "link_preview",
				link_preview: { url: "https://example.invalid/" + url },
			},
			plain_text: "same",
		};
		request
			.mockResolvedValueOnce({
				results: [
					{
						parent: { data_source_id: projectSchema.id },
						in_trash: false,
						id: "1".repeat(32),
						properties: {
							Name,
							"Local Path": {
								id: "Local Path",
								type: "rich_text",
								rich_text: [preview],
							},
						},
					},
				],
				has_more: true,
				next_cursor: "next",
			})
			.mockResolvedValueOnce({
				results: [
					{
						parent: { data_source_id: projectSchema.id },
						in_trash: false,
						id: "2".repeat(32),
						properties: {
							Name: {
								id: "title",
								type: "title",
								title: [{ plain_text: "Beta" }],
							},
						},
					},
				],
				has_more: false,
			});
	}
	expect(await read()).toHaveLength(2);
	await expect(read()).rejects.toThrow(/inventory changed/);
});
test("only omitted post-cap references explain additional fragments", async () => {
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	const ref = {
		type: "mention",
		plain_text: "A",
		mention: { type: "page", page: { id: "1".repeat(32) } },
	};
	const refs = Array.from({ length: 25 }, () => ref);
	const page = {
		parent: { data_source_id: projectSchema.id },
		in_trash: false,
		id: "1".repeat(32),
		last_edited_time: "2026-01-01",
		properties: {
			Name: {
				type: "title",
				id: "title",
				title: [...refs, { plain_text: "!" }],
			},
		},
	};
	const hydrate = vi
		.fn()
		.mockResolvedValue([...refs, ref, { plain_text: "!" }]);
	Object.assign(client, {
		queryDataSourcePages: async () => ({ results: [page], has_more: false }),
		retrievePageState: async () => ({
			id: page.id,
			parentDataSourceId: "5".repeat(32),
			inTrash: false,
			lastEditedTime: page.last_edited_time,
			properties: page.properties,
		}),
		retrieveFullTitle: hydrate,
	});
	const read = () =>
		fetchAllPages(client, "5".repeat(32), "Name", {
			exactProjectIdentity: true,
			projectSchema,
			retainPartialSelectors: true,
		});
	expect((await read())[0]?.title).toBe("A".repeat(26) + "!");
	expect(hydrate).toHaveBeenCalledTimes(2);
	hydrate.mockResolvedValueOnce([
		...refs,
		ref,
		{ plain_text: "!" },
		{ plain_text: "suffix" },
	]);
	await expect(read()).rejects.toThrow(/length/);
});
test("incomplete preview and date references cannot authorize an identity", async () => {
	const { inlineSelector: selectorText } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	for (const mention of [
		{ type: "date", date: {} },
		{ type: "link_preview", link_preview: {} },
	]) {
		const fragment = { type: "mention", mention, plain_text: "Alpha" };
		const properties = {
			"Local Path": { type: "rich_text", rich_text: [fragment] },
		};
		expect(selectorText({ properties }, "Local Path").complete).toBe(false);
		for (const hydrated of [true, false]) {
			const page = {
				parent: { data_source_id: projectSchema.id },
				in_trash: false,
				id: "1".repeat(32),
				last_edited_time: "2026-01-01",
				properties: {
					Name: {
						type: "title",
						id: "title",
						title: hydrated ? [] : [fragment],
						has_more: hydrated,
					},
				},
			};
			Object.assign(client, {
				queryDataSourcePages: async () => ({
					results: [page],
					has_more: false,
				}),
				retrievePageState: async () => ({
					id: page.id,
					parentDataSourceId: "5".repeat(32),
					inTrash: false,
					lastEditedTime: page.last_edited_time,
					properties: page.properties,
				}),
				retrieveFullTitle: async () => [fragment],
			});
			await expect(
				fetchAllPages(client, "5".repeat(32), "Name", {
					exactProjectIdentity: true,
					projectSchema,
					retainPartialSelectors: true,
				}),
			).rejects.toThrow(/target/);
		}
	}
});
test("contradictory link metadata cannot agree across scans", async () => {
	const request = vi.fn();
	const href = "https://example.invalid/";
	for (const link of [null, { url: href }]) {
		const page = {
			parent: { data_source_id: projectSchema.id },
			in_trash: false,
			id: "3".repeat(32),
			properties: {
				Name: {
					id: "title",
					type: "title",
					title: [{ type: "text", plain_text: "same", href, text: { link } }],
				},
			},
		};
		request
			.mockResolvedValueOnce({
				results: [],
				has_more: true,
				next_cursor: "next",
			})
			.mockResolvedValueOnce({ results: [page], has_more: false });
	}
	await expect(
		fetchAllPages(
			{ request } as unknown as Parameters<typeof fetchAllPages>[0],
			"5".repeat(32),
			"Name",
			{ exactProjectIdentity: true, projectSchema },
		),
	).rejects.toThrow(/Inconsistent/);
});
test("only supported inline fragments can supply exact labels and selectors", async () => {
	const { selectorText } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const request = vi.fn();
	const read = () =>
		fetchAllPages(
			{ request } as unknown as Parameters<typeof fetchAllPages>[0],
			"5".repeat(32),
			"Name",
			{
				exactProjectIdentity: true,
				projectSchema: withColumns("Project Key"),
				retainPartialSelectors: true,
			},
		);
	const emoji = (id: string) => ({
		type: "mention",
		mention: { type: "custom_emoji", custom_emoji: { id } },
		plain_text: "Alpha",
	});
	const page = (fragment: unknown) => ({
		parent: { data_source_id: projectSchema.id },
		in_trash: false,
		id: "3".repeat(32),
		properties: {
			Name: { id: "title", type: "title", title: [fragment] },
			"Project Key": {
				id: "Project Key",
				type: "rich_text",
				rich_text: [fragment],
			},
		},
	});
	for (const fragment of [
		{ type: "unsupported", plain_text: "Alpha" },
		emoji("bad"),
	]) {
		request.mockResolvedValueOnce({
			results: [page(fragment)],
			has_more: false,
		});
		await expect(read()).rejects.toThrow();
		request.mockResolvedValueOnce({
			results: [
				{
					properties: {
						...page(fragment).properties,
						Name: { id: "title", type: "title", title: [{ plain_text: "A" }] },
					},
					parent: { data_source_id: projectSchema.id },
					in_trash: false,
					id: "3".repeat(32),
				},
			],
			has_more: false,
		});
		expect(selectorText((await read())[0]!, "Project Key").complete).toBe(
			false,
		);
	}
	request.mockResolvedValueOnce({
		results: [page(emoji("1".repeat(32)))],
		has_more: false,
	});
	const [row] = await read();
	expect(row?.title).toBe("Alpha");
	expect(selectorText(row!, "Project Key")).toEqual({
		text: "Alpha",
		complete: true,
	});
	for (const id of ["1", "2"]) {
		request
			.mockResolvedValueOnce({
				results: [],
				has_more: true,
				next_cursor: "next",
			})
			.mockResolvedValueOnce({
				results: [page(emoji(id.repeat(32)))],
				has_more: false,
			});
	}
	await expect(read()).rejects.toThrow(/inventory changed/);
});
test("rejects an incomplete or contradictory refreshed preview before publishing", async () => {
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	const first = {
		type: "text",
		plain_text: "Alpha",
		text: { content: "Alpha" },
	};
	const Name = { type: "title", id: "title", title: [first], has_more: true };
	const page = {
		parent: { data_source_id: projectSchema.id },
		in_trash: false,
		id: "1".repeat(32),
		properties: { Name },
		last_edited_time: "2026-01-01",
	};
	for (const change of [
		{ unsupported: true },
		{ incomplete: true },
		{ text: { content: "Beta" } },
	]) {
		Object.assign(client, {
			queryDataSourcePages: async () => ({ results: [page], has_more: false }),
			retrieveFullTitle: async () => [
				first,
				{ type: "text", plain_text: " beta" },
			],
			retrievePageState: async () => ({
				id: page.id,
				parentDataSourceId: "5".repeat(32),
				inTrash: false,
				lastEditedTime: page.last_edited_time,
				properties: { Name: { ...Name, title: [{ ...first, ...change }] } },
			}),
		});
		await expect(
			fetchAllPages(client, "5".repeat(32), "Name", {
				exactProjectIdentity: true,
				projectSchema,
				retainPartialSelectors: true,
			}),
		).rejects.toThrow(/Inconsistent/);
	}
});
test("the property endpoint and inventory share rich text validation", async () => {
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	const mention = (type: string, value: unknown) => ({
		type: "mention",
		plain_text: "A",
		mention: { type, [type]: value },
	});
	const title = [
		mention("date", { start: "2026-01-01" }),
		mention("custom_emoji", {
			id: "1".repeat(32),
			url: "https://example.invalid/one",
		}),
		mention("link_preview", { url: "https://example.invalid/preview" }),
		mention("link_mention", { href: "https://example.invalid/mention" }),
		mention("template_mention", {
			type: "template_mention_user",
			template_mention_user: "me",
		}),
		{ type: "equation", plain_text: "A", equation: { expression: "A" } },
		{
			type: "text",
			plain_text: "A",
			href: "https://example.invalid/linked",
			text: { content: "A", link: { url: "https://example.invalid/linked" } },
		},
		...Array.from({ length: 18 }, () => ({
			type: "text",
			plain_text: "A",
			text: { content: "A", link: null },
		})),
	];
	const page = {
		parent: { data_source_id: projectSchema.id },
		in_trash: false,
		id: "1".repeat(32),
		last_edited_time: "2026-01-01",
		properties: { Name: { type: "title", id: "title", title } },
	};
	const response = (fragments: unknown[]) => ({
		property_item: { id: "title", type: "title", next_url: null },
		results: fragments.map((title) => ({ id: "title", type: "title", title })),
		has_more: false,
		next_cursor: null,
	});
	const requestJson = vi.fn().mockResolvedValue(response(title));
	Object.assign(client, {
		http: { requestJson },
		queryDataSourcePages: async () => ({ results: [page], has_more: false }),
		retrievePageState: async () => ({
			id: page.id,
			parentDataSourceId: "5".repeat(32),
			inTrash: false,
			lastEditedTime: page.last_edited_time,
			properties: page.properties,
		}),
	});
	const read = () =>
		fetchAllPages(client, "5".repeat(32), "Name", {
			exactProjectIdentity: true,
			projectSchema,
		});
	const row = (await read())[0]!;
	expect(row.title).toBe("A".repeat(25));
	expect(
		row.properties.Name?.title?.find((item) => item.href)?.text?.link?.url,
	).toBe("https://example.invalid/linked");
	expect(requestJson).toHaveBeenCalledTimes(4);
	for (const bad of [
		mention("date", {}),
		mention("custom_emoji", {}),
		mention("link_preview", {}),
		mention("link_mention", {}),
		mention("template_mention", {}),
		{ type: "equation", plain_text: "A", equation: {} },
	]) {
		requestJson.mockResolvedValueOnce(response([bad, ...title.slice(1)]));
		await expect(read()).rejects.toThrow(/Unsupported/);
	}
});
test("selector claims stop at contradictory links", async () => {
	const { inlineSelector: selectorText } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const rich_text = [
		{ plain_text: "team-" },
		{
			type: "text",
			plain_text: "alpha",
			href: "https://example.invalid/a",
			text: { link: { url: "https://example.invalid/b" } },
		},
	];
	expect(
		selectorText(
			{ properties: { "Project Key": { type: "rich_text", rich_text } } },
			"Project Key",
		),
	).toEqual({ text: "team-", complete: false });
});
test("an equation with conflicting text in the refreshed preview is rejected", async () => {
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	const first = {
		type: "equation",
		plain_text: "Alpha",
		equation: { expression: "Alpha" },
	};
	const Name = { id: "title", type: "title", title: [first], has_more: true };
	const page = {
		parent: { data_source_id: projectSchema.id },
		in_trash: false,
		id: "1".repeat(32),
		last_edited_time: "2026-01-01",
		properties: { Name },
	};
	Object.assign(client, {
		queryDataSourcePages: async () => ({ results: [page], has_more: false }),
		retrieveFullTitle: async () => [first, { plain_text: "!" }],
		retrievePageState: async () => ({
			id: page.id,
			parentDataSourceId: "5".repeat(32),
			inTrash: false,
			lastEditedTime: page.last_edited_time,
			properties: {
				Name: { ...Name, title: [{ ...first, text: { content: "Beta" } }] },
			},
		}),
	});
	await expect(
		fetchAllPages(client, "5".repeat(32), "Name", {
			exactProjectIdentity: true,
			projectSchema,
		}),
	).rejects.toThrow(/Inconsistent/);
});
test("conflicting mention destinations never supply a selector or title", async () => {
	const { inlineSelector: selectorText } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const request = vi.fn();
	const dual = { template_mention_user: "me", template_mention_date: "today" };
	for (const mention of [
		{
			type: "link_preview",
			link_preview: { url: "https://example.invalid/b" },
		},
		{
			type: "link_mention",
			link_mention: { href: "https://example.invalid/b" },
		},
		...["template_mention_user", "template_mention_date"].map((type) => ({
			type: "template_mention",
			template_mention: { type, ...dual },
		})),
	]) {
		const fragment = {
			type: "mention",
			plain_text: "Alpha",
			mention,
			...(mention.type === "template_mention"
				? {}
				: { href: "https://example.invalid/a" }),
		};
		const properties = {
			Name: { id: "title", type: "title", title: [fragment] },
			"Project Key": { type: "rich_text", rich_text: [fragment] },
		};
		expect(selectorText({ properties }, "Project Key").complete).toBe(false);
		request.mockResolvedValueOnce({
			results: [
				{
					parent: { data_source_id: projectSchema.id },
					in_trash: false,
					id: "1".repeat(32),
					properties,
				},
			],
			has_more: false,
		});
		await expect(
			fetchAllPages(
				{ request } as unknown as Parameters<typeof fetchAllPages>[0],
				"5".repeat(32),
				"Name",
				{
					exactProjectIdentity: true,
					projectSchema,
					retainPartialSelectors: true,
				},
			),
		).rejects.toThrow(/Inconsistent/);
	}
});
test("equations and Notion destinations agree with the asserted identity", async () => {
	const { inlineSelector: selectorText } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const request = vi.fn();
	const id = "01234567-89ab-4def-8123-456789abcdef";
	const compact = id.replaceAll("-", "");
	const other = "2".repeat(32);
	const ref = (type: string, target: string, path: string) => ({
		type: "mention",
		plain_text: "Alpha",
		href: "https://www.notion.so/" + path,
		mention: { type, [type]: { id: target } },
	});
	for (const [fragment, valid] of [
		[
			{
				type: "equation",
				plain_text: "Alpha",
				equation: { expression: "Beta" },
			},
			false,
		],
		[ref("page", id, "team/Alpha-" + other), false],
		[ref("page", id, "pricing"), false],
		[ref("database", id, other + "?v=" + compact), false],
		[ref("page", id, compact), true],
		[ref("page", compact, "Alpha-" + id.toUpperCase()), true],
		[ref("page", id, other + "?p=" + compact), true],
		[ref("page", id, compact + "?p=" + other), false],
	] as const) {
		const properties = {
			Name: { id: "title", type: "title", title: [fragment] },
			"Project Key": {
				id: "Project Key",
				type: "rich_text",
				rich_text: [fragment],
			},
		};
		expect(selectorText({ properties }, "Project Key").complete).toBe(valid);
		request.mockResolvedValueOnce({
			results: [
				{
					parent: { data_source_id: projectSchema.id },
					in_trash: false,
					id: "1".repeat(32),
					properties,
				},
			],
			has_more: false,
		});
		const read = fetchAllPages(
			{ request } as unknown as Parameters<typeof fetchAllPages>[0],
			"5".repeat(32),
			"Name",
			{ exactProjectIdentity: true, projectSchema: withColumns("Project Key") },
		);
		if (valid) expect(await read).toHaveLength(1);
		else await expect(read).rejects.toThrow(/Inconsistent/);
	}
});
test("aligns retained placeholders with omitted references without losing trailing text", async () => {
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	const ref = (id?: string) => ({
		plain_text: id ? "A" : "Anonymous",
		type: "mention",
		mention: { type: "user", user: { id } },
	});
	const refs = Array.from({ length: 25 }, () => ref("1".repeat(32)));
	const page = {
		parent: { data_source_id: projectSchema.id },
		in_trash: false,
		id: "1".repeat(32),
		last_edited_time: "2026-01-01",
		properties: {
			Name: {
				id: "title",
				type: "title",
				title: [...refs, ref(), { plain_text: "!" }],
			},
		},
	};
	const hydrate = vi
		.fn()
		.mockResolvedValue([
			...refs,
			ref("2".repeat(32)),
			ref("3".repeat(32)),
			{ plain_text: "!" },
		]);
	Object.assign(client, {
		queryDataSourcePages: async () => ({ results: [page], has_more: false }),
		retrievePageState: async () => ({
			id: page.id,
			parentDataSourceId: "5".repeat(32),
			inTrash: false,
			lastEditedTime: page.last_edited_time,
			properties: page.properties,
		}),
		retrieveFullTitle: hydrate,
	});
	const read = () =>
		fetchAllPages(client, "5".repeat(32), "Name", {
			exactProjectIdentity: true,
			projectSchema,
		});
	expect((await read())[0]?.title).toBe("A".repeat(27) + "!");
	hydrate.mockResolvedValueOnce([
		...refs,
		ref("2".repeat(32)),
		ref("3".repeat(32)),
		{ plain_text: "?" },
	]);
	await expect(read()).rejects.toThrow(/Inconsistent/);
});
test("withholds missing cells in known columns and refuses contradictory lifecycle aliases", async () => {
	const source = "5".repeat(32);
	const { selectorText } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const request = vi.fn();
	const read = (retainPartialSelectors: boolean) =>
		fetchAllPages(
			{ request } as unknown as Parameters<typeof fetchAllPages>[0],
			source,
			"Name",
			{
				exactProjectIdentity: true,
				projectSchema: withColumns("Project Key", "Local Path"),
				retainPartialSelectors,
			},
		);
	const Name = { id: "title", type: "title", title: [{ plain_text: "Twin" }] };
	const a = {
		parent: { data_source_id: projectSchema.id },
		in_trash: false,
		id: "1".repeat(32),
		properties: { Name },
	};
	const b = { ...a, id: "2".repeat(32) };
	request.mockResolvedValueOnce({
		has_more: false,
		results: [
			a,
			{
				...b,
				parent: { data_source_id: projectSchema.id },
				in_trash: false,
				archived: true,
			},
		],
	});
	await expect(read(true)).rejects.toThrow(/lifecycle/);
	for (const name of ["Project Key", "Local Path"] as const) {
		request.mockResolvedValue({
			has_more: false,
			results: [
				{
					...a,
					properties: {
						Name,
						[name]: {
							id: name,
							type: "rich_text",
							rich_text: [{ plain_text: "a" }],
						},
					},
				},
				{
					...b,
					properties: {
						Name: {
							id: "title",
							type: "title",
							title: [{ plain_text: "Other" }],
						},
					},
				},
			],
		});
		await expect(read(false)).rejects.toThrow(/Missing project selector/);
		const rows = await read(true);
		expect(selectorText(rows[1]!, name)).toEqual({ complete: false, text: "" });
		expect(b.properties).toEqual({ Name });
	}
});
test("a final refresh cannot certify a moved or trashed project", async () => {
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	const source = "5".repeat(32);
	const item = {
		type: "text",
		plain_text: "a",
		text: { content: "a", link: null },
	};
	const page = {
		id: "1".repeat(32),
		properties: {
			Name: { id: "title", type: "title", title: Array(25).fill(item) },
		},
		parent: { type: "data_source_id", data_source_id: source },
		last_edited_time: "2026-01-01",
		in_trash: false,
		archived: false,
	};
	const title = {
		property_item: { id: "title", type: "title" },
		results: Array(25).fill({ id: "title", type: "title", title: item }),
		has_more: false,
	};
	for (const change of [
		{ parent: { data_source_id: source, page_id: "1".repeat(32) } },
		{ parent: { type: "data_source_id", data_source_id: "6".repeat(32) } },
		{ in_trash: true, archived: true },
		{ in_trash: true },
		{},
	]) {
		let reads = 0;
		Object.assign(client, {
			http: {
				requestJson: async (path: string) =>
					path.includes("/query")
						? { results: [page], has_more: false }
						: path.includes("/properties/")
							? title
							: ++reads === 1
								? page
								: { ...page, ...change },
			},
		});
		const run = fetchAllPages(client, source, "Name", {
			exactProjectIdentity: true,
			projectSchema,
		});
		if (Object.keys(change).length)
			await expect(run).rejects.toThrow(/changed during/);
		else expect(await run).toHaveLength(1);
		expect(reads).toBe(2);
	}
});
test("SDK and direct transports share pagination and page membership checks", async () => {
	const source = "5".repeat(32);
	const title = Array.from({ length: 25 }, () => ({
		type: "text",
		plain_text: "A",
		text: { content: "A", link: null },
	}));
	const page = {
		id: "1".repeat(32),
		last_edited_time: "2026-01-01",
		properties: {
			Name: {
				id: "title",
				type: "title",
				title: title.map(({ plain_text }) => ({ plain_text })),
			},
		},
		parent: { type: "data_source_id", data_source_id: source },
		in_trash: false,
	};
	const request = vi.fn(async ({ path, method, query }) => {
		if (method === "post") return { results: [page], has_more: false };
		if (path === "pages/" + page.id) return page;
		expect(path).toBe("pages/" + page.id + "/properties/title");
		const next = query.start_cursor === "second";
		return {
			results: (next ? title.slice(15) : title.slice(0, 15)).map((title) => ({
				type: "title",
				id: "title",
				title,
			})),
			property_item: { id: "title", type: "title" },
			has_more: !next,
			next_cursor: next ? null : "second",
		};
	});
	const run = () =>
		fetchAllPages(
			{ request } as unknown as Parameters<typeof fetchAllPages>[0],
			source,
			"Name",
			{ exactProjectIdentity: true, projectSchema },
		);
	expect((await run())[0]?.title).toBe("A".repeat(25));
	expect(request).toHaveBeenCalledTimes(12);
	for (const t of [title, title.slice(0, 1)]) {
		request.mockReset().mockResolvedValue({
			results: [
				{
					...page,
					id: "malformed",
					properties: { Name: { ...page.properties.Name, title: t } },
				},
			],
			has_more: false,
		});
		await expect(run()).rejects.toThrow(/page id/);
		expect(request).toHaveBeenCalledTimes(1);
	}
});
test("trashed pages can establish a known selector column", async () => {
	const Name = { id: "title", type: "title", title: [{ plain_text: "Alpha" }] };
	const request = vi.fn().mockResolvedValue({
		has_more: false,
		results: [
			{
				parent: { data_source_id: projectSchema.id },
				in_trash: false,
				id: "1".repeat(32),
				properties: { Name },
			},
			{
				id: "2".repeat(32),
				in_trash: true,
				properties: {
					Name,
					"Project Key": { type: "rich_text", rich_text: [] },
				},
			},
		],
	});
	const run = (retainPartialSelectors: boolean) =>
		fetchAllPages(
			{ request } as unknown as Parameters<typeof fetchAllPages>[0],
			"5".repeat(32),
			"Name",
			{ exactProjectIdentity: true, projectSchema, retainPartialSelectors },
		);
	await expect(run(false)).rejects.toThrow(/Missing project selector/);
	const { selectorText } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	expect(selectorText((await run(true))[0]!, "Project Key")).toEqual({
		complete: false,
		text: "",
	});
});
test("schema distinguishes omitted selectors and rejects unknown lifecycle", async () => {
	const page = {
		id: "1".repeat(32),
		properties: {
			Name: { id: "title", type: "title", title: [{ plain_text: "Alpha" }] },
		},
	};
	const client = Object.assign(Object.create(DirectNotionClient.prototype), {
		queryDataSourcePages: vi.fn(),
		retrievePageState: vi.fn().mockResolvedValue({ inTrash: true }),
	});
	const run = (retainPartialSelectors = false) =>
		fetchAllPages(client, projectSchema.id, "Name", {
			exactProjectIdentity: true,
			projectSchema: {
				...projectSchema,
				properties: {
					...projectSchema.properties,
					"Project Key": { type: "rich_text" },
				},
			},
			retainPartialSelectors,
		});
	client.queryDataSourcePages
		.mockResolvedValueOnce({ results: [page], has_more: false })
		.mockResolvedValue({
			results: [
				{
					...page,
					parent: { data_source_id: projectSchema.id },
					archived: false,
				},
			],
			has_more: false,
		});
	await expect(run()).rejects.toThrow(/lifecycle/);
	await expect(run()).rejects.toThrow(/selector cell/);
	expect((await run(true))[0]?.properties["Project Key"]?.type).toBe("missing");
	await expect(
		fetchAllPages(client, projectSchema.id, "Name", {
			exactProjectIdentity: true,
		}),
	).rejects.toThrow(/schema/);
});

test("exact reads snapshot their limits and reject contradictory parents and types", async () => {
	const page = {
		parent: { data_source_id: projectSchema.id },
		in_trash: false,
		id: "1".repeat(32),
		properties: {
			Name: { id: "title", type: "title", title: [{ plain_text: "Twin" }] },
			"Project Key": { id: "Project Key", type: "rich_text", rich_text: [] },
		},
	};
	const request = vi.fn().mockResolvedValue({
		results: [page, { ...page, id: "2".repeat(32) }],
		has_more: false,
	});
	const options = {
		exactProjectIdentity: true,
		projectSchema: withColumns("Project Key"),
		maxResults: undefined as number | undefined,
	};
	const client = { request } as unknown as Parameters<typeof fetchAllPages>[0];
	const pending = fetchAllPages(client, projectSchema.id, "Name", options);
	options.maxResults = 1;
	expect(await pending).toHaveLength(2);
	const mismatch = {
		exactProjectIdentity: true,
		projectSchema: {
			...projectSchema,
			properties: {
				...projectSchema.properties,
				"Project Key": { type: "select" },
			},
		},
	};
	await expect(
		fetchAllPages(client, projectSchema.id, "Name", mismatch),
	).rejects.toThrow(/schema/);
	expect(
		(
			await fetchAllPages(client, projectSchema.id, "Name", {
				...mismatch,
				retainPartialSelectors: true,
			})
		)[0]?.properties["Project Key"]?.type,
	).toBe("missing");
	request.mockResolvedValueOnce({
		results: [
			{
				...page,
				parent: { data_source_id: projectSchema.id, page_id: page.id },
			},
		],
		has_more: false,
	});
	await expect(
		fetchAllPages(client, projectSchema.id, "Name", mismatch),
	).rejects.toThrow(/parent/);
});

test("a replacement property cannot inherit authority by reusing a name", async () => {
	const schema = {
		...projectSchema,
		properties: {
			...projectSchema.properties,
			"Project Key": { type: "rich_text", id: "A" },
		},
	};
	for (const id of ["B", undefined, "A"]) {
		const page = {
			id: "1".repeat(32),
			parent: { data_source_id: projectSchema.id },
			in_trash: false,
			properties: {
				Name: { id: "title", type: "title", title: [{ plain_text: "Demo" }] },
				"Project Key": {
					id,
					type: "rich_text",
					rich_text: [{ plain_text: "other" }],
				},
			},
		};
		const request = vi.fn(async ({ body }) =>
			body.start_cursor
				? { results: [], has_more: false }
				: { results: [page], has_more: true, next_cursor: "two" },
		);
		const read = (retainPartialSelectors: boolean) =>
			fetchAllPages(
				{ request } as unknown as Parameters<typeof fetchAllPages>[0],
				schema.id,
				"Name",
				{
					exactProjectIdentity: true,
					projectSchema: schema,
					retainPartialSelectors,
				},
			);
		if (id !== "A") await expect(read(false)).rejects.toThrow(/schema/);
		request.mockClear();
		expect((await read(true))[0]?.properties["Project Key"]?.type).toBe(
			id === "A" ? "rich_text" : "missing",
		);
		expect(request).toHaveBeenCalledTimes(4);
		if (id === "B") {
			request.mockImplementationOnce(async () => ({
				results: [
					{
						...page,
						properties: {
							...page.properties,
							"Project Key": { ...page.properties["Project Key"], id: "C" },
						},
					},
				],
				has_more: true,
				next_cursor: "two",
			}));
			await expect(read(true)).rejects.toThrow(/inventory changed/);
		}
	}
});

test("undeclared and unidentified properties never certify identity", async () => {
	const page = {
		id: "1".repeat(32),
		parent: { data_source_id: projectSchema.id },
		archived: false,
		properties: {
			Name: { id: "title", type: "title", title: [] },
			"Project Key": { id: "B", type: "rich_text", rich_text: [] },
		},
	};
	const request = vi.fn(async ({ body }) =>
		body.start_cursor
			? { results: [], has_more: false }
			: { results: [page], has_more: true, next_cursor: "two" },
	);
	const read = (
		schema: Parameters<typeof fetchAllPages>[3],
		retainPartialSelectors: boolean,
	) =>
		fetchAllPages(
			{ request } as unknown as Parameters<typeof fetchAllPages>[0],
			projectSchema.id,
			"Name",
			{ ...schema, exactProjectIdentity: true, retainPartialSelectors },
		);
	for (const properties of [
		projectSchema.properties,
		{ ...projectSchema.properties, "Project Key": { type: "rich_text" } },
	]) {
		const options = { projectSchema: { ...projectSchema, properties } };
		await expect(read(options, false)).rejects.toThrow(/schema/);
		request.mockClear();
		expect(
			(await read(options, true))[0]?.properties["Project Key"]?.type,
		).toBe("missing");
		expect(request).toHaveBeenCalledTimes(4);
	}
	await expect(
		read(
			{
				projectSchema: {
					...projectSchema,
					properties: { Name: { type: "title" } },
				},
			},
			true,
		),
	).rejects.toThrow(/schema/);
});

test("a short title cannot excuse missing query membership", async () => {
	const client = Object.assign(Object.create(DirectNotionClient.prototype), {
		queryDataSourcePages: vi.fn().mockResolvedValue({
			has_more: false,
			results: [
				{
					id: "1".repeat(32),
					archived: false,
					properties: {
						Name: {
							type: "title",
							id: "title",
							title: [{ plain_text: "Demo" }],
						},
					},
				},
			],
		}),
		retrievePageState: vi
			.fn()
			.mockResolvedValue({ parentDataSourceId: "7".repeat(32) }),
	});
	await expect(
		fetchAllPages(client, projectSchema.id, "Name", {
			exactProjectIdentity: true,
			projectSchema,
		}),
	).rejects.toThrow(/parent/);
	expect(client.retrievePageState).not.toHaveBeenCalled();
});

test("emoji asset rotation preserves identity but changing the emoji does not", async () => {
	for (const next of ["1", "2"]) {
		let count = 0;
		const request = vi.fn(async ({ body }) => {
			if (body.start_cursor) return { results: [], has_more: false };
			const id = (count++ === 0 ? "1" : next).repeat(32);
			const fragment = {
				plain_text: "Icon",
				type: "mention",
				mention: {
					type: "custom_emoji",
					custom_emoji: { id, url: "https://example.invalid/" + count },
				},
			};
			return {
				results: [
					{
						id: "1".repeat(32),
						parent: { data_source_id: projectSchema.id },
						archived: false,
						properties: {
							Name: { id: "title", type: "title", title: [] },
							"Project Key": {
								id: "Project Key",
								type: "rich_text",
								rich_text: [fragment],
							},
						},
					},
				],
				has_more: true,
				next_cursor: "two",
			};
		});
		const result = fetchAllPages(
			{ request } as unknown as Parameters<typeof fetchAllPages>[0],
			projectSchema.id,
			"Name",
			{ exactProjectIdentity: true, projectSchema: withColumns("Project Key") },
		);
		if (next === "1") expect(await result).toHaveLength(1);
		else await expect(result).rejects.toThrow(/inventory changed/);
	}
});

test("schema cannot assign a single property to two selectors", async () => {
	const rich = (plain_text: string) => ({
		id: "same",
		type: "rich_text",
		rich_text: [{ plain_text }],
	});
	const page = {
		id: "1".repeat(32),
		archived: false,
		parent: { data_source_id: projectSchema.id },
		properties: {
			Name: { id: "title", type: "title", title: [] },
			"Project Key": rich("key"),
			"Local Path": rich("path"),
		},
	};
	const request = vi
		.fn()
		.mockResolvedValue({ results: [page], has_more: false });
	const column = { id: "same", type: "rich_text" };
	const schema = {
		...projectSchema,
		properties: {
			...projectSchema.properties,
			"Project Key": column,
			"Local Path": column,
		},
	};
	for (const retainPartialSelectors of [true, false])
		await expect(
			fetchAllPages(
				{ request } as unknown as Parameters<typeof fetchAllPages>[0],
				schema.id,
				"Name",
				{
					exactProjectIdentity: true,
					projectSchema: schema,
					retainPartialSelectors,
				},
			),
		).rejects.toThrow(/duplicate/);
	expect(request).not.toHaveBeenCalled();
});

test("property IDs must be unique in each response as well as in the schema", async () => {
	const key = {
		type: "rich_text",
		id: "Project Key",
		rich_text: [{ plain_text: "alpha" }],
	};
	const page = {
		parent: { data_source_id: projectSchema.id },
		id: "1".repeat(32),
		archived: false,
		properties: {
			Name: { type: "title", id: "title", title: [] },
			"Project Key": key,
			Other: { ...key, rich_text: [{ plain_text: "beta" }] },
		},
	};
	const request = vi
		.fn()
		.mockResolvedValue({ results: [page], has_more: false });
	const read = (retainPartialSelectors: boolean) =>
		fetchAllPages(
			{ request } as unknown as Parameters<typeof fetchAllPages>[0],
			projectSchema.id,
			"Name",
			{
				projectSchema: withColumns("Project Key"),
				exactProjectIdentity: true,
				retainPartialSelectors,
			},
		);
	await expect(read(false)).rejects.toThrow(/Unreadable project identity/);
	expect((await read(true))[0]?.properties["Project Key"]?.type).toBe(
		"missing",
	);
	request.mockResolvedValueOnce({
		results: [
			{
				...page,
				properties: {
					Name: page.properties.Name,
					"Local Path": page.properties.Other,
					"Project Key": key,
				},
			},
		],
		has_more: false,
	});
	expect((await read(true))[0]?.properties["Project Key"]?.type).toBe(
		"missing",
	);
	page.properties.Other.id = "title";
	await expect(read(true)).rejects.toThrow(/schema/);
});
test("conflicting title declarations stop enumeration before a query", async () => {
	const request = vi.fn();
	await expect(
		fetchAllPages(
			{ request } as unknown as Parameters<typeof fetchAllPages>[0],
			projectSchema.id,
			"Name",
			{
				exactProjectIdentity: true,
				projectSchema: {
					...projectSchema,
					properties: {
						...projectSchema.properties,
						Alias: { id: "other", type: "title" },
					},
				},
			},
		),
	).rejects.toThrow(/project schema/);
	expect(request).not.toHaveBeenCalled();
});

test("only snapshot inventories preserve anonymous rows and compare all properties across reads", async () => {
	const { fetchProjectInventory, snapshotPages } =
		await import("../src/notion/local-portfolio-control-tower-live.js");
	const request = vi.fn();
	const read = (mode?: "snapshot") =>
		fetchProjectInventory(
			{ request } as unknown as Parameters<typeof fetchProjectInventory>[0],
			projectSchema.id,
			"Name",
			projectSchema,
			true,
			mode,
		);
	const make = (name: string) => ({
		parent: { data_source_id: projectSchema.id },
		in_trash: false,
		url: "",
		properties: {
			Name: { type: "title", id: "title", title: [{ plain_text: "Same" }] },
			"Current State": { type: "select", select: { name } },
		},
	});
	const a = make("Paused"),
		b = make("Active");
	request.mockResolvedValueOnce({ results: [a], has_more: false });
	await expect(read()).rejects.toThrow(/Missing project page id/);
	request.mockResolvedValueOnce({ results: [], has_more: false });
	const empty = await read("snapshot");
	expect(snapshotPages(empty, projectSchema.id)).toEqual([]);
	expect(() => snapshotPages(empty, "1".repeat(32))).toThrow(
		/requested source/,
	);
	expect(() => snapshotPages([], projectSchema.id)).toThrow(/requested source/);
	for (const id of [123, false]) {
		request.mockResolvedValueOnce({ results: [{ ...a, id }], has_more: false });
		await expect(read("snapshot")).rejects.toThrow(/Invalid project page id/);
	}
	for (const end of [a, b]) {
		request
			.mockResolvedValueOnce({
				results: [a],
				has_more: true,
				next_cursor: "second",
			})
			.mockResolvedValueOnce({ results: [b], has_more: false })
			.mockResolvedValueOnce({ results: [b, end], has_more: false });
		if (end === b) {
			await expect(read("snapshot")).rejects.toThrow(
				/changed during pagination/,
			);
			continue;
		}
		const issued = await read("snapshot");
		expect(snapshotPages(issued, projectSchema.id)).toHaveLength(2);
		expect(() => snapshotPages(issued, "1".repeat(32))).toThrow(
			/requested source/,
		);
		const original = issued[0]!;
		issued[0] = structuredClone(original);
		expect(() => snapshotPages(issued, projectSchema.id)).toThrow(/unchanged/);
		issued[0] = original;
		issued.pop();
		expect(() => snapshotPages(issued, projectSchema.id)).toThrow(/unchanged/);
	}
});

test("snapshot pagination compares original selector cells even when both cells become missing", async () => {
	const { fetchProjectInventory } =
		await import("../src/notion/local-portfolio-control-tower-live.js");
	const anonymous = (id: string) => ({
		parent: { data_source_id: projectSchema.id },
		in_trash: false,
		properties: {
			Name: { id: "title", type: "title", title: [] },
			"Project Key": {
				type: "rich_text",
				id,
				rich_text: [{ plain_text: "alpha" }],
			},
		},
	});
	const selected = (name: string) => ({
		...anonymous("B"),
		properties: {
			...anonymous("B").properties,
			"Project Key": { type: "select", id: "Project Key", select: { name } },
		},
	});
	for (const [first, second] of [
		[anonymous("B"), anonymous("C")],
		[selected("alpha"), selected("beta")],
		[
			{ ...selected("alpha"), id: "a".repeat(32) },
			{ ...selected("beta"), id: "a".repeat(32) },
		],
	]) {
		const request = vi
			.fn()
			.mockResolvedValueOnce({
				results: [first],
				has_more: true,
				next_cursor: "next",
			})
			.mockResolvedValueOnce({ results: [], has_more: false })
			.mockResolvedValueOnce({ results: [second], has_more: false });
		await expect(
			fetchProjectInventory(
				{ request } as unknown as Parameters<typeof fetchProjectInventory>[0],
				projectSchema.id,
				"Name",
				withColumns("Project Key"),
				true,
				"snapshot",
			),
		).rejects.toThrow(/changed during pagination/);
	}
});
test("unversioned title previews can reserve but cannot identify a project", async () => {
	const { fetchProjectInventory } =
		await import("../src/notion/local-portfolio-control-tower-live.js");
	const { pageIdentity, joinProjectPages, indexTruthProjects } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	for (const [id, last_edited_time] of [
		[undefined, undefined],
		["a".repeat(32), undefined],
		["a".repeat(32), "   "],
		["a".repeat(32), "invalid"],
		["a".repeat(32), "2026-02-30T01:01:01Z"],
	] as const) {
		const page = {
			id,
			last_edited_time,
			parent: { data_source_id: projectSchema.id },
			in_trash: false,
			properties: {
				Name: {
					id: "title",
					type: "title",
					has_more: !id,
					title: Array.from({ length: id ? 25 : 1 }, (_, i) => ({
						plain_text: i ? "" : "Alpha",
					})),
				},
			},
		};
		const other = (char: string, title: string) => ({
			...page,
			id: char.repeat(32),
			properties: {
				Name: { type: "title", id: "title", title: [{ plain_text: title }] },
			},
		});
		const request = vi.fn().mockResolvedValueOnce({
			results: [page, other("b", "Alpha"), other("c", "Beta")],
			has_more: false,
		});
		const read = (mode?: "snapshot") =>
			fetchProjectInventory(
				{ request } as unknown as Parameters<typeof fetchProjectInventory>[0],
				projectSchema.id,
				"Name",
				projectSchema,
				true,
				mode,
			);
		const pages = await read("snapshot");
		const [preview] = pages;
		expect(request).toHaveBeenCalledTimes(1);
		expect(preview).toMatchObject({ title: "Alpha", titlePartial: true });
		expect(pageIdentity(preview!)).toBeUndefined();
		const index = indexTruthProjects({
			projects: ["Alpha", "Beta"].map((name) => ({
				identity: { path: name, display_name: name, project_key: name },
			})),
		});
		expect(joinProjectPages(pages, index.lookup).map((m) => m.state)).toEqual([
			"unknown",
			"ambiguous",
			"matched",
		]);
		if (!id) {
			const anonymous = { ...other("a", "Alpha"), id: undefined };
			request.mockResolvedValueOnce({
				results: [anonymous, other("c", "Beta")],
				has_more: false,
			});
			const issued = await read("snapshot");
			expect(issued[0]?.titlePartial).toBeUndefined();
			expect(pageIdentity(issued[0]!)).toEqual({ title: "Alpha" });
			expect(
				joinProjectPages(issued, index.lookup).map((m) => m.state),
			).toEqual(["ambiguous", "matched"]);
			request.mockResolvedValueOnce({ results: [page], has_more: false });
			await expect(read()).rejects.toThrow(/Missing project page id/);
		} else {
			const client = Object.create(
				DirectNotionClient.prototype,
			) as DirectNotionClient;
			const revision = vi.fn().mockResolvedValue({
				id,
				parentDataSourceId: projectSchema.id,
				inTrash: false,
				properties: page.properties,
			});
			const hydrate = vi.fn().mockResolvedValue(page.properties.Name.title);
			Object.assign(client, {
				queryDataSourcePages: async () => ({
					results: [page],
					has_more: false,
				}),
				retrieveFullTitle: hydrate,
				retrievePageState: revision,
			});
			await expect(
				fetchProjectInventory(
					client,
					projectSchema.id,
					"Name",
					projectSchema,
					true,
				),
			).rejects.toThrow(/Project changed during title hydration/);
			expect(hydrate).toHaveBeenCalledTimes(1);
			expect(revision).toHaveBeenCalledTimes(1);
		}
	}
});

const mismatchedEmoji = (url: string) => ({
	type: "rich_text",
	id: "wrong",
	rich_text: [
		{
			type: "mention",
			plain_text: "Icon",
			mention: {
				type: "custom_emoji",
				custom_emoji: { id: "1".repeat(32), url },
			},
		},
	],
});
function supportedEmoji(url: string, change = false) {
	const cell = mismatchedEmoji(url);
	cell.id = "Project Key";
	if (change) cell.rich_text[0]!.mention.custom_emoji.id = "2".repeat(32);
	return cell;
}
test("only snapshot reads issue receipts and refresh must agree on raw selectors", async () => {
	const { fetchProjectInventory, snapshotPages } =
		await import("../src/notion/local-portfolio-control-tower-live.js");
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	const id = "a".repeat(32);
	let supported = false,
		change = false;
	let emojiMismatch = false;
	const properties = (name: string) => ({
		Name: {
			type: "title",
			id: "title",
			title: Array.from({ length: 25 }, () => ({ plain_text: "a" })),
		},
		"Project Key": supported
			? supportedEmoji(name, change && name === "beta")
			: emojiMismatch
				? mismatchedEmoji(name)
				: { type: "select", id: "Project Key", select: { name } },
	});
	let revision = "   ",
		value = "alpha";
	const refresh = vi.fn(async () => ({
		id,
		parentDataSourceId: projectSchema.id,
		inTrash: false,
		lastEditedTime: revision,
		properties: properties(value),
	}));
	Object.assign(client, {
		queryDataSourcePages: async () => ({
			results: [
				{
					id,
					in_trash: false,
					parent: { data_source_id: projectSchema.id },
					properties: properties("alpha"),
					last_edited_time: revision,
				},
			],
			has_more: false,
		}),
		retrieveFullTitle: async () => properties("alpha").Name.title,
		retrievePageState: refresh,
	});
	const read = (mode?: "snapshot") =>
		fetchProjectInventory(
			client,
			projectSchema.id,
			"Name",
			withColumns("Project Key"),
			true,
			mode,
		);
	const maintenance = await read();
	expect(() => snapshotPages(maintenance, projectSchema.id)).toThrow(
		/requested source/,
	);
	expect(refresh).toHaveBeenCalledTimes(2);
	revision = "2026-03-01T01:01:01Z";
	expect(snapshotPages(await read("snapshot"), projectSchema.id)).toHaveLength(
		1,
	);
	value = "beta";
	await expect(read("snapshot")).rejects.toThrow(
		/changed during title hydration/,
	);
	emojiMismatch = true;
	await expect(read("snapshot")).rejects.toThrow(
		/changed during title hydration/,
	);
	supported = true;
	await expect(read("snapshot")).resolves.toHaveLength(1);
	change = true;
	await expect(read("snapshot")).rejects.toThrow(
		/changed during title hydration/,
	);
});

test("snapshot ignores artwork but compares even unsupported database cells exactly", async () => {
	const { fetchProjectInventory } =
		await import("../src/notion/local-portfolio-control-tower-live.js");
	const file = (path: string, sig: string) => ({
		type: "files",
		files: [
			{
				type: "file",
				name: "same",
				file: { url: "https://example.invalid/" + path + "?revision=" + sig },
			},
		],
	});
	const link = (target: string) => ({
		type: "rich_text",
		rich_text: [
			{
				type: "text",
				plain_text: "same",
				href: "https://example.invalid/",
				text: {
					content: "same",
					link: { url: "https://example.invalid/" + target },
				},
			},
		],
	});
	for (const id of [undefined, "a".repeat(32)]) {
		const page = (cell: unknown) => ({
			id,
			parent: { data_source_id: projectSchema.id },
			in_trash: false,
			properties: {
				Name: { id: "title", type: "title", title: [] },
				"Project Key": cell,
			},
		});
		const read = (a: unknown, b: unknown, field?: string) => {
			const wrap = (v: unknown) =>
				field ? { ...page(undefined), [field]: v } : page(v);

			const request = vi
				.fn()
				.mockResolvedValueOnce({
					results: [wrap(a)],
					has_more: true,
					next_cursor: "next",
				})
				.mockResolvedValueOnce({ results: [], has_more: false })
				.mockResolvedValueOnce({ results: [wrap(b)], has_more: false });
			return fetchProjectInventory(
				{ request } as unknown as Parameters<typeof fetchProjectInventory>[0],
				projectSchema.id,
				"Name",
				withColumns("Project Key"),
				true,
				"snapshot",
			);
		};
		if (!id)
			for (const field of ["cover", "icon"]) {
				const attachment = (path: string, sig: string) => ({
					...file(path, sig).files[0],
				});
				await expect(
					read(attachment("one", "old"), attachment("one", "new"), field),
				).resolves.toHaveLength(1);
				await expect(
					read(attachment("one", "old"), attachment("two", "new"), field),
				).resolves.toHaveLength(1);
			}
		if (!id) {
			const emoji = (id: string, url: string) => ({
				type: "custom_emoji",
				custom_emoji: { id: id.repeat(32), url },
			});
			await expect(
				read(emoji("1", "old"), emoji("1", "new"), "icon"),
			).resolves.toHaveLength(1);
			await expect(
				read(emoji("1", "old"), emoji("2", "new"), "icon"),
			).resolves.toHaveLength(1);
		}
		await expect(
			read(file("folder/../report.pdf", "old"), file("report.pdf", "new")),
		).rejects.toThrow(/changed during pagination/);
		const rotated = read(supportedEmoji("a"), supportedEmoji("b"));
		if (id) await expect(rotated).resolves.toHaveLength(1);
		else await expect(rotated).rejects.toThrow(/changed during pagination/);
		await expect(
			read(supportedEmoji("a"), supportedEmoji("b", true)),
		).rejects.toThrow(/changed during pagination/);
		const policy = (v: string) => ({
			type: "files",
			files: [
				{ file: { url: "https://example.invalid/download?policy=" + v } },
			],
		});
		await expect(
			read(mismatchedEmoji("a"), mismatchedEmoji("b")),
		).rejects.toThrow(/changed during pagination/);
		await expect(read(policy("alpha"), policy("beta"))).rejects.toThrow(
			/changed during pagination/,
		);
		await expect(read(file("one", "old"), file("one", "new"))).rejects.toThrow(
			/changed during pagination/,
		);
		await expect(read(file("one", "old"), file("two", "new"))).rejects.toThrow(
			/changed during pagination/,
		);
		await expect(read(link("one"), link("two"))).rejects.toThrow(
			/changed during pagination/,
		);
	}
});
