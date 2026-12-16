import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { previewReceipts } from "../src/notion/preview-receipt.js";

test("only the current runner-recorded preview is valid and it can be used once", async () => {
	const root = await mkdtemp(join(tmpdir(), "preview-test-"));
	try {
		const store = previewReceipts(root);
		expect(await store.matches("a", "forged")).toBe(false);
		await store.finalize("a", "original");
		expect(await store.matches("b", "original")).toBe(false);
		await store.invalidate("a");
		expect(await store.matches("a", "original")).toBe(false);
		await store.finalize("a", "new");
		expect(await store.consume("a", "original")).toBe(false);
		expect(
			(
				await Promise.all([
					store.consume("a", "new"),
					store.consume("a", "new"),
				])
			).filter(Boolean),
		).toHaveLength(1);
		expect(await store.matches("a", "new")).toBe(false);
		await store.finalize("a", "next");
		await chmod(root, 0o755);
		expect(await store.matches("a", "next")).toBe(false);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
