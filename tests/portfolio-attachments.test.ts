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
				"?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AAAAAAAAAAAAAAAAAAAA%2F20260101%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20260101T000000Z&X-Amz-Expires=60&X-Amz-SignedHeaders=host&X-Amz-Signature=" +
				signature.repeat(64) +
				extra,
			expiry_time:
				signature === "a" ? "2026-01-01T00:01:00.000Z" : "2026-01-01T00:02:00Z",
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
	expect(cells(hosted("folder/..", "a"))).toEqual(
		cells(hosted("folder/..", "b")),
	);
	const external = {
		...file,
		type: "external",
		external: { url: "https://example.invalid/" },
	};
	expect(stableAttachment(external)).toStrictEqual(external);
	for (const [from, to] of [
		[
			"fixture.s3.amazonaws.com/folder/../report.pdf",
			"s3.amazonaws.com/bucket",
		],
		["fixture.s3", "192.168.1.1.s3"],
		["fixture.s3", "xn--fixture.s3"],
		["Expires=60", "Expires=bad"],
		["-Signature", "-%53ignature"],
		["20260101T", "20260230T"],
		["SignedHeaders=host", "SignedHeaders=bad"],
		["aws4_request", "bad"],
	] as const) {
		const invalid = {
			...file,
			file: { ...file.file, url: file.file.url.replace(from, to) },
		};
		expect(stableAttachment(invalid)).toStrictEqual(invalid);
	}
	expect(stableAttachment(hosted("one", "a", "&p=%2B+&v=1&v=2"))).toMatchObject(
		{ file: { url: "https://fixture.s3.amazonaws.com/one?p=%2B+&v=1&v=2" } },
	);
	for (const expiry_time of [
		"corrupt",
		"2026-02-30T00:01:00Z",
		"2026-01-01T24:00:00Z",
	]) {
		const invalid = { ...file, file: { ...file.file, expiry_time } };
		expect(stableAttachment(invalid)).toStrictEqual(invalid);
	}
	const extra = "&tag%5B0%5D=alpha&X-Amz-Content-Sha256=UNSIGNED-PAYLOAD";
	expect(cells(hosted("one", "a", extra))).toEqual(
		cells(hosted("one", "b", extra)),
	);
	expect(stableAttachment(hosted("one", "a", extra))).toMatchObject({
		file: { url: "https://fixture.s3.amazonaws.com/one?" + extra.slice(1) },
	});
	const mixed = { ...file, file_upload: { id: "upload" } };
	expect(stableAttachment(mixed)).toStrictEqual(mixed);
	for (const key of [
		"folder/../../report.pdf",
		"folder/%2E%2E%2f../report.pdf",
		"a".repeat(1025),
	]) {
		const invalid = hosted(key, "a");
		expect(stableAttachment(invalid)).toStrictEqual(invalid);
	}
	const lower = (sig: string) => {
		const entry = hosted("one", sig);
		entry.file.url = entry.file.url.replaceAll("%2F", "%2f");
		return entry;
	};
	expect(cells(lower("a"))).toEqual(cells(lower("b")));
	const ordinary = {
		type: "file",
		file: {
			url: "https://example.invalid/download?policy=alpha",
			expiry_time: "unchanged",
		},
	};
	expect(stableAttachment(ordinary)).toEqual(ordinary);
});
test("emoji icons require a valid stable identity before ignoring asset rotation", () => {
	const icon = (id: string, url: string) =>
		stableAttachment({ type: "custom_emoji", custom_emoji: { id, url } });
	const a = "1".repeat(32);
	for (const example of [
		{
			type: "custom_emoji",
			custom_emoji: { id: a, url: { error: "missing" } },
		},
		{
			type: "custom_emoji",
			custom_emoji: { id: a, url: "old" },
			file_upload: {},
		},
	])
		expect(stableAttachment(example)).toStrictEqual(example);
	expect(icon(a, "old")).toEqual(icon(a, "new"));
	expect(icon(a, "old")).not.toEqual(icon("2".repeat(32), "old"));
	expect(icon("bad", "old")).not.toEqual(icon("bad", "new"));
});
test("emoji asset metadata is volatile only on validated mentions", () => {
	for (const type of ["rich_text", "title"]) {
		const mention = (id: string) => ({
			type: "mention",
			plain_text: "Icon",
			mention: { type: "custom_emoji", custom_emoji: { id, url: "old" } },
		});
		const valid = mention("1".repeat(32)),
			invalid = mention("bad");
		const link = {
			type: "text",
			plain_text: "text",
			href: "https://example.invalid",
			text: { link: { url: "https://example.invalid" } },
		};
		const malformed = structuredClone(valid);
		Object.assign(malformed.mention.custom_emoji, {
			url: { error: "missing" },
		});
		const mixed = { type, [type]: [malformed] };
		expect(snapshotCell(mixed)).toStrictEqual(mixed);
		const cell = { type, [type]: [valid, invalid, link] };
		expect(snapshotCell(cell)).toStrictEqual({
			type,
			[type]: [
				{
					...valid,
					mention: { ...valid.mention, custom_emoji: { id: "1".repeat(32) } },
				},
				invalid,
				link,
			],
		});
	}
});
