import {
	type IdentityFragment,
	validReference,
	normalizedReferenceId,
} from "./identity-fragment.js";

// Preserve raw identity, including contradictory link fields. Only remove
// volatile metadata with a stable reference or storage object behind it.
export function snapshotCell(cell: unknown): unknown {
	if (!cell || typeof cell !== "object" || !("type" in cell)) return cell;
	if (cell.type === "rich_text" || cell.type === "title") {
		const field = cell.type;
		const input = (cell as Record<string, unknown>)[field];
		if (!Array.isArray(input)) return cell;
		return {
			...cell,
			[field]: input.map((item: IdentityFragment) => {
				if (
					!validReference(item) ||
					item.mention?.type !== "custom_emoji" ||
					!normalizedReferenceId(item.mention.custom_emoji?.id)
				)
					return item;
				const icon: Record<string, unknown> = { ...item.mention.custom_emoji };
				delete icon.url;
				return { ...item, mention: { ...item.mention, custom_emoji: icon } };
			}),
		};
	}
	if (cell.type !== "files" || !("files" in cell) || !Array.isArray(cell.files))
		return cell;
	return {
		...cell,
		files: cell.files.map(stableAttachment),
	};
}

export function stableAttachment(entry: unknown) {
	if (
		entry &&
		typeof entry === "object" &&
		"type" in entry &&
		entry.type === "custom_emoji" &&
		"custom_emoji" in entry &&
		entry.custom_emoji &&
		typeof entry.custom_emoji === "object" &&
		!Array.isArray(entry.custom_emoji) &&
		"id" in entry.custom_emoji &&
		normalizedReferenceId(entry.custom_emoji.id)
	) {
		const icon: Record<string, unknown> = { ...entry.custom_emoji };
		delete icon.url;
		return { ...entry, custom_emoji: icon };
	}

	if (
		!entry ||
		typeof entry !== "object" ||
		!("file" in entry) ||
		!entry.file ||
		typeof entry.file !== "object" ||
		Array.isArray(entry.file)
	)
		return entry;
	const file: Record<string, unknown> = { ...entry.file };
	if (typeof file.url !== "string" || !URL.canParse(file.url)) return entry;
	const url = new URL(file.url);
	if (url.protocol !== "https:" || url.pathname === "/") return entry;
	// Only canonical S3 presigned objects. Keep all parameters on other URLs.
	if (
		!/(^|\.)s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/.test(url.hostname) ||
		url.username ||
		url.password ||
		url.port
	)
		return entry;
	const signed = [
		"Algorithm",
		"Credential",
		"Date",
		"Expires",
		"SignedHeaders",
		"Signature",
		"Security-Token",
	].map((name) => "X-Amz-" + name);
	const q = url.searchParams;
	if (
		signed.some(
			(name, i) => q.getAll(name).length > 1 || (i < 6 && !q.get(name)),
		) ||
		q.get("X-Amz-Algorithm") !== "AWS4-HMAC-SHA256" ||
		!/^[a-f0-9]{64}$/.test(q.get("X-Amz-Signature") ?? "")
	)
		return entry;
	// Keep the exact encoded key and unsigned fields. URL serialization
	// would collapse dot segments in an otherwise distinct storage key.
	const raw = file.url;
	const split = raw.indexOf("?");
	if (split < 0 || raw.includes("#") || /[\s\\]/.test(raw)) return entry;
	const remaining = raw
		.slice(split + 1)
		.split("&")
		.filter((pair) => !signed.includes(pair.split("=")[0]!));
	file.url =
		raw.slice(0, split) + (remaining.length ? "?" + remaining.join("&") : "");
	delete file.expiry_time;
	return { ...entry, file };
}
