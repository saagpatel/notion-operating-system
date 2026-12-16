import { afterEach, expect, test, vi } from "vitest";
import { runActionDryRunCommand } from "../src/notion/action-dry-run.js";
import {
	runActionRunnerCommand,
	deriveActionRunnerFailureCategories,
} from "../src/notion/action-runner.js";

const mocks = vi.hoisted(() => ({
	summary: vi.fn(),
	resolve: vi.fn(() => {
		throw new Error("Reached target selection");
	}),
	write: vi.fn(),
}));
vi.mock("../src/cli/context.js", () => ({
	resolveRequiredNotionToken: () => "fixture",
}));
vi.mock("../src/cli/command-summary.js", () => ({
	recordCommandOutputSummary: mocks.summary,
}));
vi.mock("../src/notion/notion-sdk.js", () => ({
	createNotionSdkClient: () => ({}),
}));
vi.mock("../src/notion/direct-notion-client.js", () => ({
	DirectNotionClient: class {
		async retrieveDataSource() {
			return { titlePropertyName: "Name" };
		}
		createPageWithMarkdown = mocks.write;
	},
}));
vi.mock("../src/notion/local-portfolio-control-tower.js", () => ({
	DEFAULT_LOCAL_PORTFOLIO_CONTROL_TOWER_PATH: "fixture",
	loadLocalPortfolioControlTowerConfig: async () => ({
		phase6Governance: {
			actionRequests: { dataSourceId: "requests" },
			policies: { dataSourceId: "policies" },
		},
		phase5ExternalSignals: { sources: { dataSourceId: "sources" } },
		phase7Actuation: {
			liveGating: {},
			executions: { dataSourceId: "executions" },
			runnerLimits: { maxDryRunsPerRun: 2 },
		},
	}),
}));
vi.mock("../src/notion/local-portfolio-actuation.js", async (original) => ({
	...(await original<
		typeof import("../src/notion/local-portfolio-actuation.js")
	>()),
	loadLocalPortfolioActuationTargetConfig: async () => ({}),
	resolveActuationTarget: mocks.resolve,
}));
const policy = "11111111-1111-4111-8111-111111111111";
const source = "22222222-2222-4222-8222-222222222222";
function page(id: string, link: string) {
	return {
		id,
		title: "preview",
		properties: {
			Status: { select: { name: "Approved" } },
			Policy: { type: "relation", relation: [{ id: link }] },
			"Target Source": { type: "relation", relation: [{ id: source }] },
		},
	};
}
vi.mock(
	"../src/notion/local-portfolio-control-tower-live.js",
	async (original) => ({
		...(await original<
			typeof import("../src/notion/local-portfolio-control-tower-live.js")
		>()),
		fetchAllPages: async (_client: unknown, id: string) => {
			if (id === "requests")
				return [page("bad", "missing"), page("valid", policy)];
			if (id === "policies")
				return [{ id: policy, title: "github.create_issue", properties: {} }];
			if (id === "sources")
				return [{ id: source, title: "fixture", properties: {} }];
			return [];
		},
	}),
);
afterEach(() => {
	vi.clearAllMocks();
	vi.restoreAllMocks();
});
test("a malformed preview fails in isolation and a valid sibling reaches target resolution", async () => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	await runActionRunnerCommand({ mode: "dry-run" });
	expect(mocks.resolve).toHaveBeenCalledTimes(1);
	expect(mocks.summary.mock.calls[0]?.[0].results).toMatchObject([
		{ requestId: "bad", status: "Failed", failureCategory: "validation_error" },
		{
			requestId: "valid",
			status: "Skipped",
			notes: "Reached target selection",
		},
	]);
	expect(mocks.write).not.toHaveBeenCalled();
});
test("a blocked item uses its selection slot and reports validation failure only", async () => {
	vi.spyOn(console, "log").mockImplementation(() => {});
	await runActionRunnerCommand({ limit: 1 });
	expect(mocks.summary.mock.calls[0]?.[1]).toMatchObject({
		status: "failed",
		failureCategories: ["validation_error"],
	});
	expect(mocks.resolve).not.toHaveBeenCalled();
	expect(mocks.write).not.toHaveBeenCalled();
});
test("standalone preview isolates selection before conversion", async () => {
	await expect(runActionDryRunCommand({ request: "bad" })).rejects.toThrow(
		"Policy relation",
	);
	expect(mocks.write).not.toHaveBeenCalled();
	mocks.write.mockRejectedValueOnce(
		new Error("fixture stops at audit creation"),
	);
	await expect(runActionDryRunCommand({ request: "valid" })).rejects.toThrow(
		"fixture stops at audit creation",
	);
	expect(mocks.resolve).toHaveBeenCalledTimes(1);
});
test("mixed causes retain both failure categories", () => {
	expect(
		deriveActionRunnerFailureCategories([
			{
				requestId: "bad",
				status: "Failed",
				failureCategory: "validation_error",
			},
			{ requestId: "other", status: "Failed" },
		]),
	).toEqual(["validation_error", "provider_error"]);
});
