import { expect, test } from "vitest";
import {
	stableAttachment,
	snapshotCell,
} from "../src/notion/snapshot-attachment.js";
test("only signing metadata can vary on the same S3 key", () => {
	const hosted = (key: string, signature: string, extra = "") => ({
		type: "file",
		file: {
			url:
				"https://fixture.s3.amazonaws.com/" +
				key +
				"?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=fixture&X-Amz-Date=20260101T000000Z&X-Amz-Expires=60&X-Amz-SignedHeaders=host&X-Amz-Signature=" +
				signature.repeat(64) +
				extra,
			expiry_time: signature,
		},
	});
	const cells = (...files: unknown[]) => snapshotCell({ type: "files", files });
	const file = hosted("folder/../report.pdf", "a");
	const before = structuredClone(file);
	expect(cells(file)).toEqual(cells(hosted("folder/../report.pdf", "b")));
	for (const key of [
		"report.pdf",
		"folder/%2e%2e/report.pdf",
		"folder/../other.pdf",
	])
		expect(cells(file)).not.toEqual(cells(hosted(key, "a")));
	expect(file).toEqual(before);
	expect(cells(hosted("one", "a", "&policy=alpha"))).not.toEqual(
		cells(hosted("one", "b", "&policy=beta")),
	);
	const ordinary = {
		file: { url: "https://example.invalid/download?policy=alpha" },
	};
	expect(stableAttachment(ordinary)).toEqual(ordinary);
});
test("emoji icons require a valid stable identity before ignoring asset rotation", () => {
	const icon = (id: string, url: string) =>
		stableAttachment({ type: "custom_emoji", custom_emoji: { id, url } });
	const a = "1".repeat(32);
	expect(icon(a, "old")).toEqual(icon(a, "new"));
	expect(icon(a, "old")).not.toEqual(icon("2".repeat(32), "old"));
	expect(icon("bad", "old")).not.toEqual(icon("bad", "new"));
});
