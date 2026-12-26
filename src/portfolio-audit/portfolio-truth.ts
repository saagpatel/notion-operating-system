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

// A partial title may veto possible namesakes, never authorize a match.
function partialTitle(page: DataSourcePageRef): string | undefined {
	for (const cell of Object.values(page.properties)) {
		if (cell?.type !== "title") continue;
		if (!Array.isArray(cell.title)) return "";
		let prefix = "";
		for (const fragment of cell.title) {
			if (typeof fragment?.plain_text !== "string") return prefix;
			prefix += fragment.plain_text;
		}
		if (cell.has_more || cell.title.length >= 25) return prefix;
		if (prefix !== page.title) return "";
	}
	return undefined;
}
export function pageIdentity(page: DataSourcePageRef): Identity | undefined {
	if (partialTitle(page) !== undefined) return undefined;
	function value(name: string) {
		const cell = page.properties[name];
		if (!Object.hasOwn(page.properties, name)) return "";
		if (!cell) return undefined;
		if (
			cell.type !== "rich_text" ||
			cell.has_more ||
			!Array.isArray(cell.rich_text) ||
			cell.rich_text.length >= 25 ||
			cell.rich_text.some((item) => typeof item?.plain_text !== "string")
		)
			return undefined;
		return cell.rich_text.map((item) => item.plain_text).join("");
	}
	const key = value("Project Key"),
		local = value("Local Path");
	if (key === undefined || local === undefined || key !== key.trim())
		return undefined;
	return {
		title: exactTitle(page.title),
		...(key ? { key } : {}),
		...(local ? { path: local } : {}),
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
	// Reserve both selectors even if the other one is stale or unreadable.
	// The set of readable claims is deliberately wider than the set of
	// writable rich-text identities. A formula result may veto, never grant.
	function claims(
		root: unknown,
		prefixes: string[],
		keyColumn: boolean,
	): string[] {
		const pending = [root],
			seen = new Set<unknown>(),
			result: string[] = [];
		while (pending.length) {
			const value = pending.pop();
			if (typeof value === "string") {
				result.push(value);
				continue;
			}
			if (!value || typeof value !== "object" || seen.has(value)) continue;
			seen.add(value);
			if (Array.isArray(value)) {
				for (const item of value) pending.push(item);
				continue;
			}
			const cell = object(value);
			// Missing or unrecognized payloads provide no evidence of emptiness.
			const kind = cell.type;
			if (
				Object.hasOwn(cell, "type") &&
				(typeof kind !== "string" || !kind.trim())
			)
				prefixes.push("");
			if (typeof kind === "string") {
				const payload = cell[kind];
				if (kind === "rollup" || kind === "formula") {
					const value = object(payload);
					const kinds =
						kind === "rollup"
							? ["array", "date", "number"]
							: ["boolean", "date", "number", "string"];
					if (
						typeof value.type !== "string" ||
						!kinds.includes(value.type) ||
						!Object.hasOwn(value, value.type)
					)
						prefixes.push("");
				}
				if (
					kind === "array" &&
					Array.isArray(payload) &&
					payload.some((item) => typeof object(item).type !== "string")
				)
					prefixes.push("");
				if (
					kind === "relation" &&
					Array.isArray(payload) &&
					payload.some(
						(item) =>
							typeof object(item).id !== "string" ||
							!String(object(item).id).trim(),
					)
				)
					prefixes.push("");
				if (
					kind === "unique_id" &&
					(!Number.isSafeInteger(object(payload).number) ||
						(object(payload).prefix != null &&
							typeof object(payload).prefix !== "string"))
				)
					prefixes.push("");
				if (
					kind === "date" &&
					payload !== null &&
					typeof object(payload).start !== "string"
				)
					prefixes.push("");
				if (kind === "number" && payload !== null && !Number.isFinite(payload))
					prefixes.push("");
				if (
					["checkbox", "boolean"].includes(kind) &&
					typeof payload !== "boolean"
				)
					prefixes.push("");
				if (
					[
						"created_time",
						"last_edited_time",
						"string",
						"email",
						"url",
						"phone_number",
					].includes(kind) &&
					payload !== null &&
					typeof payload !== "string"
				)
					prefixes.push("");
				if (
					["select", "status"].includes(kind) &&
					payload !== null &&
					typeof object(payload).name !== "string"
				)
					prefixes.push("");

				const nullable = [
					"select",
					"status",
					"date",
					"number",
					"string",
					"url",
					"email",
					"phone_number",
				];
				const arrays = [
					"rich_text",
					"title",
					"multi_select",
					"relation",
					"people",
					"files",
					"array",
				];
				const objects = [
					"formula",
					"rollup",
					"verification",
					"unique_id",
					"created_by",
					"last_edited_by",
				];
				if (
					!Object.hasOwn(cell, kind) ||
					payload === undefined ||
					(arrays.includes(kind) && !Array.isArray(payload)) ||
					(objects.includes(kind) &&
						(!payload ||
							typeof payload !== "object" ||
							!Object.keys(payload).length)) ||
					(!arrays.includes(kind) &&
						!objects.includes(kind) &&
						!nullable.includes(kind) &&
						![
							"checkbox",
							"boolean",
							"created_time",
							"last_edited_time",
						].includes(kind))
				)
					prefixes.push("");
				if (kind === "verification") {
					const state = object(payload).state;
					if (typeof state === "string" && state) result.push(state);
					else prefixes.push("");
					continue;
				}
			}
			// Formula and rollup values can veto a claim, never grant one.
			if (typeof cell.number === "number" && Number.isFinite(cell.number))
				result.push(
					typeof cell.prefix === "string" && cell.prefix
						? cell.prefix + "-" + String(cell.number)
						: String(cell.number),
				);
			for (const flag of [cell.boolean, cell.checkbox])
				if (typeof flag === "boolean") result.push(String(flag));
			if (typeof cell.start === "string") result.push(cell.start);
			// Inline people, relation and rollup lists can omit additional
			// references. Complete multi-select options are not paginated.
			for (const field of ["people", "relation", "array"]) {
				const list = cell[field];
				if (
					Array.isArray(list) &&
					list.length >= 25 &&
					!(field === "relation" && cell.has_more === false)
				)
					prefixes.push("");
			}
			if (
				cell.type === "unsupported" ||
				cell.unsupported !== undefined ||
				cell.type === "incomplete" ||
				cell.incomplete !== undefined
			)
				prefixes.push("");
			if (
				cell.has_more &&
				!Array.isArray(cell.rich_text) &&
				!Array.isArray(cell.title)
			)
				prefixes.push("");
			for (const key of ["rich_text", "title"]) {
				const fragments = cell[key];
				if (!Array.isArray(fragments)) {
					if (cell.type === key) prefixes.push("");
					continue;
				}
				let prefix = "";
				let partial = Boolean(cell.has_more) || fragments.length >= 25;
				for (const item of fragments) {
					const part = object(item);
					const content =
						typeof part.plain_text === "string"
							? part.plain_text
							: object(part.text).content;
					if (typeof content !== "string") {
						partial = true;
						break;
					}
					prefix += content;
				}
				if (partial) prefixes.push(keyColumn ? prefix.trimStart() : prefix);
				else result.push(prefix);
			}
			// Walk nested containers (including files, people and rollups)
			// without treating schema metadata as displayed selector text.
			for (const [field, nested] of Object.entries(cell)) {
				if (field === "rich_text" || field === "title") continue;
				if (nested && typeof nested === "object") {
					if (
						[
							"people",
							"files",
							"created_by",
							"last_edited_by",
							"select",
							"multi_select",
							"status",
						].includes(field)
					) {
						for (const entry of Array.isArray(nested) ? nested : [nested]) {
							const name = object(entry).name;
							if (typeof name === "string" && name.trim()) result.push(name);
							else prefixes.push("");
						}
					} else pending.push(nested);
				} else if (
					typeof nested === "string" &&
					[
						"name",
						"plain_text",
						"string",
						"url",
						"email",
						"phone_number",
						"end",
						"created_time",
						"last_edited_time",
						"content",
					].includes(field)
				)
					result.push(nested);
			}
			if (typeof cell.id === "string" && !cell.type && !cell.name) {
				result.push(cell.id, cell.id.replaceAll("-", ""));
			}
		}
		return result;
	}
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
		const keyPrefixes: string[] = [],
			pathPrefixes: string[] = [];
		for (const [name, prefixes] of [
			["Project Key", keyPrefixes],
			["Local Path", pathPrefixes],
		] as const) {
			const cell = page.properties[name];
			if (
				Object.hasOwn(page.properties, name) &&
				(!cell ||
					typeof cell !== "object" ||
					typeof cell.type !== "string" ||
					!cell.type.trim())
			)
				prefixes.push("");
		}
		const keyClaims = claims(page.properties["Project Key"], keyPrefixes, true);
		const pathClaims = claims(
			page.properties["Local Path"],
			pathPrefixes,
			false,
		);
		for (const prefix of keyPrefixes) partialKeys.push(prefix);
		const truncated = partialTitle(page);
		if (truncated !== undefined) allTitlePrefixes.push(truncated);
		const title = truncated === undefined ? exactTitle(page.title) : "";
		for (const prefix of pathPrefixes) partialPaths.push({ prefix, title });
		if (
			![...keyClaims, ...pathClaims, ...keyPrefixes, ...pathPrefixes].some(
				(value) => value.trim(),
			)
		) {
			if (truncated !== undefined) partialTitles.push(truncated);
			else titleOnly.add(page);
		}
		for (const key of keyClaims) reserve(keys, key.trim(), page);
		for (const raw of pathClaims) {
			const path = projectPath(raw);
			reserve(paths, path, page);
			if (!path.endsWith(".")) continue;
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

export interface TruthProject {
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
