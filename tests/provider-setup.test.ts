import { afterEach, expect, test, vi } from "vitest";
import {
	executeVercelPromote,
	executeVercelRedeploy,
	executeVercelRollback,
	ProviderSetupError,
} from "../src/notion/local-portfolio-actuation.js";

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

test.each([executeVercelRedeploy, executeVercelRollback, executeVercelPromote])(
	"missing Vercel token is a definite pre-write failure",
	async (execute) => {
		vi.stubEnv("VERCEL_TOKEN", "");
		const fetch = vi.fn();
		vi.stubGlobal("fetch", fetch);
		await expect(
			execute({ payload: undefined as never }),
		).rejects.toBeInstanceOf(ProviderSetupError);
		await expect(execute({ payload: undefined as never })).rejects.toThrow(
			"Auth Failure: Missing VERCEL_TOKEN",
		);
		expect(fetch).not.toHaveBeenCalled();
	},
);
