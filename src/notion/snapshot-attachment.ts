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
				if (typeof icon.url === "string" && icon.url.trim()) delete icon.url;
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
		!entry ||
		typeof entry !== "object" ||
		Array.isArray(entry) ||
		!("type" in entry) ||
		Object.keys(entry).some(
			(key) => !["type", "name", "caption", entry.type].includes(key),
		)
	)
		return entry;
	if (
		entry.type === "custom_emoji" &&
		"custom_emoji" in entry &&
		entry.custom_emoji &&
		typeof entry.custom_emoji === "object" &&
		!Array.isArray(entry.custom_emoji) &&
		"id" in entry.custom_emoji &&
		normalizedReferenceId(entry.custom_emoji.id)
	) {
		const icon: Record<string, unknown> = { ...entry.custom_emoji };
		if (typeof icon.url === "string" && icon.url.trim()) delete icon.url;
		return { ...entry, custom_emoji: icon };
	}

	if (
		!entry ||
		typeof entry !== "object" ||
		entry.type !== "file" ||
		"custom_emoji" in entry ||
		!("file" in entry) ||
		!entry.file ||
		typeof entry.file !== "object" ||
		Array.isArray(entry.file)
	)
		return entry;
	const file: Record<string, unknown> = { ...entry.file };
	if (
		typeof file.url !== "string" ||
		Object.keys(file).some((k) => k !== "url" && k !== "expiry_time") ||
		("expiry_time" in file && !validExpiry(file.expiry_time))
	)
		return entry;
	const stable = stableObject(file.url);
	if (stable === undefined) return entry;
	file.url = stable;
	delete file.expiry_time;
	return { ...entry, file };
}

function validExpiry(value: unknown) {
	if (
		typeof value !== "string" ||
		!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value) ||
		!Number.isFinite(Date.parse(value))
	)
		return false;
	return (
		new Date(value).toISOString() ===
		value.replace(/(T\d\d:\d\d:\d\d)Z$/, "$1.000Z")
	);
}

// Recognize the virtual-hosted, host-only S3 form used by the snapshot.
// This is a structural comparison only. Unrecognized inputs retain all bytes.
function stableObject(raw: string) {
	if (/[\s\\#]|%(?![\da-fA-F]{2})/.test(raw)) return;
	const match =
		/^https:\/\/([a-z0-9][a-z0-9-]+[a-z0-9])\.s3(?:[.-]([a-z]{2}(?:-gov)?-[a-z]+-\d))?\.amazonaws\.com\/([^?]+)\?(.+)$/.exec(
			raw,
		);
	if (
		!match ||
		/^(?:xn--|sthree-|amzn-s3-demo-)|(?:-s3alias|--ol-s3|--x-s3|--table-s3)$/.test(
			match[1]!,
		) ||
		match[1]!.length > 63
	)
		return;
	// Check decoded segments without ever rewriting the stored path.
	let key: string;
	try {
		key = decodeURIComponent(match[3]!);
	} catch {
		return;
	}
	if (Buffer.byteLength(key, "utf8") > 1024 || key.includes("\0")) return;
	let depth = 0;
	for (const segment of key.split("/")) {
		if (!segment || segment === ".") continue;
		depth += segment === ".." ? -1 : 1;
		if (depth < 0) return;
	}
	const fields = new Map<string, string>();
	const remaining: string[] = [];
	for (const pair of match[4]!.split("&")) {
		const n = pair.indexOf("=");
		if (n <= 0) return;
		const name = pair.slice(0, n);
		if (name.includes("%")) {
			try {
				if (/^x-amz-/i.test(decodeURIComponent(name))) return;
			} catch {
				return;
			}
		}
		if (pair === "X-Amz-Content-Sha256=UNSIGNED-PAYLOAD") {
			remaining.push(pair);
			continue;
		}
		if (!name.startsWith("X-Amz-")) {
			remaining.push(pair);
			continue;
		}
		if (fields.has(name)) return;
		const value = pair.slice(n + 1);
		if (
			!value ||
			!/^X-Amz-(?:Algorithm|Credential|Date|Expires|SignedHeaders|Signature|Security-Token)$/.test(
				name,
			)
		)
			return;
		fields.set(name, value);
	}
	const get = (k: string) => fields.get("X-Amz-" + k) ?? "";
	const timestamp = get("Date"),
		ttl = get("Expires");
	if (
		get("Algorithm") !== "AWS4-HMAC-SHA256" ||
		get("SignedHeaders") !== "host" ||
		!/^[a-f0-9]{64}$/.test(get("Signature")) ||
		!/^\d{8}T\d{6}Z$/.test(timestamp) ||
		!/^[1-9]\d{0,5}$/.test(ttl) ||
		Number(ttl) > 604800
	)
		return;
	const iso = timestamp.replace(
		/^(....)(..)(..)T(..)(..)(..)Z$/,
		"$1-$2-$3T$4:$5:$6.000Z",
	);
	if (!Number.isFinite(Date.parse(iso)) || new Date(iso).toISOString() !== iso)
		return;
	const scope =
		/^[A-Z0-9]{20}\/(\d{8})\/([a-z]{2}(?:-gov)?-[a-z]+-\d)\/s3\/aws4_request$/.exec(
			get("Credential").replace(/%2F/gi, "/"),
		);
	if (
		!scope ||
		scope[1] !== timestamp.slice(0, 8) ||
		(match[2] && scope[2] !== match[2])
	)
		return;
	return (
		raw.slice(0, raw.indexOf("?")) +
		(remaining.length ? "?" + remaining.join("&") : "")
	);
}
