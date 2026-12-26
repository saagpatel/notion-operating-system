import { isDeepStrictEqual } from "node:util";
import {
	normalizedReferenceId,
	validReference,
} from "../notion/identity-fragment.js";
import { losAngelesToday } from "../utils/date.js";
import { homedir } from "node:os";
import path from "node:path";

import type { DataSourcePageRef } from "../notion/local-portfolio-control-tower-live.js";

export interface Identity {
	invalidKey?: boolean;
	key?: string;
	path?: string;
	title?: string;
}

export type Match<T> =
	| { state: "matched"; row: T; identity: Identity }
	| { state: "ambiguous" | "unknown"; row?: undefined };

function pathRoot() {
	const root = path.resolve(
		process.env.PROJECTS_ROOT ?? path.join(homedir(), "Projects"),
	);
	const prefix = root.endsWith("/") ? root : root + "/";
	return prefix;
}
export function projectPath(value: string): string {
	if (value.includes("\0")) return "";
	const prefix = pathRoot();
	const local = value.startsWith(prefix) ? value.slice(prefix.length) : value;
	const relative = local.replace(/^\.\//, "").replace(/\/$/, "");
	if (
		relative.split("/").some((part) => !part || part === "." || part === "..")
	)
		return "";
	return relative;
}

// The ordinary reader trims the flattened title. Recover its exact
// spelling from a complete property without aliasing padded names.
function exactPage(page: DataSourcePageRef): DataSourcePageRef {
	if (hasHydration(page)) return page;
	for (const cell of Object.values(page.properties)) {
		if (cell?.type !== "title" || !Array.isArray(cell.title)) continue;
		if (cell.title.some((item) => typeof item?.plain_text !== "string"))
			return page;
		const raw = cell.title.map((item) => item?.plain_text ?? "").join("");
		if (raw !== page.title && raw.trim() === page.title)
			return { ...page, title: raw };
	}
	return page;
}
// A partial title may veto possible namesakes, never authorize a match.
export function cappedReference(item?: {
	type?: string;
	mention?: { type?: string };
}) {
	return (
		item?.type === "mention" &&
		(item.mention?.type === "user" || item.mention?.type === "page")
	);
}
// Only the property reader can establish completeness beyond the inline cap.
// Bind that evidence to this cell and invalidate it if its content changes.
type TitleCell = DataSourcePageRef["properties"][string];
function identitySelectors(page: PageView) {
	return (["Project Key", "Local Path"] as const).map((name) =>
		Object.hasOwn(page.properties, name) ? [page.properties[name]] : [],
	);
}
// A clone can retain a requirement, never the proof that satisfies it.
const needsProof = "__requiresVerifiedPortfolioIdentity";
// A provider property is always an object. Preserve every occupied column,
// including those whose names resemble our clone-only boolean sentinel.
function proofFlag(key: string, value: unknown) {
	return key.startsWith(needsProof) && value === true;
}
function marked(value: unknown) {
	return (
		value !== null &&
		typeof value === "object" &&
		Object.entries(value).some(([key, item]) => proofFlag(key, item))
	);
}
function mark(target: object) {
	let key = needsProof;
	while (
		Object.hasOwn(target, key) &&
		!proofFlag(key, Reflect.get(target, key))
	)
		key += "_";
	Object.defineProperty(target, key, {
		value: true,
		enumerable: true,
		configurable: false,
		writable: false,
	});
}
const selectorOwners = new WeakMap<object, TitleCell>();
const hydratedTitles = new WeakMap<
	object,
	{
		owner: string;
		name: string;
		snapshot: TitleCell;
		selectors: ReturnType<typeof identitySelectors>;
	}
>();
const hydratedProperties = new WeakMap<object, TitleCell>();
// The marker travels with object spread. A provider JSON field cannot set it.
// Keep the snapshot private, scoped to these objects, never a global page ID.
const seenHydration = new WeakSet<object>();
const requiredTitle = Symbol("verified title required");
const hydratedPages = new WeakMap<object, TitleCell>();
type PageView = Pick<DataSourcePageRef, "properties"> &
	Partial<DataSourcePageRef>;
function marker(page: object) {
	return (page as PageView & { [requiredTitle]?: TitleCell })[requiredTitle];
}
// Keep the verified cell in the bag without adding synthetic property names.
function bindTitle(
	properties: PageView["properties"],
	name: string,
	cell: TitleCell,
) {
	Object.defineProperty(properties, name, {
		value: cell,
		writable: false,
		enumerable: true,
		configurable: false,
	});
}
function hasHydration(page: PageView) {
	return (
		marked(page) ||
		seenHydration.has(page) ||
		seenHydration.has(page.properties) ||
		requiredTitle in page ||
		requiredTitle in page.properties ||
		hydratedPages.has(page) ||
		hydratedProperties.has(page.properties) ||
		Object.values(page.properties).some(
			(value) =>
				marked(value) || hydratedTitles.has(value) || selectorOwners.has(value),
		)
	);
}
function retainRequirement(page: object, cell: TitleCell | null) {
	if (requiredTitle in page && marker(page) !== cell) return false;
	seenHydration.add(page);
	const descriptor = Object.getOwnPropertyDescriptor(page, requiredTitle);
	if (
		!descriptor?.enumerable ||
		descriptor.value !== cell ||
		descriptor.configurable ||
		descriptor.writable
	) {
		try {
			Object.defineProperty(page, requiredTitle, {
				value: cell,
				enumerable: true,
				configurable: false,
				writable: false,
			});
		} catch {
			return false;
		}
	}
	return true;
}
function intact(page: PageView) {
	seenHydration.add(page);
	const cells = Object.values(page.properties).filter((value) =>
		hydratedTitles.has(value),
	);
	const cell = cells[0];
	const required =
		hydratedPages.get(page) ??
		marker(page) ??
		hydratedProperties.get(page.properties) ??
		(cells.length === 1 ? cell : null);
	// Clones drop the private symbol and object identity. Carry the need for
	// verification on every accepted wrapper, including selector-only views.
	let accepted = true;
	try {
		mark(page);
	} catch {
		accepted = false;
	}
	// Even if a frozen wrapper refuses its marker, the verified title cannot
	// subsequently be swapped out of its mutable bag.
	for (const [name, value] of Object.entries(page.properties)) {
		const record = hydratedTitles.get(value);
		if (record || selectorOwners.has(value) || marked(value))
			seenHydration.add(page.properties);
		if (record?.name !== name) continue;
		try {
			bindTitle(page.properties, name, value);
		} catch {
			accepted = false;
		}
	}
	if (!accepted) return false;
	if (!retainRequirement(page, required ?? null)) return false;
	if (requiredTitle in page.properties && marker(page.properties) !== cell)
		return false;
	if (cells.length !== 1 || !cell) return false;
	const record = hydratedTitles.get(cell);
	if (
		!record ||
		Object.values(page.properties).some(
			(value) =>
				((marked(value) && value !== cell) || selectorOwners.has(value)) &&
				selectorOwners.get(value) !== cell,
		) ||
		(requiredTitle in page && marker(page) !== cell) ||
		(hydratedPages.has(page) && hydratedPages.get(page) !== cell) ||
		(hydratedProperties.has(page.properties) &&
			hydratedProperties.get(page.properties) !== cell) ||
		("id" in page && record.owner !== normalizedReferenceId(page.id)) ||
		!uniqueTitle(page, cell, record.name) ||
		!isDeepStrictEqual(record.snapshot, cell) ||
		!isDeepStrictEqual(record.selectors, identitySelectors(page)) ||
		("title" in page &&
			cell.title?.map((item) => item.plain_text).join("") !== page.title)
	)
		return false;
	if (
		"id" in page !== "title" in page ||
		(!("id" in page) && hydratedProperties.get(page.properties) !== cell)
	)
		return false;
	if (!retainRequirement(page.properties, cell)) return false;
	hydratedPages.set(page, cell);
	hydratedProperties.set(page.properties, cell);
	return true;
}
function uniqueTitle(page: PageView, cell: TitleCell, name: string) {
	return (
		Object.hasOwn(page.properties, name) &&
		page.properties[name] === cell &&
		Object.values(page.properties).filter(
			(other) => other?.type === "title" || other?.id === cell.id,
		).length === 1
	);
}
// Called after the property reader verifies the complete fragment sequence.
export async function recordHydratedTitle(
	page: DataSourcePageRef,
	cell: TitleCell,
) {
	const { consumeCompletedTitle } =
		await import("../notion/local-portfolio-control-tower-live.js");
	if (!consumeCompletedTitle(page, cell))
		throw new Error("Unverified portfolio title");
	const owner = normalizedReferenceId(page.id);
	const name = Object.keys(page.properties).find(
		(key) => page.properties[key] === cell,
	);
	if (
		!Object.isExtensible(page) ||
		!Object.isExtensible(page.properties) ||
		!owner ||
		!name ||
		hasHydration(page) ||
		name === "Project Key" ||
		name === "Local Path" ||
		cell.type !== "title" ||
		!cell.id?.trim() ||
		cell.has_more !== false ||
		!uniqueTitle(page, cell, name) ||
		"unsupported" in cell ||
		"incomplete" in cell ||
		!Array.isArray(cell.title)
	)
		throw new Error("Invalid hydrated title evidence");
	let label = "";
	for (const item of cell.title) {
		if (typeof item?.plain_text !== "string" || !validReference(item))
			throw new Error("Invalid hydrated fragment");
		label += item.plain_text;
	}
	if (label !== page.title) throw new Error("Invalid hydrated title label");
	const originals = identitySelectors(page);
	const targets = new Set([
		page,
		cell,
		...originals
			.flat()
			.filter((x): x is TitleCell => !!x && typeof x === "object"),
	]);
	if ([...targets].some((target) => !Object.isExtensible(target)))
		throw new Error("Cannot mark verified identity");
	const selectors = structuredClone(originals);
	const snapshot = structuredClone(cell);
	if (!isDeepStrictEqual(snapshot, cell))
		throw new Error("Invalid hydrated snapshot");
	if (!isDeepStrictEqual(selectors, originals))
		throw new Error("Invalid selector snapshot");
	bindTitle(page.properties, name, cell);
	for (const target of targets) mark(target);
	Object.defineProperty(page.properties, requiredTitle, {
		value: cell,
		enumerable: true,
	});
	Object.defineProperty(page, requiredTitle, { value: cell, enumerable: true });
	for (const selector of identitySelectors(page).flat())
		if (selector && typeof selector === "object")
			selectorOwners.set(selector, cell);
	hydratedTitles.set(cell, {
		owner,
		name,
		snapshot: structuredClone(cell),
		selectors: structuredClone(originals),
	});
	hydratedProperties.set(page.properties, cell);
	hydratedPages.set(page, cell);
}
function partialTitle(page: DataSourcePageRef): string | undefined {
	if (hasHydration(page))
		return intact(page) && "id" in page && "title" in page ? undefined : "";
	if (
		Object.values(page.properties).filter((cell) => cell?.type === "title")
			.length !== 1
	)
		return "";
	for (const cell of Object.values(page.properties)) {
		if (cell?.type !== "title") continue;
		if (
			!Array.isArray(cell.title) ||
			"unsupported" in cell ||
			"incomplete" in cell ||
			(cell.has_more !== undefined && typeof cell.has_more !== "boolean")
		)
			return "";
		let prefix = "";
		let mentions = 0;
		for (const fragment of cell.title) {
			if (typeof fragment?.plain_text !== "string" || !validReference(fragment))
				return prefix;
			prefix += fragment.plain_text;
			if (cappedReference(fragment) && ++mentions === 25) return prefix;
		}
		if (cell.has_more || cell.title.length >= 25) return prefix;
		if (prefix !== page.title) return "";
	}
	return undefined;
}
// Portfolio writers support rich text only. A schema mismatch is
// unavailable evidence for the entire affected column, not an empty value.
export function selectorText(
	page: Pick<DataSourcePageRef, "properties">,
	name: "Local Path" | "Project Key",
) {
	if (hasHydration(page) && !intact(page)) return { complete: false, text: "" };
	const candidate = page.properties[name];
	if (candidate?.id === "title") return { complete: false, text: "" };
	if (
		candidate?.id !== undefined &&
		Object.values(page.properties).filter((other) => other?.id === candidate.id)
			.length !== 1
	)
		return { complete: false, text: "" };
	if (!Object.hasOwn(page.properties, name))
		return { complete: true, text: "" };
	const cell = page.properties[name];
	if (
		!cell ||
		cell.type !== "rich_text" ||
		!Array.isArray(cell.rich_text) ||
		"incomplete" in cell ||
		"unsupported" in cell ||
		(cell.has_more !== undefined && typeof cell.has_more !== "boolean")
	)
		return { complete: false, text: "" };
	let text = "";
	let mentions = 0;
	for (const fragment of cell.rich_text) {
		if (typeof fragment?.plain_text !== "string" || !validReference(fragment))
			return { complete: false, text };
		text += fragment.plain_text;
		if (cappedReference(fragment) && ++mentions === 25)
			return { complete: false, text };
	}
	return {
		complete: cell.has_more !== true && cell.rich_text.length < 25,
		text,
	};
}
export function pageIdentity(page: DataSourcePageRef): Identity | undefined {
	page = exactPage(page);
	if (partialTitle(page) !== undefined) return undefined;
	const key = selectorText(page, "Project Key"),
		local = selectorText(page, "Local Path");
	if (!key.complete || !local.complete || key.text !== key.text.trim())
		return undefined;
	return {
		title: exactTitle(page.title),
		...(key.text ? { key: key.text } : {}),
		...(local.text ? { path: local.text } : {}),
	};
}

function groupBy<T, K>(rows: T[], key: (row: T) => K): Map<K, T[]> {
	const groups = new Map<K, T[]>();
	for (const row of rows) {
		const id = key(row);
		const group = groups.get(id);
		if (group) group.push(row);
		else groups.set(id, [row]);
	}
	return groups;
}

function validKey(key: unknown): key is string {
	return (
		typeof key === "string" &&
		key.length > 0 &&
		key.trim() === key &&
		!key.includes("\0")
	);
}
// Keep all candidates. An exact title is a last resort only when no stable
// selector was supplied. A stale path must never fall through to a namesake.
export function indexIdentities<T>(rows: T[], identify: (row: T) => Identity) {
	const byTitle = groupBy(rows, (row) => exactTitle(identify(row).title));
	const byKey = groupBy(rows, (row) => {
		const id = identify(row);
		return !id.invalidKey && validKey(id.key) ? id.key : undefined;
	});
	const byPath = groupBy(rows, (row) => projectPath(identify(row).path ?? ""));
	function lookup(selector: Identity): Match<T> {
		const { key, title, invalidKey } = selector;
		let { path } = selector;
		if (invalidKey) return { state: "unknown" };
		if (Object.hasOwn(selector, "key") && !validKey(key))
			return { state: "unknown" };
		if (Object.hasOwn(selector, "path")) {
			if (typeof path !== "string" || !path) return { state: "unknown" };
			path = projectPath(path);
			if (!path) return { state: "unknown" };
		}
		// Old field backfills appended sentence punctuation to paths. Only
		// recover with independent evidence and no exact dotted path.
		if (path?.endsWith(".") && !byPath.has(path)) {
			const repaired = path.slice(0, -1);
			const independent = key
				? byKey.get(key)
				: title
					? byTitle.get(title)
					: undefined;
			if (
				independent?.length === 1 &&
				projectPath(identify(independent[0]!).path ?? "") ===
					projectPath(repaired)
			)
				path = repaired;
		}
		const candidates = key
			? byKey.get(key)
			: path
				? byPath.get(path)
				: title
					? byTitle.get(title)
					: undefined;
		if (candidates && candidates.length > 1) return { state: "ambiguous" };
		if (!candidates?.length) return { state: "unknown" };
		const row = candidates[0]!;
		const id = identify(row);
		if (id.invalidKey || (Object.hasOwn(id, "key") && !validKey(id.key)))
			return { state: "unknown" };
		if (title && title !== id.title && byTitle.has(title))
			return { state: "unknown" };
		const relative = projectPath(id.path ?? "");
		if (
			(id.key && byKey.get(id.key)!.length !== 1) ||
			(relative && byPath.get(relative)!.length !== 1)
		)
			return { state: "ambiguous" };
		if (!relative || !exactTitle(id.title) || (path && relative !== path))
			return { state: "unknown" };
		return { state: "matched", row, identity: { ...id, path: relative } };
	}
	return { rows, byTitle, lookup };
}

export function joinProjectPages<T>(
	pages: DataSourcePageRef[],
	lookup: (identity: Identity) => Match<T>,
): Match<T>[] {
	pages = pages.map(exactPage);
	const keys = new Map<string, Set<DataSourcePageRef>>();
	const paths = new Map<string, Set<DataSourcePageRef>>();
	function reserve(index: typeof keys, key: string, page: DataSourcePageRef) {
		if (!key) return;
		const owners = index.get(key) ?? new Set<DataSourcePageRef>();
		owners.add(page);
		index.set(key, owners);
	}
	const partialKeys: string[] = [],
		partialPaths: { prefix: string; title: string }[] = [];
	const partialTitles: string[] = [],
		allTitlePrefixes: string[] = [];
	const titleOnly = new Set<DataSourcePageRef>();
	for (const page of pages) {
		const key = selectorText(page, "Project Key"),
			local = selectorText(page, "Local Path");
		const truncated = partialTitle(page);
		// Disputed hydration invalidates the row as a source of exclusion evidence.
		if (truncated !== undefined && hasHydration(page)) {
			partialTitles.push("");
			partialKeys.push("");
			partialPaths.push({ prefix: "", title: "" });
			continue;
		}
		if (truncated !== undefined) allTitlePrefixes.push(truncated);
		const title = truncated === undefined ? exactTitle(page.title) : "";
		if (!local.text.trim() && !key.text.trim()) {
			if (truncated !== undefined) partialTitles.push(truncated);
			else titleOnly.add(page);
		}
		if (key.complete) reserve(keys, key.text.trim(), page);
		else partialKeys.push(key.text.trimStart());
		if (!local.complete) {
			partialPaths.push({ prefix: local.text, title });
			continue;
		}
		const path = projectPath(local.text);
		reserve(paths, path, page);
		if (path.endsWith(".")) {
			const candidate = lookup({ title, path });
			if (
				candidate.state === "matched" &&
				projectPath(candidate.identity.path ?? "") === path.slice(0, -1)
			)
				reserve(paths, path.slice(0, -1), page);
		}
	}
	function disputed(index: typeof keys, key: string, page: DataSourcePageRef) {
		const owners = index.get(key);
		return owners && (owners.size > 1 || !owners.has(page));
	}
	const pageId = (page: DataSourcePageRef) =>
		typeof page.id === "string"
			? page.id.trim().replaceAll("-", "").toLowerCase()
			: "";
	const ids = groupBy(pages, pageId);
	const titles = groupBy(pages, (page) => exactTitle(page.title));
	const selectors = pages.map(pageIdentity);
	const matches = selectors.map((selector): Match<T> => {
		if (!selector) return { state: "unknown" };
		return lookup(selector);
	});
	// A partial conflict must not make the other candidate appear unique.
	const targets = groupBy(matches, (match) =>
		match.state === "matched"
			? projectPath(match.identity.path ?? "")
			: undefined,
	);
	const checked = matches.map((match, index): Match<T> => {
		if (match.state !== "matched") return match;
		const target = projectPath(match.identity.path ?? "");
		if (!target || match.identity.invalidKey) return { state: "unknown" };
		if (targets.get(target)!.length > 1) return { state: "ambiguous" };
		const page = pages[index]!;
		const selector = selectors[index]!;
		const suppliedPath = projectPath(selector.path ?? "");
		if (
			(titleOnly.has(page) &&
				(titles.get(exactTitle(page.title))!.length !== 1 ||
					allTitlePrefixes.some((prefix) => page.title.startsWith(prefix)))) ||
			!pageId(page) ||
			ids.get(pageId(page))!.length !== 1 ||
			(suppliedPath && disputed(paths, suppliedPath, page))
		)
			return { state: "ambiguous" };
		const { key } = match.identity;
		const path = projectPath(match.identity.path ?? "");
		if (
			partialTitles.some(
				(prefix) =>
					page.title.startsWith(prefix) ||
					match.identity.title?.startsWith(prefix),
			)
		)
			return { state: "ambiguous" };
		if (
			key &&
			partialKeys.some(
				(prefix) => key.startsWith(prefix) || key === prefix.trimEnd(),
			)
		)
			return { state: "ambiguous" };
		if (
			path &&
			partialPaths.some(({ prefix, title }) => {
				const root = pathRoot();
				const variantsOf = (s: string) => [
					s,
					"./" + s,
					root + s,
					root + "./" + s,
				];
				const variants = variantsOf(path);
				if (
					suppliedPath &&
					suppliedPath !== path &&
					variantsOf(suppliedPath).some((v) => (v + "/").startsWith(prefix))
				)
					return true;
				if (
					variants.some(
						(v) => v.startsWith(prefix) || (v + "/").startsWith(prefix),
					)
				)
					return true;
				if (!variants.some((v) => (v + "./").startsWith(prefix))) return false;
				// A literal dotted project takes precedence over legacy punctuation.
				const dotted = lookup({ title, path: path + "." });
				return (
					dotted.state === "matched" &&
					projectPath(dotted.identity.path ?? "") === path
				);
			})
		)
			return { state: "ambiguous" };
		if (
			(key && disputed(keys, key, page)) ||
			(path && disputed(paths, projectPath(path), page))
		)
			return { state: "ambiguous" };
		return match;
	});
	const unresolvedTitles = new Set(
		pages.flatMap((page, i) =>
			titleOnly.has(page) && checked[i]?.state !== "matched"
				? [exactTitle(page.title)]
				: [],
		),
	);
	return checked.map((match, i): Match<T> => {
		if (match.state !== "matched") return match;
		const page = pages[i]!;
		if (
			unresolvedTitles.has(exactTitle(page.title)) ||
			(match.identity.title && unresolvedTitles.has(match.identity.title))
		)
			return { state: "ambiguous" };
		return match;
	});
}

// Consume the typed fields behind the compatibility registry. Never parse
// presentation labels or use one project's name to attach another's status.
function projectRegistry(value: Record<string, unknown>) {
	const fields = object(value.declared),
		signals = object(value.derived);
	const activity = signals.activity_status;
	const status =
		signals.archived === true
			? "archived"
			: signals.archived !== false
				? ""
				: activity === "stale"
					? "parked"
					: activity === "active" || activity === "recent"
						? activity
						: "";
	const security = object(value.security);
	const positive = (n: unknown) =>
		typeof n === "number" && Number.isSafeInteger(n) && n > 0;
	// Carry positive findings forward even when some providers are unavailable.
	// Missing counts must not imply a clean result.
	const providers = object(security.providers);
	const legacy = security.providers === undefined;
	function count(provider: string, kind: string) {
		return legacy
			? security[provider + "_" + kind]
			: object(object(providers[provider]).counts)[kind];
	}
	const findings = [
		[count("dependabot", "critical"), "critical dependency"],
		[count("dependabot", "high"), "high dependency"],
		[count("code_scanning", "critical"), "critical code"],
		[count("code_scanning", "high"), "high code"],
		[count("secret_scanning", "open"), "open secrets"],
	] as const;
	const reported = findings
		.filter(([n]) => positive(n))
		.map(([n, kind]) => String(n) + " " + kind);
	// The legacy aggregate covers Dependabot only. Keep it separate from
	// other providers and never add the total to its own breakdown.
	if (legacy && positive(security.open_high_critical)) {
		const high = count("dependabot", "high"),
			critical = count("dependabot", "critical");
		if (
			(positive(high) ? Number(high) : 0) +
				(positive(critical) ? Number(critical) : 0) !==
			security.open_high_critical
		)
			reported.push(
				"reported dependency total " +
					String(security.open_high_critical) +
					" high or critical",
			);
	}
	const warning = reported.length
		? "[security: " + reported.join(" / ") + "]"
		: "";
	const notes =
		[text(fields.purpose), text(fields.notes)].filter(Boolean).join(" ") ||
		(Array.isArray(value.warnings) ? text(value.warnings[0]) : "");
	return {
		status,
		tool: text(fields.tool_provenance) || "unknown",
		contextQuality: text(signals.context_quality),
		notes: [warning, notes].filter(Boolean).join(" "),
	};
}

export interface TruthProject {
	registry: ReturnType<typeof projectRegistry>;
	identity: {
		project_key: string;
		invalidKey?: boolean;
		path: string;
		display_name: string;
		repo_full_name: string;
	};
	declared: {
		purpose: string;
		criticality: string;
		notes: string;
		category: string;
	};
	derived: {
		attention_state: string;
		last_meaningful_activity_at: string | null;
		stack: string[];
	};
}

function object(value: unknown): Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

function exactTitle(value: unknown): string {
	return typeof value === "string" && value.trim() ? value : "";
}
function text(value: unknown): string {
	return typeof value === "string" ? value.trim() : "";
}

export function activityDate(
	value: unknown,
	observed = losAngelesToday(),
): string | null {
	if (
		typeof value !== "string" ||
		!/^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?$/.test(
			value,
		) ||
		!Number.isFinite(Date.parse(value))
	)
		return null;
	const day = value.slice(0, 10);
	if (new Date(day).toISOString().slice(0, 10) !== day) return null;
	const localDay = /(?:Z|[+-]\d{2}:\d{2})$/.test(value)
		? losAngelesToday(new Date(value))
		: day;
	return localDay <= observed ? localDay : null;
}

const KNOWN_ATTENTION = new Set([
	"active-product",
	"active-infra",
	"decision-needed",
	"parked",
	"archived",
	"manual-only",
	"experiment",
	"evidence-history",
]);

function parseProject(value: unknown, observed: string): TruthProject {
	const { identity, declared, derived } = object(value);
	const id = object(identity);
	const fields = object(declared);
	const signals = object(derived);
	const attention = text(signals.attention_state);
	return {
		registry: projectRegistry(object(value)),
		identity: {
			project_key: validKey(id.project_key) ? text(id.project_key) : "",
			invalidKey: Object.hasOwn(id, "project_key") && !validKey(id.project_key),
			display_name: exactTitle(id.display_name),
			path: projectPath(typeof id.path === "string" ? id.path : ""),
			repo_full_name: text(id.repo_full_name),
		},
		declared: {
			purpose: text(fields.purpose),
			criticality: text(fields.criticality),
			notes: text(fields.notes),
			category: text(fields.category),
		},
		derived: {
			attention_state: KNOWN_ATTENTION.has(attention) ? attention : "",
			last_meaningful_activity_at: activityDate(
				signals.last_meaningful_activity_at,
				observed,
			),
			stack: Array.isArray(signals.stack)
				? signals.stack.map(text).filter(Boolean)
				: [],
		},
	};
}

function truthIdentity({ identity }: TruthProject): Identity {
	return {
		...(identity.project_key ? { key: identity.project_key } : {}),
		invalidKey: identity.invalidKey ?? false,
		path: identity.path,
		title: identity.display_name,
	};
}

export function indexTruthProjects(
	payload: unknown,
	observed = losAngelesToday(),
	{ allowEmpty = false } = {},
) {
	const { projects } = object(payload);
	if (!Array.isArray(projects) || (!allowEmpty && !projects.length))
		throw new Error("Portfolio truth has no project rows");
	const index = indexIdentities(
		projects.map((row: unknown) => parseProject(row, observed)),
		truthIdentity,
	);
	const coverage = {
		rows: projects.length,
		usable: 0,
		ambiguous: 0,
		unknown: 0,
		unknownActivity: 0,
	};
	for (const row of index.rows) {
		const { state } = index.lookup(truthIdentity(row));
		if (state === "matched") coverage.usable++;
		else coverage[state]++;
		if (!row.derived.last_meaningful_activity_at) coverage.unknownActivity++;
	}
	return { ...index, coverage };
}

export type TruthIndex = ReturnType<typeof indexTruthProjects>;

export function resolveTruthProject(
	index: TruthIndex,
	selector: Identity,
): Match<TruthProject> {
	return index.lookup(selector);
}
