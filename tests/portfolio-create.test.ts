import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { main } from "../src/internal/notion-maintenance/create-local-project-rows-from-truth.js";
import { activityDate } from "../src/portfolio-audit/portfolio-truth.js";
const { request } = vi.hoisted(() => ({
	request: vi.fn(),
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
vi.mock(
	"../src/notion/local-portfolio-control-tower-live.js",
	async (importOriginal) => ({
		...(await importOriginal<
			typeof import("../src/notion/local-portfolio-control-tower-live.js")
		>()),
		fetchAllPages: async () => [],
	}),
);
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
			const project = {
				identity: { project_key: "a", path: "demo", display_name: "Alpha" },
				derived: { last_meaningful_activity_at: value },
			};
			await writeFile(file, JSON.stringify({ projects: [project] }));
			request.mockResolvedValue({ id: "created", url: "" });
			await main([
				"--live",
				"--truth-path",
				file,
				"--project-title",
				"Alpha",
				"--today",
				"2025-03-04",
			]);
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
