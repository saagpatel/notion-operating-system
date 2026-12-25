import { afterEach, describe, expect, test, vi } from "vitest";

// If the confirmation check were removed, the run would go on to load the
// config. Make that step stop the test instead of touching anything.
vi.mock("../src/notion/local-portfolio-control-tower.js", async (original) => ({
	...(await original<
		typeof import("../src/notion/local-portfolio-control-tower.js")
	>()),
	loadLocalPortfolioControlTowerConfig: async () => {
		throw new Error("REACHED_PAST_THE_CONFIRMATION_CHECK");
	},
}));

import { runWeeklyRefreshCommand } from "../src/notion/weekly-refresh.js";

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("full weekly live refresh", () => {
	test("refuses to run live without --confirm-full-live", async () => {
		vi.stubEnv("NOTION_TOKEN", "fixture-token");
		await expect(runWeeklyRefreshCommand({ live: true })).rejects.toThrow(
			/--confirm-full-live/,
		);
	});

	test("goes past the check once it is confirmed", async () => {
		vi.stubEnv("NOTION_TOKEN", "fixture-token");
		await expect(
			runWeeklyRefreshCommand({ live: true, confirmFullLive: true }),
		).rejects.toThrow(/REACHED_PAST_THE_CONFIRMATION_CHECK/);
	});
});
