import { readFile, readdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, afterEach, expect, test, vi } from "vitest";
import { main } from "../src/internal/notion-maintenance/create-local-project-rows-from-truth.js";
import {
	activityDate,
	indexTruthProjects,
	joinProjectPages,
} from "../src/portfolio-audit/portfolio-truth.js";
function creationSchema(): Record<string, { type: string }> {
	return {
		Name: { type: "title" },
		"Last Active": { type: "date" },
		"Current State": { type: "select" },
		"Portfolio Call": { type: "select" },
		...Object.fromEntries(
			[
				"One-Line Pitch",
				"Value / Outcome",
				"Next Move",
				"Biggest Blocker",
				"Start Here",
				"Local Path",
				"Project Key",
			].map((name) => [name, { type: "rich_text" }]),
		),
	};
}
let home: string;
beforeEach(async () => {
	home = await mkdtemp(join(tmpdir(), "create-home-"));
	vi.stubEnv("HOME", home);
});
afterEach(async () => {
	vi.unstubAllEnvs();
	await rm(home, { recursive: true, force: true });
});
const inventory = vi.hoisted(() => vi.fn().mockResolvedValue([]));
const { request, installed } = vi.hoisted(() => ({
	request: vi.fn(),
	installed: vi.fn(),
}));
vi.mock("../src/cli/context.js", () => ({
	resolveRequiredNotionToken: () => "fixture",
}));
vi.mock("../src/cli/command-summary.js", () => ({
	recordCommandOutputSummary: vi.fn(),
}));
vi.mock("../src/notion/notion-sdk.js", () => ({
	createNotionSdkClient: () => ({ request }),
}));
vi.mock("../src/portfolio-generation-reader.js", async (importOriginal) => ({
	...(await importOriginal<
		typeof import("../src/portfolio-generation-reader.js")
	>()),
	readPortfolioTruth: installed,
}));
vi.mock(
	"../src/notion/local-portfolio-control-tower-live.js",
	async (importOriginal) => ({
		...(await importOriginal<
			typeof import("../src/notion/local-portfolio-control-tower-live.js")
		>()),
		fetchProjectInventory: inventory,
	}),
);
function row(project_key: string, path: string, display_name = "Alpha") {
	return { identity: { project_key, path, display_name } };
}
test("creates from the explicit file and preserves the key if another project reuses the path", async () => {
	const root = await mkdtemp(join(tmpdir(), "create-rows-"));
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	try {
		const file = join(root, "explicit.json");
		await writeFile(
			file,
			JSON.stringify({
				projects: [row("a", "demo "), row("other", "demo", "Other")],
			}),
		);
		installed.mockResolvedValue({
			authoritative: true,
			payload: { projects: [row("b", "elsewhere")] },
		});
		request.mockClear();
		const args = ["--live", "--truth-path", file, "--project-path", "demo "];
		request.mockResolvedValueOnce({ properties: {} });
		await expect(main(args)).rejects.toThrow(/Project Key/);
		expect(request).toHaveBeenCalledTimes(1);
		request
			.mockResolvedValueOnce({
				properties: creationSchema(),
			})
			.mockResolvedValueOnce({ id: "a".repeat(32), url: "" });
		await main(args);
		expect(installed).not.toHaveBeenCalled();
		expect(request).toHaveBeenCalledTimes(3);
		const post = request.mock.calls[2]![0] as {
			method: string;
			body: {
				properties: Record<
					string,
					{ rich_text: { text: { content: string } }[] }
				>;
			};
		};
		expect(post.method).toBe("post");
		const read = (name: string) => ({
			type: "rich_text",
			rich_text: post.body.properties[name]!.rich_text.map((v) => ({
				plain_text: v.text.content,
			})),
		});
		const properties = {
			Name: { type: "title", title: [{ plain_text: "Alpha" }] },
			"Project Key": read("Project Key"),
			"Local Path": read("Local Path"),
		};
		expect(properties["Project Key"].rich_text[0]?.plain_text).toBe("a");
		expect(properties["Local Path"].rich_text[0]?.plain_text).toMatch(
			/\/demo $/,
		);
		const next = indexTruthProjects({
			projects: [row("a", "moved"), row("b", "demo ", "Beta")],
		});
		const page = { title: "Alpha", id: "one", url: "", properties };
		const initial = indexTruthProjects({
			projects: [row("a", "demo "), row("other", "demo", "Other")],
		});
		expect(
			joinProjectPages([page], initial.lookup)[0]?.row?.identity.project_key,
		).toBe("a");
		expect(joinProjectPages([page], next.lookup)[0]).toEqual({
			state: "unknown",
		});
		expect(
			joinProjectPages(
				[
					{
						...page,
						properties: {
							Name: properties.Name,
							"Local Path": read("Local Path"),
						},
					},
				],
				next.lookup,
			)[0]?.row?.identity.project_key,
		).toBeUndefined();
		const count = request.mock.calls.length;
		await writeFile(
			file,
			JSON.stringify({
				projects: [
					{
						identity: { project_key: 42, path: "demo ", display_name: "Alpha" },
					},
				],
			}),
		);
		await expect(main(args)).rejects.toThrow(/unknown/);
		expect(request).toHaveBeenCalledTimes(count);
	} finally {
		log.mockRestore();
		await rm(root, { recursive: true, force: true });
	}
});

test("uses Pacific dates across UTC midnight and respects date-only fields", () => {
	for (const input of [
		"2026-12-25T23:59:59Z",
		"2026-12-26T02:00:00Z",
		"2026-12-26T07:59:59+00:00",
		"2026-12-25",
	])
		expect(activityDate(input, "2026-12-25")).toBe("2026-12-25");
	expect(activityDate("2026-12-26T08:00:00Z", "2026-12-25")).toBeNull();
});

test("omits unknown activity at creation even when the command has a run date", async () => {
	const root = await mkdtemp(join(tmpdir(), "activity-"));
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	try {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2025-03-10T12:00:00Z"));
		const file = join(root, "explicit.json");
		for (const value of [
			undefined,
			null,
			"",
			"invalid",
			"2023-02-29",
			"2024-02-29",
			"2025-03-04",
			"2025-03-05",
		]) {
			vi.stubEnv("HOME", await mkdtemp(join(root, "case-")));
			const project = {
				identity: { project_key: "a", path: "demo", display_name: "Alpha" },
				derived: { last_meaningful_activity_at: value },
			};
			await writeFile(file, JSON.stringify({ projects: [project] }));
			request.mockClear();
			request
				.mockResolvedValueOnce({
					properties: creationSchema(),
				})
				.mockResolvedValueOnce({ id: "a".repeat(32), url: "" });
			await main([
				"--live",
				"--truth-path",
				file,
				"--project-title",
				"Alpha",
				"--today",
				"2025-03-04",
			]);
			expect(request).toHaveBeenCalledTimes(2);
			expect(request.mock.calls[0]![0].method).toBe("get");
			const post = request.mock.calls.at(-1)![0];
			expect(post.method).toBe("post");
			if (value === "2024-02-29" || value === "2025-03-04")
				expect(post.body.properties["Last Active"].date.start).toBe(value);
			else expect(post.body.properties).not.toHaveProperty("Last Active");
		}
	} finally {
		vi.useRealTimers();
		log.mockRestore();
		await rm(root, { recursive: true, force: true });
	}
});

test("preserves the exact requested title through selection and creation", async () => {
	const root = await mkdtemp(join(tmpdir(), "exact-name-"));
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	try {
		const file = join(root, "truth.json");
		await writeFile(
			file,
			JSON.stringify({
				projects: [row("a", "one", "Alpha"), row("b", "two", "Alpha ")],
			}),
		);
		request.mockClear();
		request
			.mockResolvedValueOnce({
				properties: creationSchema(),
			})
			.mockResolvedValueOnce({ id: "a".repeat(32), url: "" });
		await main(["--live", "--truth-path", file, "--project-title", "Alpha "]);
		expect(request).toHaveBeenCalledTimes(2);
		const post = request.mock.calls[1]![0];
		expect(post.method).toBe("post");
		expect(post.body.properties.Name.title[0].text.content).toBe("Alpha ");
		expect(post.body.properties["Project Key"].rich_text[0].text.content).toBe(
			"b",
		);
	} finally {
		log.mockRestore();
		await rm(root, { recursive: true, force: true });
	}
});

test("serializes overlapping creation by key and path", async () => {
	const file = join(home, "truth.json");
	await writeFile(file, JSON.stringify({ projects: [row("a", "demo")] }));
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	let exists = false;
	inventory.mockImplementation(async () =>
		exists
			? [
					{
						id: "a".repeat(32),
						title: "Alpha",
						properties: {
							Name: { type: "title", title: [{ plain_text: "Alpha" }] },
							"Local Path": {
								type: "rich_text",
								rich_text: [{ plain_text: "demo" }],
							},
							"Project Key": {
								type: "rich_text",
								rich_text: [{ plain_text: "a" }],
							},
						},
					},
				]
			: [],
	);
	request
		.mockReset()
		.mockResolvedValueOnce({
			properties: creationSchema(),
		})
		.mockImplementationOnce(async () => {
			await new Promise((resolve) => setTimeout(resolve, 50));
			exists = true;
			return { id: "a".repeat(32), url: "" };
		})
		.mockResolvedValueOnce({
			properties: creationSchema(),
		});
	try {
		const args = ["--live", "--truth-path", file];
		await Promise.all([
			main([...args, "--project-key", "a"]),
			main([...args, "--project-path", "demo"]),
		]);
		expect(request.mock.calls.map(([op]) => op.method)).toEqual([
			"get",
			"post",
			"get",
		]);
		expect(
			log.mock.calls.filter(([output]) => output.includes("skip-existing")),
		).toHaveLength(1);
		exists = false;
		request.mockResolvedValueOnce({
			properties: creationSchema(),
		});
		await expect(main([...args, "--project-key", "a"])).rejects.toThrow(
			/acknowledged/,
		);
		expect(
			request.mock.calls.filter(([op]) => op.method === "post"),
		).toHaveLength(1);
	} finally {
		log.mockRestore();
		inventory.mockResolvedValue([]);
	}
});

test("holds the destination after an uncertain POST even if the inventory still looks empty", async () => {
	const file = join(home, "truth.json");
	await writeFile(file, JSON.stringify({ projects: [row("a", "demo")] }));
	request
		.mockReset()
		.mockResolvedValueOnce({
			properties: creationSchema(),
		})
		.mockRejectedValueOnce(new Error("timeout"));
	inventory.mockReset().mockResolvedValue([]);
	const args = ["--live", "--truth-path", file];
	await expect(main([...args, "--project-key", "a"])).rejects.toThrow(
		/Reconcile.*demo/,
	);
	await expect(main([...args, "--project-path", "demo"])).rejects.toThrow(
		/Reconcile.*demo/,
	);
	await expect(
		main(["--truth-path", file, "--project-key", "a"]),
	).rejects.toThrow(/uncertain/);
	expect(inventory).toHaveBeenCalledTimes(1);
	expect(request.mock.calls.map(([op]) => op.method)).toEqual(["get", "post"]);
});

// These fixtures inject pages downstream of fetchProjectInventory. Issuance and
// rejection of unverified copies are covered at the reader boundary.
vi.mock("../src/portfolio-audit/project-page-proof.js", () => ({
	pageProof: () => "inline",
	completeInventory: () => true,
}));

test("dry and live both block missing keys, allow corrected validation retries, and refuse stale reads after success", async () => {
	const { APIResponseError, APIErrorCode } = await import("@notionhq/client");
	const rejected = new APIResponseError({
		code: APIErrorCode.ValidationError,
		status: 400,
		message: "private",
		headers: new Headers(),
		rawBodyText: "",
		additional_data: undefined,
		request_id: undefined,
	});
	const file = join(home, "truth.json");
	await writeFile(file, JSON.stringify({ projects: [row("a", "demo")] }));
	const args = ["--truth-path", file, "--project-key", "a"];
	const live = ["--live", ...args];
	const schema = { properties: creationSchema() };
	inventory.mockReset().mockResolvedValue([]);
	request
		.mockReset()
		.mockResolvedValueOnce({ properties: {} })
		.mockResolvedValueOnce({ properties: {} })
		.mockResolvedValueOnce(schema)
		.mockRejectedValueOnce(rejected)
		.mockResolvedValueOnce(schema)
		.mockResolvedValueOnce({ id: "a".repeat(32), url: "" })
		.mockResolvedValue(schema);
	await expect(main(args)).rejects.toThrow(/Project Key/);
	await expect(main(live)).rejects.toThrow(/Project Key/);
	await expect(main(live)).rejects.toThrow(/validation_error/);
	await main(live);
	await expect(main(live)).rejects.toThrow(/acknowledged/);
	await expect(main(args)).rejects.toThrow(/acknowledged/);
	expect(
		request.mock.calls.filter(([op]) => op.method === "post"),
	).toHaveLength(2);
});

test("environment override wins over a generation with a different key for the same title", async () => {
	const file = join(home, "override.json");
	await writeFile(
		file,
		JSON.stringify({ projects: [row("explicit", "demo")] }),
	);
	vi.stubEnv("PORTFOLIO_TRUTH_PATH", file);
	installed.mockReset().mockResolvedValue({
		authoritative: true,
		payload: { projects: [row("installed", "other")] },
	});
	inventory.mockReset().mockResolvedValue([]);
	request
		.mockReset()
		.mockResolvedValueOnce({
			properties: creationSchema(),
		})
		.mockResolvedValueOnce({ id: "1".repeat(32), url: "" });
	await main(["--live", "--project-title", "Alpha"]);
	expect(installed).not.toHaveBeenCalled();
	expect(
		request.mock.calls[1]![0].body.properties["Project Key"].rich_text[0].text
			.content,
	).toBe("explicit");
});

test("remember a selected pre-existing page across a later omission without growing the journal", async () => {
	const file = join(home, "truth.json");
	await writeFile(file, JSON.stringify({ projects: [row("a", "demo")] }));
	const args = ["--live", "--truth-path", file, "--project-key", "a"];
	const existing = {
		id: "1".repeat(32),
		title: "Alpha",
		properties: {
			Name: { type: "title", title: [{ plain_text: "Alpha" }] },
			"Project Key": { type: "rich_text", rich_text: [{ plain_text: "a" }] },
		},
	};
	inventory
		.mockReset()
		.mockResolvedValueOnce([existing])
		.mockResolvedValueOnce([existing])
		.mockResolvedValue([]);
	request.mockReset().mockResolvedValue({
		properties: creationSchema(),
	});
	await main(args);
	await main(args);
	await expect(main(args)).rejects.toThrow(/acknowledged/);
	expect(request.mock.calls.map(([op]) => op.method)).toEqual([
		"get",
		"get",
		"get",
	]);
	const root = join(home, ".local/state/notion-os/creation-locks");
	const journal = (await readdir(root)).find((name) =>
		name.endsWith(".jsonl"),
	)!;
	expect(
		(await readFile(join(root, journal), "utf8")).trim().split("\n"),
	).toHaveLength(1);
});
test("persist the selected identity before the request and hold on lost acknowledgement", async () => {
	const file = join(home, "truth.json");
	await writeFile(file, JSON.stringify({ projects: [row("a", "demo")] }));
	const args = ["--live", "--truth-path", file, "--project-key", "a"];
	inventory.mockReset().mockResolvedValue([]);
	let observed;
	request
		.mockReset()
		.mockResolvedValueOnce({
			properties: creationSchema(),
		})
		.mockImplementationOnce(async () => {
			const root = join(home, ".local/state/notion-os/creation-locks");
			observed = JSON.parse(
				await readFile(
					join(root, (await readdir(root))[0]!, "pending.json"),
					"utf8",
				),
			);
			return { url: "accepted without ID" };
		});
	await expect(main(args)).rejects.toThrow(/Reconcile.*demo/);
	expect(observed).toEqual({ key: "a", path: "demo" });
	await expect(main(args)).rejects.toThrow(/Reconcile.*demo/);
	expect(request.mock.calls.map(([op]) => op.method)).toEqual(["get", "post"]);
});

test("reject competing legacy paths and reassignment of an acknowledged page", async () => {
	const file = join(home, "truth.json");
	const args = ["--live", "--truth-path", file, "--project-path", "demo"];
	await writeFile(file, JSON.stringify({ projects: [row("a", "demo")] }));
	const rich = (plain_text: string) => ({
		type: "rich_text",
		rich_text: [{ plain_text }],
	});
	const page = (id: string, title: string, path: string, key?: string) => ({
		id: id.repeat(32),
		title,
		properties: {
			Name: { type: "title", title: [{ plain_text: title }] },
			"Local Path": rich(path),
			...(key ? { "Project Key": rich(key) } : {}),
		},
	});
	inventory
		.mockReset()
		.mockResolvedValueOnce([
			page("1", "Alpha", "demo.", "a"),
			page("2", "Old", "demo."),
		])
		.mockResolvedValue([page("1", "Alpha", "demo")]);
	request.mockReset().mockResolvedValue({ properties: creationSchema() });
	const root = join(home, ".local/state/notion-os/creation-locks");
	await expect(main(args)).rejects.toThrow(/ambiguous/);
	expect(await readdir(root)).toEqual([]);
	await main(args);
	const journal = join(root, (await readdir(root))[0]!);
	const before = await readFile(journal);
	await writeFile(file, JSON.stringify({ projects: [row("b", "demo")] }));
	await expect(main(args)).rejects.toThrow(/conflicting acknowledged/);
	expect(await readFile(journal)).toEqual(before);
	expect(request.mock.calls.every(([op]) => op.method === "get")).toBe(true);
	inventory.mockResolvedValue([]);
});
test("preflight the active second row before writing the parked first row", async () => {
	const file = join(home, "truth.json");
	const args = [
		"--truth-path",
		file,
		"--project-key",
		"a",
		"--project-key",
		"b",
	];
	await writeFile(
		file,
		JSON.stringify({
			projects: [
				row("a", "demo"),
				{
					...row("b", "two", "Second"),
					derived: { attention_state: "active-product" },
				},
			],
		}),
	);
	inventory.mockReset().mockResolvedValue([]);
	request.mockReset().mockResolvedValue({
		properties: {
			...creationSchema(),
			"Current State": { type: "rich_text" },
		},
	});
	for (const flags of [args, ["--live", ...args]])
		await expect(main(flags)).rejects.toThrow(/Current State/);
	expect(request.mock.calls.map(([op]) => op.method)).toEqual(["get", "get"]);
});
