import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { claimLiveAction } from "../src/notion/live-action-claim.js";

test("only one local caller can hold a key until explicit release", async () => {
	const directory = await mkdtemp(join(tmpdir(), "notion-claim-test-"));
	try {
		const claims = await Promise.all([
			claimLiveAction("same", directory),
			claimLiveAction("same", directory),
		]);
		expect(claims.filter(Boolean)).toHaveLength(1);
		expect(await claimLiveAction("same", directory)).toBeUndefined();
		await claims.find((claim) => claim !== undefined)?.release();
		const next = await claimLiveAction("same", directory);
		expect(next).toBeDefined();
		await next?.release();
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
