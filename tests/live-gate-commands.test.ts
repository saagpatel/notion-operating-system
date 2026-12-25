import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	spoolDirectory: "",
	sdkCreated: vi.fn(),
	apiCreated: vi.fn(),
}));

// Reaching a Notion client at all fails the test, before any request.
vi.mock("../src/notion/notion-sdk.js", () => ({
	createNotionSdkClient: () => {
		mocks.sdkCreated();
		throw new Error("reached the Notion SDK client");
	},
}));
vi.mock("../src/notion/direct-notion-client.js", () => ({
	DirectNotionClient: class {
		constructor() {
			mocks.apiCreated();
			throw new Error("reached the Notion client");
		}
	},
}));
vi.mock(
	"../src/notion/local-portfolio-governance.js",
	async (importOriginal) => ({
		...(await importOriginal<
			typeof import("../src/notion/local-portfolio-governance.js")
		>()),
		loadLocalPortfolioWebhookProviderConfig: async () => ({
			spoolDirectory: mocks.spoolDirectory,
		}),
	}),
);

import { runCli } from "../src/cli/runner.js";
import { buildOperationalRolloutPilotStepGroups } from "../src/notion/operational-rollout.js";

let directory: string;
const fetchSpy = vi.fn(async () => {
	throw new Error("a test tried to use the network");
});

beforeEach(async () => {
	directory = await mkdtemp(path.join(tmpdir(), "live-gate-"));
	mocks.spoolDirectory = path.join(directory, "spool");
	vi.stubGlobal("fetch", fetchSpy);
	vi.stubEnv("NOTION_TOKEN", "test-token");
	vi.stubEnv("NOTION_LOG_DIR", path.join(directory, "logs"));
});

afterEach(async () => {
	expect(fetchSpy).not.toHaveBeenCalled();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	vi.clearAllMocks();
	await rm(directory, { recursive: true, force: true });
});

async function run(...argv: string[]) {
	const printed = vi.spyOn(console, "log").mockImplementation(() => {});
	const errors: string[] = [];
	let exitCode = 0;
	await runCli(argv, {
		stdout: () => {},
		stderr: (value) => errors.push(value),
		setExitCode: (code) => {
			exitCode = code;
		},
	});
	const stdout = printed.mock.calls.map(([line]) => String(line)).join("\n");
	return { exitCode, stdout, stderr: errors.join("\n") };
}

function expectNoNotionClient() {
	expect(mocks.sdkCreated).not.toHaveBeenCalled();
	expect(mocks.apiCreated).not.toHaveBeenCalled();
}

describe("governance webhook-shadow-drain", () => {
	async function captureReceipt() {
		const pending = path.join(mocks.spoolDirectory, "pending");
		await mkdir(pending, { recursive: true });
		await writeFile(
			path.join(pending, "one.json"),
			JSON.stringify({
				provider: "github",
				deliveryId: "delivery-1",
				eventType: "issues",
				verificationResult: "Valid",
				body: "not shown",
			}),
		);
	}

	test("lists the waiting receipts without --live and leaves them there", async () => {
		await captureReceipt();
		const result = await run("governance", "webhook-shadow-drain");

		expect(result.exitCode).toBe(0);
		expect(JSON.parse(result.stdout)).toEqual({
			ok: true,
			live: false,
			pendingReceiptCount: 1,
			receipts: [
				{
					file: "one.json",
					provider: "github",
					deliveryId: "delivery-1",
					eventType: "issues",
					verificationResult: "Valid",
				},
			],
			nextStep: "Add --live to write these receipts to Notion.",
		});
		expect(await readdir(mocks.spoolDirectory)).toEqual(["pending"]);
		expectNoNotionClient();
	});

	test("previews an empty list when nothing was ever captured", async () => {
		const result = await run("governance", "webhook-shadow-drain");

		expect(result.exitCode).toBe(0);
		expect(JSON.parse(result.stdout)).toMatchObject({ pendingReceiptCount: 0 });
		expectNoNotionClient();
	});

	test("goes on to Notion with --live", async () => {
		await captureReceipt();
		const result = await run("governance", "webhook-shadow-drain", "--live");

		expect(result.exitCode).toBe(1);
		expect(result.stderr).toContain("reached the Notion SDK client");
		expect(mocks.sdkCreated).toHaveBeenCalledOnce();
	});

	test("the live rollout passes --live on to the drain", () => {
		const { live } = buildOperationalRolloutPilotStepGroups({
			pilotCandidate: { projectTitle: "Pilot Project" },
			pilotRequestId: "request-1",
			runPilotDryRun: false,
			runPilotLive: true,
		});
		expect(live.find((step) => step.key === "webhookDrain")?.args).toEqual([
			"--live",
		]);
	});
});

describe("signals sync --provider", () => {
	test.each(["notification_hub", "repo_auditor"])(
		"refuses %s, which is switched off",
		async (provider) => {
			for (const flags of [[], ["--live"]]) {
				const result = await run(
					"signals",
					"sync",
					"--provider",
					provider,
					...flags,
				);
				expect(result.exitCode).toBe(1);
				expect(result.stdout).toBe("");
				expect(result.stderr).toBe(
					`Provider "${provider}" is switched off in the provider config, so there is nothing to sync for it. Providers that are on: github, vercel.`,
				);
			}
			expectNoNotionClient();
		},
	);

	test.each(["github", "vercel", "all"])("still runs %s", async (provider) => {
		const result = await run("signals", "sync", "--provider", provider);
		expect(result.stderr).toContain("reached the Notion SDK client");
	});
});
