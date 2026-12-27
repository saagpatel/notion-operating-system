import {
	exclusiveRollupPayload,
	propertyKey,
	incompleteStatus,
	incompleteEnvelope,
	marked,
	markedPayload,
} from "./property-evidence.js";
import { snapshotRevision } from "./snapshot-revision.js";
import { registerProjectPage } from "../portfolio-audit/project-page-proof.js";
import { singleTitle } from "./project-title-schema.js";
import {
	cappedReference,
	inlineSelector,
} from "../portfolio-audit/portfolio-truth.js";
import {
	type IdentityFragment,
	zonedMilliseconds,
	validReference,
	dateTarget,
	normalizedReferenceId,
} from "./identity-fragment.js";
import { isDeepStrictEqual } from "node:util";
import type { Client } from "@notionhq/client";
import { normalizeNotionId } from "../utils/notion-id.js";
import {
	DirectNotionClient,
	PageIdentityReader,
} from "./direct-notion-client.js";
import type {
	ControlTowerBuildSessionRecord,
	ControlTowerProjectRecord,
	LocalPortfolioControlTowerConfig,
} from "./local-portfolio-control-tower.js";

function validSnapshotDate(date: NotionPageProperty["date"]) {
	if (date === null) return true;
	if (!date || typeof date.start !== "string") return false;
	const zone = date.time_zone;
	if (zone != null) {
		if (typeof zone !== "string" || !/^[A-Za-z][A-Za-z0-9_+\/-]*$/.test(zone))
			return false;
		try {
			new Intl.DateTimeFormat("en", { timeZone: zone });
		} catch {
			return false;
		}
	}
	function valid(value: unknown) {
		if (typeof value !== "string") return false;
		if (zone != null) {
			if (typeof zone !== "string" || !snapshotRevision(value + "Z"))
				return false;
			try {
				return Number.isFinite(
					zonedMilliseconds(value.replace(/\.\d+/, ""), zone),
				);
			} catch {
				return false;
			}
		}
		return (
			snapshotRevision(value) ||
			(/^\d{4}-\d{2}-\d{2}$/.test(value) &&
				snapshotRevision(value + "T00:00:00Z"))
		);
	}
	if (!valid(date.start)) return false;
	if (date.end == null) return true;
	if (
		!valid(date.end) ||
		(date.start.length === 10) !== (date.end.length === 10)
	)
		return false;
	if (date.start.length === 10) return date.start <= date.end;
	// Named-zone endpoints share a wall clock. Offset timestamps compare as instants.
	const seconds = (v: string) =>
		Date.parse(v.replace(/\.\d+/, "") + (zone == null ? "" : "Z"));
	const delta = seconds(date.end) - seconds(date.start);
	const fraction = (v: string) =>
		(/\.(\d+)/.exec(v)?.[1] ?? "").replace(/0+$/, "");
	return (
		delta > 0 || (delta === 0 && fraction(date.start) <= fraction(date.end))
	);
}
export interface NotionPageProperty {
	id?: string;
	type: string;
	has_more?: boolean;
	title?: IdentityFragment[];
	rich_text?: IdentityFragment[];
	select?: { id?: string; name?: string | null } | null;
	status?: { id?: string; name?: string | null } | null;
	multi_select?: Array<{ name?: string }>;
	relation?: Array<{ id: string }>;
	people?: Array<{ id?: string }>;
	checkbox?: boolean;
	date?: {
		start?: string | null;
		end?: string | null;
		time_zone?: string | null;
	} | null;
	number?: number | null;
	rollup?: { type: string; number?: number | null; function?: string } | null;
	url?: string | null;
}

export interface DataSourcePageRef {
	titlePartial?: boolean;
	id: string;
	url: string;
	title: string;
	createdTime?: string;
	lastEditedTime?: string;
	properties: Record<string, NotionPageProperty>;
}

interface RelationPropertyItemClient {
	retrievePagePropertyItems(input: {
		pageId: string;
		propertyId: string;
		startCursor?: string;
	}): Promise<{
		relationIds: string[];
		hasMore: boolean;
		nextCursor?: string;
	}>;
}

export interface FetchAllPagesOptions {
	exactProjectIdentity?: boolean;
	projectSchema?: {
		id: string;
		properties: Record<
			string,
			{
				type: string;
				selectionOptions?: Array<{ id: string; name: string }>;
				id?: string;
				relation?: { data_source_id?: string };
				rollup?: {
					relation_property_id?: string;
					rollup_property_id?: string;
					function?: string;
				};
			}
		>;
	};
	retainPartialSelectors?: boolean;
	snapshotOnly?: boolean;
	buildLogId?: string;
	filter?: Record<string, unknown>;
	sorts?: Array<Record<string, unknown>>;
	pageSize?: number;
	maxResults?: number;
}

export async function ensureLocalPortfolioControlTowerSchema(
	sdk: Client,
	config: LocalPortfolioControlTowerConfig,
): Promise<void> {
	await sdk.request({
		path: `data_sources/${config.database.dataSourceId}`,
		method: "patch",
		body: {
			properties: {
				"Operating Queue": {
					select: {
						options: colorize([
							["Shipped", "green"],
							["Needs Review", "red"],
							["Needs Decision", "orange"],
							["Worth Finishing", "blue"],
							["Resume Now", "green"],
							["Cold Storage", "gray"],
							["Watch", "default"],
						]),
					},
				},
				"Next Review Date": { date: {} },
				"Evidence Freshness": {
					select: {
						options: colorize([
							["Fresh", "green"],
							["Aging", "orange"],
							["Stale", "red"],
						]),
					},
				},
			},
		},
	});
}

function projectParent(value: unknown, source: string) {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const parent = value as Record<string, unknown>;
	return (
		Object.keys(parent).every((k) =>
			["type", "data_source_id", "database_id"].includes(k),
		) &&
		(parent.type === undefined || parent.type === "data_source_id") &&
		typeof parent.data_source_id === "string" &&
		!!normalizedReferenceId(source) &&
		normalizedReferenceId(parent.data_source_id) ===
			normalizedReferenceId(source)
	);
}

const pendingTitles = new WeakMap<
	DataSourcePageRef,
	{ kind: "inline" | "complete"; inventory: Readonly<{ size: number }> }
>();
export function consumeProjectPage(page: DataSourcePageRef) {
	const proof = pendingTitles.get(page);
	pendingTitles.delete(page);
	return proof;
}

// Bind even an empty enumeration to its source. Keep the original members
// private so replacing or removing a row cannot mint a live-read receipt.
const snapshotMembers = new WeakSet<DataSourcePageRef>();
const issuedInventories = new WeakMap<
	DataSourcePageRef[],
	{
		observedAt: string;
		source: string;
		buildLogId: string;
		members: DataSourcePageRef[];
	}
>();
export function snapshotPages(
	pages: DataSourcePageRef[],
	source: string,
	buildLogId: string,
) {
	const issued = issuedInventories.get(pages);
	if (
		!issued ||
		issued.source !== normalizeNotionId(source) ||
		issued.buildLogId !== normalizedReferenceId(buildLogId) ||
		issued.members.length !== pages.length ||
		issued.members.some((page, i) => page !== pages[i])
	)
		throw new Error(
			"Snapshot requires an unchanged inventory from the requested source",
		);
	return { pages: issued.members.slice(), observedAt: issued.observedAt };
}
// Entry point for exact portfolio joins. General-purpose fetchAllPages
// calls can project or filter data and cannot establish uniqueness.
export async function fetchProjectInventory(
	client: Client | DirectNotionClient,
	dataSourceId: string,
	titlePropertyName: string,
	projectSchema: NonNullable<FetchAllPagesOptions["projectSchema"]>,
	retainPartialSelectors = false,
	mode?: "snapshot",
	buildLogId?: string,
) {
	const pages = await fetchAllPages(client, dataSourceId, titlePropertyName, {
		exactProjectIdentity: true,
		projectSchema,
		retainPartialSelectors,
		snapshotOnly: mode === "snapshot",
		buildLogId,
	});
	if (mode === "snapshot") {
		for (const page of pages) snapshotMembers.add(page);
		issuedInventories.set(pages, {
			buildLogId: normalizedReferenceId(buildLogId)!,
			source: normalizeNotionId(dataSourceId),
			members: pages.slice(),
			observedAt: new Date().toISOString(),
		});
	}
	return pages;
}

export async function fetchAllPages(
	client: Client | DirectNotionClient,
	dataSourceId: string,
	titlePropertyName: string,
	input: FetchAllPagesOptions = {},
): Promise<DataSourcePageRef[]> {
	const options = structuredClone(input);
	if (
		options.exactProjectIdentity &&
		(options.filter !== undefined || options.maxResults !== undefined)
	)
		throw new Error(
			"Incomplete project inventory: filters and limits are not allowed",
		);
	const schema = options.projectSchema;
	if (
		options.exactProjectIdentity &&
		(!schema ||
			!singleTitle(schema.properties, titlePropertyName) ||
			normalizeNotionId(schema.id) !== normalizeNotionId(dataSourceId) ||
			schema.properties?.[titlePropertyName]?.type !== "title" ||
			typeof schema.properties[titlePropertyName]?.id !== "string" ||
			!schema.properties[titlePropertyName]?.id?.trim())
	)
		throw new Error("Missing or mismatched project schema");
	if (options.exactProjectIdentity && schema) {
		const ids = new Set<string>();
		for (const { id } of Object.values(schema.properties)) {
			if (id === undefined) continue;
			if (
				typeof id !== "string" ||
				!id.trim() ||
				id.trim() !== id ||
				ids.has(propertyKey(id)!)
			)
				throw new Error("Invalid or duplicate project schema property ID");
			ids.add(propertyKey(id)!);
		}
	}
	function uniqueCellId(
		properties: Record<string, unknown> | undefined,
		id: string,
	) {
		return (
			Object.values(properties ?? {}).filter(
				(value) =>
					propertyKey((value as { id?: unknown } | null)?.id) ===
					propertyKey(id),
			).length === 1
		);
	}
	function matchesColumn(
		properties: Record<string, unknown> | undefined,
		name: string,
		cell: NotionPageProperty | undefined,
	) {
		const expected = schema?.properties[name];
		return (
			!!expected &&
			!markedPayload(expected) &&
			expected.type === cell?.type &&
			typeof expected.id === "string" &&
			!!expected.id.trim() &&
			propertyKey(expected.id) === propertyKey(cell?.id) &&
			uniqueCellId(properties, expected.id)
		);
	}
	// The command exports these fields directly or derives queue and freshness
	// from them. Missing columns cannot silently become zero or false.
	if (options.snapshotOnly) {
		if (incompleteEnvelope(schema))
			throw new Error("Incomplete project schema");
		if (markedPayload(schema?.properties[titlePropertyName]))
			throw new Error("Incomplete snapshot identity column");
		for (const [name, type] of Object.entries(snapshotColumns)) {
			const column = schema?.properties[name];
			if (
				!column?.id ||
				(type === "select" && !Array.isArray(column.selectionOptions)) ||
				markedPayload(column) ||
				(column.type !== type &&
					!(type === "select" && column.type === "status"))
			)
				throw new Error("Missing snapshot column: " + name);
		}
		const target = normalizedReferenceId(
			schema?.properties["Build Sessions"]?.relation?.data_source_id,
		);
		if (
			!target ||
			target !== normalizedReferenceId(options.buildLogId) ||
			target === normalizedReferenceId(dataSourceId)
		)
			throw new Error("Unverified snapshot build log target");
		const config = schema?.properties["Build Session Count"]?.rollup;
		if (
			marked(config) ||
			config?.function !== "count" ||
			typeof config.rollup_property_id !== "string" ||
			!config.rollup_property_id.trim() ||
			!config.relation_property_id ||
			propertyKey(config.relation_property_id) !==
				propertyKey(schema?.properties["Build Sessions"]?.id)
		)
			throw new Error("Unverified snapshot count relation");
	}
	function sessionIds(fields: Record<string, NotionPageProperty>) {
		const sessions = fields["Build Sessions"];
		if (!Array.isArray(sessions?.relation))
			throw new Error("Unverified snapshot count relation");
		const ids = sessions?.relation?.map((r) => normalizedReferenceId(r?.id));
		if (!(
			sessions?.type === "relation" &&
			!markedPayload(sessions) &&
			matchesColumn(fields, "Build Sessions", sessions) &&
			typeof sessions.has_more === "boolean" &&
			Array.isArray(ids) &&
			ids.length <= 25 &&
			!(sessions.has_more && ids.length !== 25) &&
			ids.every(Boolean) &&
			sessions.relation!.every(
				(r) => !("incomplete" in r) && !("unsupported" in r),
			) &&
			new Set(ids).size === ids.length &&
			!("unsupported" in sessions) &&
			!("incomplete" in sessions)
		))
			throw new Error("Unverified snapshot count relation");
		return (ids as string[]).sort();
	}
	function verifySnapshotFields(input: unknown) {
		if (!options.snapshotOnly) return;
		const bag = input as Record<string, NotionPageProperty> | undefined;
		for (const name of [titlePropertyName, ...Object.keys(snapshotColumns)]) {
			const cell = bag?.[name];
			if (
				cell &&
				Object.keys(cell).some(
					(key) =>
						![
							"id",
							"type",
							"has_more",
							"request_status",
							cell.type,
							"unsupported",
							"incomplete",
						].includes(key),
				)
			)
				throw new Error("Unverified snapshot field: " + name);
		}
		if (markedPayload(bag?.[titlePropertyName]))
			throw new Error("Invalid inline snapshot identity field");
		// Auxiliary research, skill and tool counts do not enter snapshot signals.
		{
			const name = "Build Session Count";
			const cell = bag?.[name];
			const result = cell?.rollup;
			if (
				!cell ||
				incompleteEnvelope(cell) ||
				cell.type !== "rollup" ||
				!matchesColumn(bag, name, cell) ||
				(cell.has_more !== undefined && cell.has_more !== false) ||
				"incomplete" in cell ||
				"unsupported" in cell ||
				result?.function !== "count" ||
				incompleteStatus(result) ||
				!exclusiveRollupPayload(result) ||
				"unsupported" in result ||
				(!(result.type === "incomplete" && !("number" in result)) &&
					(result.type !== "number" ||
						"incomplete" in result ||
						typeof result.number !== "number" ||
						!Number.isSafeInteger(result.number) ||
						result.number < 0))
			)
				throw new Error("Unverified snapshot count: " + name);
		}
		// Bind fields used directly by export or by derived queue and freshness.
		for (const name of [
			"Biggest Blocker",
			"Current State",
			"Portfolio Call",
			"Category",
			"Ship Readiness",
			"Needs Review",
			"Last Active",
			"Last Build Session Date",
			"Runs Locally",
			"Setup Friction",
		]) {
			const column = schema?.properties[name];
			if (!column && (!bag || !Object.hasOwn(bag, name))) continue;
			const cell = bag?.[name];
			const fail = () => new Error("Unverified snapshot field: " + name);
			if (
				markedPayload(cell) ||
				!cell ||
				!matchesColumn(bag, name, cell) ||
				"unsupported" in cell ||
				"incomplete" in cell ||
				(cell.has_more !== undefined &&
					cell.has_more !== false &&
					!(name === "Biggest Blocker" && cell.has_more === true))
			)
				throw fail();
			if (name === "Biggest Blocker") {
				let refs = 0;
				if (
					cell.type !== "rich_text" ||
					!Array.isArray(cell.rich_text) ||
					cell.rich_text.some(
						(item) =>
							!validReference(item, cappedReference(item) && ++refs > 25),
					)
				)
					throw fail();
			} else if (name === "Needs Review") {
				if (cell.type !== "checkbox" || typeof cell.checkbox !== "boolean")
					throw fail();
			} else if (name === "Last Active" || name === "Last Build Session Date") {
				if (cell.type !== "date" || !validSnapshotDate(cell.date)) throw fail();
			} else {
				if (cell.type !== "select" && cell.type !== "status") throw fail();
				const selected = cell[cell.type];
				const choices = schema?.properties[name]?.selectionOptions;
				if (
					(cell.type === "select" ? "status" : "select") in cell ||
					!Array.isArray(choices) ||
					(selected !== null &&
						(typeof selected?.id !== "string" ||
							!selected.id.trim() ||
							typeof selected.name !== "string" ||
							!selected.name.trim() ||
							!choices.some(
								(choice) =>
									choice.id === selected.id && choice.name === selected.name,
							)))
				)
					throw fail();
			}
		}
	}
	const reader = () =>
		client instanceof DirectNotionClient
			? client
			: new PageIdentityReader({
					requestJson<T extends object>(route: string) {
						const [path, params] = route.slice(1).split("?");
						return client.request<T>({
							method: "get",
							path: path!,
							query: Object.fromEntries(new URLSearchParams(params)),
						});
					},
				});
	const titles = new WeakMap<DataSourcePageRef, unknown>();
	let initialSchema: unknown;
	function schemaEvidence(
		value: NonNullable<FetchAllPagesOptions["projectSchema"]>,
	) {
		const properties = Object.fromEntries(
			Object.entries(value.properties).map(([name, column]) => [
				name,
				{
					id: propertyKey(column.id),
					type: column.type,
					selectionOptions: column.selectionOptions,
					relation: normalizedReferenceId(column.relation?.data_source_id),
					rollup: propertyKey(column.rollup?.relation_property_id),
					rolledUp: propertyKey(column.rollup?.rollup_property_id),
					operation: column.rollup?.function,
					warning: markedPayload(column),
				},
			]),
		);
		return { source: normalizedReferenceId(value.id), properties };
	}
	async function checkSchema() {
		if (!options.snapshotOnly) return;
		if (!(client instanceof DirectNotionClient))
			throw new Error("Snapshot needs a direct schema reader");
		const current = await client.retrieveDataSource(dataSourceId);
		if (
			!schema ||
			incompleteEnvelope(current) ||
			(current.titlePropertyName !== undefined &&
				current.titlePropertyName !== titlePropertyName) ||
			!isDeepStrictEqual(schemaEvidence(schema), schemaEvidence(current)) ||
			(initialSchema !== undefined &&
				!isDeepStrictEqual(initialSchema, schemaEvidence(current)))
		)
			throw new Error("Project schema changed during snapshot");
		initialSchema = structuredClone(schemaEvidence(current));
	}
	await checkSchema();
	const first = await enumerate();
	if (!options.exactProjectIdentity || !first.multiple) {
		await checkSchema();
		return first.pages;
	}
	const second = await enumerate();
	await checkSchema();
	function evidence(page: DataSourcePageRef) {
		return {
			title: page.title,
			fragments: titles.get(page),
			exported: options.snapshotOnly ? snapshotInputs(page) : undefined,
			dates: options.snapshotOnly ? snapshotValues(page.properties) : undefined,
			key: selectorEvidence(page, "Project Key"),
			path: selectorEvidence(page, "Local Path"),
			edited: page.lastEditedTime,
		};
	}
	// JSON response values plus optional undefined fields in the projection.
	// Tag containers so user arrays cannot impersonate an object's entry list.
	function canonical(value: unknown): unknown {
		if (value === undefined) return ["undefined"];
		if (Object.is(value, -0)) return ["-0"];
		if (typeof value === "number" && !Number.isFinite(value))
			throw new Error("Invalid numeric inventory value");
		if (Array.isArray(value)) return ["array", value.map(canonical)];
		if (value && typeof value === "object") {
			if (
				Object.getPrototypeOf(value) !== Object.prototype &&
				Object.getPrototypeOf(value) !== null
			)
				throw new Error("Invalid inventory value");
			return [
				"object",
				Object.keys(value)
					.sort()
					.map((k) => [k, canonical((value as Record<string, unknown>)[k])]),
			];
		}
		return value;
	}
	function consistent() {
		if (first.pages.length !== second.pages.length) return false;
		const identified = new Map(
			first.pages.filter((p) => p.id).map((p) => [p.id, evidence(p)]),
		);
		const anonymous = new Map<string, number>();
		for (const page of first.pages) {
			if (page.id) continue;
			const key = JSON.stringify(canonical(evidence(page)));
			anonymous.set(key, (anonymous.get(key) ?? 0) + 1);
		}
		for (const page of second.pages) {
			const current = evidence(page);
			if (page.id) {
				if (!isDeepStrictEqual(identified.get(page.id), current)) return false;
				identified.delete(page.id);
			} else {
				const key = JSON.stringify(canonical(current));
				const count = anonymous.get(key);
				if (!count) return false;
				if (count === 1) anonymous.delete(key);
				else anonymous.set(key, count - 1);
			}
		}
		return identified.size === 0 && anonymous.size === 0;
	}
	if (!consistent())
		throw new Error("Project inventory changed during pagination");
	return second.pages;
	async function enumerate() {
		let hydrated = false;
		const completed = new Map<number, NotionPageProperty>();
		const pages: DataSourcePageRef[] = [];
		const columns = new Set(Object.keys(schema?.properties ?? {}));
		const seenPageIds = new Set<string>();
		const seenCursors = new Set<string>();
		let nextCursor: string | undefined;
		const pageSize = Math.max(
			1,
			Math.min(100, options.pageSize ?? options.maxResults ?? 100),
		);

		while (true) {
			const response =
				client instanceof DirectNotionClient
					? await client.queryDataSourcePages({
							dataSourceId,
							pageSize,
							startCursor: nextCursor,
							filter: options.filter,
							sorts: options.sorts,
						})
					: ((await client.request({
							path: `data_sources/${dataSourceId}/query`,
							method: "post",
							body: {
								page_size: pageSize,
								start_cursor: nextCursor,
								filter: options.filter,
								sorts: options.sorts,
							},
						})) as {
							results?: Array<{
								id: string;
								url: string;
								created_time?: string;
								last_edited_time?: string;
								in_trash?: boolean;
								archived?: boolean;
								properties?: Record<string, NotionPageProperty>;
							}>;
							request_status?: {
								type?: string;
								incomplete_reason?: string | null;
							};
							has_more?: boolean;
							next_cursor?: string | null;
						});

			if (options.exactProjectIdentity) {
				if (
					incompleteEnvelope(response) ||
					!Array.isArray(response.results) ||
					typeof response.has_more !== "boolean"
				)
					throw new Error("Incomplete project inventory");
				const cursor = response.next_cursor;
				if (response.has_more) {
					if (
						typeof cursor !== "string" ||
						!cursor.trim() ||
						seenCursors.has(cursor)
					)
						throw new Error("Incomplete project pagination");
					seenCursors.add(cursor);
				} else if (cursor != null)
					throw new Error("Inconsistent project pagination");
			}
			for (const raw of response.results ?? []) {
				if (options.exactProjectIdentity && incompleteEnvelope(raw))
					throw new Error("Incomplete project inventory member");
				if (
					options.exactProjectIdentity &&
					raw.id != null &&
					typeof raw.id !== "string"
				)
					throw new Error("Invalid project page id");
				const anonymousRow = options.exactProjectIdentity && !raw.id?.trim();
				// Artwork is not exported. Compare all anonymous database properties
				// and retain unsupported selectors verbatim, even if only a link changes.
				const rawCells = (bag: unknown) => {
					const properties = bag as
						Record<string, NotionPageProperty> | undefined;
					return (["Project Key", "Local Path"] as const).map((name) => {
						const cell = properties?.[name];
						// Complete schema-bound selectors already have validated fragment evidence.
						// Keep every other payload verbatim, including a mismatched property ID.
						if (
							!anonymousRow &&
							properties &&
							matchesColumn(properties, name, cell) &&
							inlineSelector({ properties }, name).complete
						)
							return { validated: selectorEvidence({ properties }, name) };
						return { raw: cell };
					});
				};
				const originalSelectors = options.snapshotOnly
					? structuredClone(rawCells(raw.properties))
					: undefined;
				const original =
					options.snapshotOnly && anonymousRow
						? structuredClone({
								...Object.fromEntries(
									Object.entries(raw).filter(
										([key]) => key !== "cover" && key !== "icon",
									),
								),
							})
						: undefined;
				const page = options.exactProjectIdentity
					? structuredClone(raw)
					: { ...raw };
				if (options.exactProjectIdentity) {
					if (anonymousRow) {
						if (!options.snapshotOnly)
							throw new Error("Missing project page id");
						page.id = "";
					} else {
						const id = normalizedReferenceId(page.id);
						if (!id || seenPageIds.has(id))
							throw new Error("Missing or repeated project page id");
						seenPageIds.add(id);
					}
					for (const name of ["Local Path", "Project Key"])
						if (page.properties && Object.hasOwn(page.properties, name))
							columns.add(name);
				}
				if (options.exactProjectIdentity) {
					if (
						page.in_trash !== undefined &&
						page.archived !== undefined &&
						page.in_trash !== page.archived
					)
						throw new Error("Conflicting project lifecycle flags");
					const parent = (raw as { parent?: unknown }).parent;
					if (parent !== undefined && !projectParent(parent, dataSourceId))
						throw new Error("Wrong project parent");
					if (page.archived === undefined && page.in_trash === undefined)
						throw new Error("Missing project lifecycle flag");
					for (const flag of ["in_trash", "archived"] as const)
						if (Object.hasOwn(page, flag) && typeof page[flag] !== "boolean")
							throw new Error("Invalid project lifecycle flag");
				}
				if (page.in_trash || page.archived) {
					continue;
				}
				if (
					options.exactProjectIdentity &&
					(raw as { parent?: unknown }).parent === undefined
				)
					throw new Error("Missing project parent");
				verifySnapshotFields(page.properties);
				let title = (
					page.properties as Record<string, NotionPageProperty> | undefined
				)?.[titlePropertyName];
				if (
					options.exactProjectIdentity &&
					(!singleTitle(page.properties, titlePropertyName) ||
						!matchesColumn(page.properties, titlePropertyName, title)) &&
					title?.type === "title"
				)
					throw new Error("Project title schema mismatch");
				const preview = options.exactProjectIdentity
					? titleEvidence(title)
					: undefined;
				let verified: unknown;
				let hydratedCell = false;
				// A missing ID or revision cannot bind hydrated fragments to this read.
				// Retain the validated inline claim for conflict detection only.
				const previewOnly =
					options.snapshotOnly &&
					(!page.id || !snapshotRevision(page.last_edited_time)) &&
					(title?.has_more || (title?.title?.length ?? 0) >= 25);

				const blocker = options.snapshotOnly
					? (page.properties as DataSourcePageRef["properties"])[
							"Biggest Blocker"
						]
					: undefined;
				const fields = page.properties as DataSourcePageRef["properties"];
				const rollup = options.snapshotOnly
					? fields["Build Session Count"]
					: undefined;
				const sessions = options.snapshotOnly
					? fields["Build Sessions"]
					: undefined;
				const ids = options.snapshotOnly ? sessionIds(fields) : undefined;
				if (
					options.snapshotOnly &&
					page.url !== undefined &&
					typeof page.url !== "string"
				)
					throw new Error("Invalid snapshot page URL");
				if (
					rollup &&
					rollup.rollup?.type === "number" &&
					(!ids ||
						typeof rollup.rollup.number !== "number" ||
						(sessions?.has_more
							? rollup.rollup.number < ids.length
							: rollup.rollup.number !== ids.length))
				)
					throw new Error("Contradictory snapshot count");
				const needsCount =
					rollup &&
					(sessions?.has_more || ids?.length !== rollup.rollup?.number);
				if (
					needsCount &&
					(!page.id || !snapshotRevision(page.last_edited_time))
				)
					throw new Error("Unverified snapshot count revision");
				const needsBlocker =
					blocker &&
					(blocker.has_more ||
						blocker.rich_text!.filter(cappedReference).length >= 25);
				if (
					needsBlocker &&
					(!page.id || !snapshotRevision(page.last_edited_time))
				)
					throw new Error("Unverified snapshot blocker revision");
				const needsTitle = title?.has_more || (title?.title?.length ?? 0) >= 25;
				let fullSessions: string[] | undefined;
				let fullBlocker: IdentityFragment[] | undefined;
				if (
					options.exactProjectIdentity &&
					!previewOnly &&
					title?.type === "title" &&
					title.id &&
					Array.isArray(title.title) &&
					(needsTitle || needsBlocker || needsCount)
				) {
					hydrated = true;
					hydratedCell = needsTitle;
					const client = reader();
					const aggregate = needsCount
						? await client.retrieveRollupCount(
								page.id,
								rollup.id!,
								schema?.properties["Build Session Count"]?.rollup
									?.rollup_property_id,
							)
						: undefined;
					if (
						needsCount &&
						(aggregate === undefined ||
							!Number.isSafeInteger(aggregate) ||
							// Only the capped preview can understate the final count.
							(rollup.rollup?.type === "number" &&
								rollup.rollup.number !== ids?.length &&
								rollup.rollup.number !== aggregate) ||
							!ids ||
							(sessions?.has_more
								? aggregate <= ids.length
								: aggregate !== ids.length))
					)
						throw new Error("Contradictory snapshot count");
					if (sessions?.has_more) {
						fullSessions = await client.retrieveSessionIds(
							page.id,
							sessions.id!,
						);
						const members = new Set(fullSessions);
						if (
							members.size !== aggregate ||
							!ids?.every((id) => id && members.has(id))
						)
							throw new Error("Session relation contradicts count");
					}
					const complete = needsTitle
						? await client.retrieveFullTitle(page.id, title.id)
						: undefined;
					if (needsBlocker) {
						fullBlocker = await client.retrieveRichTextIdentity(
							page.id,
							blocker.id!,
						);
						if (
							blocker.has_more &&
							fullBlocker.length <= blocker.rich_text!.length
						)
							throw new Error("Unverified snapshot blocker length");
						if (!fullBlocker.every((item) => validReference(item)))
							throw new Error("Unverified snapshot blocker reference");
						if (
							alignPreview(blocker.rich_text!, fullBlocker, blocker.has_more)
								.length !== blocker.rich_text!.length
						)
							throw new Error("Unverified snapshot blocker preview");
					}
					const refreshed = await client.retrievePageState(page.id);
					if (options.snapshotOnly && incompleteEnvelope(refreshed))
						throw new Error("Incomplete project refresh");
					verifySnapshotFields(refreshed.properties);
					if (options.snapshotOnly) {
						if (
							refreshed.url !== undefined &&
							typeof refreshed.url !== "string"
						)
							throw new Error("Invalid refreshed page URL");
						const current = refreshed.properties as Record<
							string,
							NotionPageProperty
						>;
						const currentIds = sessionIds(current);
						const members = new Set(fullSessions ?? ids);
						if (
							sessions?.has_more !== current["Build Sessions"]?.has_more ||
							!currentIds.every((id) => members.has(id)) ||
							(!sessions?.has_more && currentIds.length !== members.size)
						)
							throw new Error("Project changed during session hydration");
					}
					if (
						options.snapshotOnly &&
						!isDeepStrictEqual(
							blockerEvidence(blocker),
							blockerEvidence(
								refreshed.properties["Biggest Blocker"] as NotionPageProperty,
							),
						)
					)
						throw new Error("Project changed during blocker hydration");
					const projected = (properties: unknown) =>
						snapshotInputs({
							id: page.id,
							url: "",
							title: "",
							properties: (properties ?? {}) as DataSourcePageRef["properties"],
						});
					if (
						options.snapshotOnly &&
						((page.url ?? "") !== (refreshed.url ?? "") ||
							!isDeepStrictEqual(
								snapshotValues(page.properties),
								snapshotValues(refreshed.properties),
							) ||
							!isDeepStrictEqual(
								countEvidence(rollup),
								countEvidence(refreshed.properties["Build Session Count"]),
							) ||
							!isDeepStrictEqual(
								projected(page.properties),
								projected(refreshed.properties),
							))
					)
						throw new Error("Project changed during title hydration");
					if (
						(options.snapshotOnly &&
							!isDeepStrictEqual(
								originalSelectors,
								rawCells(refreshed.properties),
							)) ||
						!singleTitle(refreshed.properties, titlePropertyName) ||
						!uniqueCellId(refreshed.properties, title.id) ||
						(["Local Path", "Project Key"] as const).some((name) => {
							const id = schema?.properties[name]?.id;
							return (
								id &&
								uniqueCellId(refreshed.properties, id) !==
									uniqueCellId(page.properties, id)
							);
						}) ||
						!normalizedReferenceId(refreshed.id) ||
						(refreshed.rawParent !== undefined &&
							!projectParent(refreshed.rawParent, dataSourceId)) ||
						!normalizedReferenceId(refreshed.parentDataSourceId) ||
						normalizedReferenceId(refreshed.parentDataSourceId) !==
							normalizedReferenceId(dataSourceId) ||
						(refreshed.parentType !== undefined &&
							refreshed.parentType !== "data_source_id") ||
						(refreshed.inTrash === undefined &&
							refreshed.archived === undefined) ||
						(refreshed.inTrash !== undefined && refreshed.inTrash !== false) ||
						(refreshed.archived !== undefined &&
							refreshed.archived !== false) ||
						!page.last_edited_time ||
						refreshed.lastEditedTime !== page.last_edited_time ||
						normalizedReferenceId(refreshed.id) !==
							normalizedReferenceId(page.id) ||
						!isDeepStrictEqual(
							titleEvidence(refreshed.properties[titlePropertyName]),
							titleEvidence(title),
						) ||
						(["Project Key", "Local Path"] as const).some(
							(name) =>
								!isDeepStrictEqual(
									selectorEvidence(
										{
											properties: refreshed.properties as Record<
												string,
												NotionPageProperty
											>,
										},
										name,
									),
									selectorEvidence(
										{
											properties: page.properties as Record<
												string,
												NotionPageProperty
											>,
										},
										name,
									),
								),
						)
					)
						throw new Error("Project changed during title hydration");
					if (aggregate !== undefined)
						page.properties = {
							...page.properties,
							"Build Session Count": {
								...rollup!,
								rollup: {
									type: "number",
									function: "count",
									number: aggregate,
								},
							},
						};
					if (fullBlocker)
						page.properties = {
							...page.properties,
							"Biggest Blocker": {
								...blocker!,
								rich_text: fullBlocker,
								has_more: false,
							},
						};
					if (complete) {
						if (title.has_more && complete.length <= title.title.length)
							throw new Error("Incomplete project title hydration");
						verified = verifiedTitle(complete);
						const visible = alignPreview(title.title, complete, title.has_more);
						if (visible.length !== title.title.length)
							throw new Error("Inconsistent project title length");
						title = {
							...title,
							has_more: false,
							title: complete,
						};

						page.properties = {
							...page.properties,
							[titlePropertyName]: title,
						};
					}
				}
				if (
					options.exactProjectIdentity &&
					((!options.snapshotOnly && !page.id?.trim()) ||
						title?.type !== "title" ||
						(!previewOnly && title.has_more) ||
						!Array.isArray(title.title) ||
						(!previewOnly && !verified && title.title.length >= 25) ||
						(!options.retainPartialSelectors &&
							(["Local Path", "Project Key"] as const).some(
								(name) =>
									!inlineSelector(
										{
											properties: page.properties as Record<
												string,
												NotionPageProperty
											>,
										},
										name,
									).complete,
							)) ||
						title.title.some((item) => typeof item?.plain_text !== "string"))
				)
					throw new Error("Unreadable project identity");
				if (options.exactProjectIdentity)
					for (const name of ["Local Path", "Project Key"] as const)
						selectorEvidence(
							{
								properties: page.properties as Record<
									string,
									NotionPageProperty
								>,
							},
							name,
						);
				if (options.exactProjectIdentity && !verified && !previewOnly)
					verified = verifiedTitle(title!.title!);
				pages.push({
					...(previewOnly ? { titlePartial: true } : {}),
					id:
						options.snapshotOnly && !page.id ? "" : normalizeNotionId(page.id),
					url: options.snapshotOnly ? (page.url ?? "") : page.url,
					createdTime: page.created_time,
					lastEditedTime:
						options.snapshotOnly && !snapshotRevision(page.last_edited_time)
							? undefined
							: page.last_edited_time,
					title: options.exactProjectIdentity
						? (title?.title?.map((item) => item.plain_text).join("") ?? "")
						: titleFromProperty(title),
					properties: (page.properties ?? {}) as Record<
						string,
						NotionPageProperty
					>,
				});
				if (options.exactProjectIdentity && title && hydratedCell)
					completed.set(pages.length - 1, title);
				if (options.exactProjectIdentity)
					titles.set(pages[pages.length - 1]!, [
						original,
						originalSelectors,
						fullSessions?.slice().sort() ?? ids,
						countEvidence(rollup),
						blockerEvidence(blocker),
						fullBlocker && verifiedTitle(fullBlocker),
						options.snapshotOnly
							? [
									Object.hasOwn(raw, "last_edited_time"),
									structuredClone(raw.last_edited_time),
								]
							: undefined,
						preview,
						verified,
						...(["Project Key", "Local Path"] as const).map((name) => [
							Object.hasOwn(page.properties!, name),
							selectorEvidence(pages[pages.length - 1]!, name),
						]),
					]);
				if (
					!options.exactProjectIdentity &&
					options.maxResults !== undefined &&
					pages.length >= options.maxResults
				) {
					return { pages: pages.slice(0, options.maxResults), multiple: false };
				}
			}

			if (!response.has_more || !response.next_cursor) {
				break;
			}
			nextCursor = response.next_cursor;
		}

		if (options.exactProjectIdentity) {
			for (const page of pages) {
				const original = { ...page.properties };
				for (const name of ["Local Path", "Project Key"] as const) {
					if (!columns.has(name)) continue;
					if (Object.hasOwn(page.properties, name)) {
						if (
							Object.hasOwn(schema!.properties, name) &&
							matchesColumn(original, name, original[name])
						)
							continue;
						if (!options.retainPartialSelectors)
							throw new Error("Project selector schema mismatch");
					}
					if (!options.retainPartialSelectors)
						throw new Error("Missing project selector cell");
					page.properties[name] = { type: "missing" };
				}
			}
		}
		const inventory = Object.freeze({ size: pages.length });
		if (options.exactProjectIdentity)
			for (const [index, page] of pages.entries()) {
				pendingTitles.set(page, {
					inventory,
					kind: completed.has(index) ? "complete" : "inline",
				});
				await registerProjectPage(page);
			}
		return { pages, multiple: hydrated || seenCursors.size > 0 };
	}
}
export async function hydrateCompleteRelationProperties(
	client: RelationPropertyItemClient,
	pages: DataSourcePageRef[],
): Promise<DataSourcePageRef[]> {
	return Promise.all(
		pages.map(async (page) => {
			const properties = { ...page.properties };
			for (const [propertyName, property] of Object.entries(properties)) {
				if (property.type !== "relation" || property.has_more !== true) {
					continue;
				}
				if (!property.id) {
					throw new Error(
						`Incomplete relation ${page.id}:${propertyName} has no provider property id`,
					);
				}
				const relationIds: string[] = [];
				const seenCursors = new Set<string>();
				let nextCursor: string | undefined;
				while (true) {
					const response = await client.retrievePagePropertyItems({
						pageId: page.id,
						propertyId: property.id,
						startCursor: nextCursor,
					});
					relationIds.push(...response.relationIds);
					if (!response.hasMore) {
						break;
					}
					if (!response.nextCursor || seenCursors.has(response.nextCursor)) {
						throw new Error(
							`Incomplete relation ${page.id}:${propertyName} returned an invalid provider cursor`,
						);
					}
					seenCursors.add(response.nextCursor);
					nextCursor = response.nextCursor;
				}
				properties[propertyName] = {
					...property,
					relation: [...new Set(relationIds)].map((id) => ({
						id: normalizeNotionId(id),
					})),
					has_more: false,
				};
			}
			return { ...page, properties };
		}),
	);
}

function countEvidence(value: unknown) {
	const cell = value as NotionPageProperty | undefined;
	return cell && { ...cell, id: propertyKey(cell.id) };
}
function snapshotValues(properties: unknown) {
	const fields = properties as Record<string, NotionPageProperty>;
	return Object.entries(snapshotColumns)
		.filter(([, type]) => type === "date" || type === "select")
		.map(([name]) => {
			const cell = fields[name];
			return cell?.date ?? cell?.select ?? cell?.status ?? null;
		});
}
const snapshotColumns = {
	"Build Session Count": "rollup",
	"Build Sessions": "relation",
	"Needs Review": "checkbox",
	"Current State": "select",
	"Portfolio Call": "select",
	Category: "select",
	"Ship Readiness": "select",
	"Runs Locally": "select",
	"Setup Friction": "select",
	"Last Active": "date",
	"Last Build Session Date": "date",
	"Biggest Blocker": "rich_text",
};
export function snapshotRecord(page: DataSourcePageRef) {
	if (!snapshotMembers.has(page)) throw new Error("Unverified snapshot page");
	return snapshotInputs(page);
}
function snapshotInputs(page: DataSourcePageRef) {
	return {
		id: page.id,
		url: page.url,
		title: page.title,
		titleComplete: !page.titlePartial,
		currentState: selectValue(page.properties["Current State"]),
		portfolioCall: selectValue(page.properties["Portfolio Call"]),
		needsReview: checkboxValue(page.properties["Needs Review"]),
		biggestBlocker: textValue(page.properties["Biggest Blocker"]),
		lastActive: dateValue(page.properties["Last Active"]),
		lastBuildSessionDate: dateValue(page.properties["Last Build Session Date"]),
		buildSessionCount: rollupCountValue(page.properties["Build Session Count"]),
		setupFriction: selectValue(page.properties["Setup Friction"]),
		runsLocally: selectValue(page.properties["Runs Locally"]),
		shipReadiness: selectValue(page.properties["Ship Readiness"]),
		category: selectValue(page.properties.Category),
	};
}
export function toControlTowerProjectRecord(
	page: DataSourcePageRef,
): ControlTowerProjectRecord {
	return {
		id: page.id,
		url: page.url,
		title: page.title,
		currentState: selectValue(page.properties["Current State"]),
		portfolioCall: selectValue(page.properties["Portfolio Call"]),
		needsReview: checkboxValue(page.properties["Needs Review"]),
		nextMove: textValue(page.properties["Next Move"]),
		biggestBlocker: textValue(page.properties["Biggest Blocker"]),
		lastActive: dateValue(page.properties["Last Active"]),
		lastBuildSessionDate: dateValue(page.properties["Last Build Session Date"]),
		buildSessionCount: rollupCountValue(page.properties["Build Session Count"]),
		relatedResearchCount: rollupCountValue(
			page.properties["Related Research Count"],
		),
		supportingSkillsCount: rollupCountValue(
			page.properties["Supporting Skills Count"],
		),
		linkedToolCount: rollupCountValue(page.properties["Linked Tool Count"]),
		setupFriction: selectValue(page.properties["Setup Friction"]),
		runsLocally: selectValue(page.properties["Runs Locally"]),
		buildMaturity: selectValue(page.properties["Build Maturity"]),
		shipReadiness: selectValue(page.properties["Ship Readiness"]),
		effortToDemo: selectValue(page.properties["Effort to Demo"]),
		effortToShip: selectValue(page.properties["Effort to Ship"]),
		oneLinePitch: textValue(page.properties["One-Line Pitch"]),
		valueOutcome: textValue(page.properties["Value / Outcome"]),
		monetizationValue: textValue(
			page.properties["Monetization / Strategic Value"],
		),
		evidenceConfidence: selectValue(page.properties["Evidence Confidence"]),
		docsQuality: selectValue(page.properties["Docs Quality"]),
		testPosture: selectValue(page.properties["Test Posture"]),
		category: selectValue(page.properties.Category),
		operatingQueue: selectValue(
			page.properties["Operating Queue"],
		) as ControlTowerProjectRecord["operatingQueue"],
		nextReviewDate: dateValue(page.properties["Next Review Date"]),
		evidenceFreshness: selectValue(
			page.properties["Evidence Freshness"],
		) as ControlTowerProjectRecord["evidenceFreshness"],
		openPrCount: optionalNumberValue(page.properties["Open PR Count"]),
	};
}

export function toBuildSessionRecord(
	page: DataSourcePageRef,
): ControlTowerBuildSessionRecord {
	return {
		id: page.id,
		url: page.url,
		title: page.title,
		sessionDate: dateValue(page.properties["Session Date"]),
		outcome: selectValue(page.properties.Outcome),
		localProjectIds: relationIds(page.properties["Local Project"]),
	};
}

export async function upsertPageByTitle(options: {
	api: DirectNotionClient;
	dataSourceId: string;
	titlePropertyName: string;
	title: string;
	properties: Record<string, unknown>;
	markdown: string;
}): Promise<{ id: string; url: string; existed: boolean }> {
	const existing = await options.api.searchPage({
		dataSourceId: options.dataSourceId,
		exactTitle: options.title,
		titleProperty: options.titlePropertyName,
	});

	if (existing) {
		await options.api.updatePageProperties({
			pageId: existing.id,
			properties: options.properties,
		});
		await options.api.patchPageMarkdown({
			pageId: existing.id,
			command: "replace_content",
			newMarkdown: options.markdown,
		});
		return {
			id: existing.id,
			url: existing.url,
			existed: true,
		};
	}

	const titleProperty =
		options.properties[options.titlePropertyName] ?? titleValue(options.title);
	const created = await options.api.createPageWithMarkdown({
		parent: {
			data_source_id: options.dataSourceId,
		},
		properties: {
			[options.titlePropertyName]: titleProperty,
		},
		markdown: options.markdown,
	});
	const nonTitleProperties = Object.fromEntries(
		Object.entries(options.properties).filter(
			([name]) => name !== options.titlePropertyName,
		),
	);
	if (Object.keys(nonTitleProperties).length > 0) {
		await options.api.updatePageProperties({
			pageId: created.id,
			properties: nonTitleProperties,
		});
	}
	return {
		id: created.id,
		url: created.url,
		existed: false,
	};
}

export function relationIds(property?: NotionPageProperty): string[] {
	return (property?.relation ?? []).map((entry) => normalizeNotionId(entry.id));
}

export function titleFromProperty(property?: NotionPageProperty): string {
	return (property?.title ?? [])
		.map((item) => item.plain_text ?? "")
		.join("")
		.trim();
}

export function textValue(property?: NotionPageProperty): string {
	return (property?.rich_text ?? [])
		.map((item) => item.plain_text ?? "")
		.join("")
		.trim();
}

export function selectValue(property?: NotionPageProperty): string {
	return property?.select?.name?.trim() || property?.status?.name?.trim() || "";
}

export function checkboxValue(property?: NotionPageProperty): boolean {
	return Boolean(property?.checkbox);
}

export function dateValue(property?: NotionPageProperty): string {
	return property?.date?.start?.slice(0, 10) ?? "";
}

export function numberValue(property?: NotionPageProperty): number {
	return typeof property?.number === "number" ? property.number : 0;
}

/**
 * Like `numberValue`, but preserves the absent/unset case as `undefined`
 * instead of collapsing it to 0. Use for fields where "not yet computed" and
 * "confirmed zero" are semantically different (e.g. Open PR Count before
 * external-signal-sync has ever populated the row).
 */
export function optionalNumberValue(
	property?: NotionPageProperty,
): number | undefined {
	return typeof property?.number === "number" ? property.number : undefined;
}

export function rollupCountValue(property?: NotionPageProperty): number {
	if (
		property?.rollup?.type === "number" &&
		typeof property.rollup.number === "number"
	) {
		return property.rollup.number;
	}
	return 0;
}

export function richTextValue(value: string): {
	rich_text: Array<{ type: "text"; text: { content: string } }>;
} {
	return {
		rich_text: value
			? [
					{
						type: "text",
						text: {
							content: value,
						},
					},
				]
			: [],
	};
}

export function titleValue(value: string): {
	title: Array<{ type: "text"; text: { content: string } }>;
} {
	return {
		title: [
			{
				type: "text",
				text: {
					content: value,
				},
			},
		],
	};
}

export function selectPropertyValue(value: string | undefined): {
	select?: { name: string };
} {
	return value ? { select: { name: value } } : {};
}

export function datePropertyValue(value: string | undefined): {
	date?: { start: string };
} {
	return value ? { date: { start: value } } : {};
}

export function relationValue(ids: string[]): {
	relation: Array<{ id: string }>;
} {
	return {
		relation: ids.map((id) => ({ id })),
	};
}

export function multiSelectValue(values: string[]): {
	multi_select: Array<{ name: string }>;
} {
	return {
		multi_select: values.map((value) => ({ name: value })),
	};
}

function colorize(
	entries: Array<[string, string]>,
): Array<{ name: string; color: string }> {
	return entries.map(([name, color]) => ({ name, color }));
}

function linkTarget(item: NonNullable<NotionPageProperty["title"]>[number]) {
	return item.href ?? null;
}

function selectorEvidence(
	page: Pick<DataSourcePageRef, "properties">,
	name: "Project Key" | "Local Path",
) {
	const cell = page.properties[name];
	return [
		inlineSelector(page, name),
		cell?.type,
		propertyKey(cell?.id),
		cell?.has_more,
		Array.isArray(cell?.rich_text)
			? cell.rich_text.map(
					(item) =>
						item && [
							item.type ?? "text",
							item.mention?.type,
							mentionPayload(item),
							linkTarget(item),
							mentionTarget(item),
							item.plain_text,
						],
				)
			: undefined,
	];
}

function blockerEvidence(cell?: NotionPageProperty) {
	if (!cell) return undefined;
	return titleEvidence({ ...cell, type: "title", title: cell.rich_text });
}

function titleEvidence(input: unknown) {
	const cell = input as NotionPageProperty | undefined;
	if (
		!cell ||
		cell.type !== "title" ||
		!Array.isArray(cell.title) ||
		(cell.has_more !== undefined && typeof cell.has_more !== "boolean") ||
		"unsupported" in cell ||
		"incomplete" in cell ||
		cell.title.some((item) => typeof item?.plain_text !== "string")
	)
		throw new Error("Invalid inline project title");
	let references = 0;
	for (const item of cell.title) {
		const capped = cappedReference(item) && ++references > 25;
		if (validReference(item, capped)) continue;
		throw new Error("Inconsistent project title reference target");
	}
	return [
		propertyKey(cell.id),
		cell.has_more,
		cell.title.map((item) => [
			item.type ?? "text",
			item.mention?.type,
			mentionPayload(item),
			linkTarget(item),
			mentionTarget(item),
			item.plain_text,
		]),
	];
}

// ID references are projected to avoid comparing mutable display metadata.
// Other reference kinds (including dates and previews) retain their full target.
function mentionPayload(item: IdentityFragment) {
	if (item.type === "equation") return item.equation?.expression;
	const m = item.mention;
	if (m?.type === "date") return dateTarget(m.date);
	if (m?.type === "template_mention") return m.template_mention;
	return undefined;
}
function mentionTarget(item: IdentityFragment) {
	const m = item.mention;
	if (m?.type === "link_mention") return m.link_mention?.href;
	if (m?.type === "link_preview") return m.link_preview?.url;
	if (
		m?.type !== "user" &&
		m?.type !== "page" &&
		m?.type !== "database" &&
		m?.type !== "custom_emoji"
	)
		return undefined;
	const id = m[m.type]?.id;
	return typeof id === "string"
		? id.replaceAll("-", "").toLowerCase()
		: undefined;
}

function verifiedTitle(fragments: NonNullable<NotionPageProperty["title"]>) {
	return fragments.map((item) => {
		if (
			typeof item?.plain_text !== "string" ||
			(item.type === "mention" && !item.mention?.type)
		)
			throw new Error("Invalid project title fragment");
		const target = mentionTarget(item);
		if (!validReference(item))
			throw new Error("Missing project title reference target");
		return [
			item.type ?? "text",
			item.mention?.type,
			mentionPayload(item),
			target,
			linkTarget(item),
			item.plain_text,
		];
	});
}

// Only page/user references beyond the cap are optional. Taking the
// earliest matching one leaves every later choice available.
function alignPreview(
	preview: IdentityFragment[],
	complete: IdentityFragment[],
	more?: boolean,
) {
	if (more === false && complete.length !== preview.length)
		throw new Error("Inconsistent project title length");
	let references = 0;
	const visible: IdentityFragment[] = [];
	for (const [position, resolved] of complete.entries()) {
		const item = preview[visible.length];
		if (!item && more === true) break;
		const afterCap = cappedReference(resolved) && ++references > 25;
		const redacted =
			afterCap &&
			item &&
			mentionTarget(item) === undefined &&
			item.href == null &&
			item.plain_text ===
				(resolved.mention?.type === "user" ? "Anonymous" : "Untitled");
		if (
			item &&
			(resolved.type ?? "text") === (item.type ?? "text") &&
			resolved.mention?.type === item.mention?.type &&
			isDeepStrictEqual(mentionPayload(item), mentionPayload(resolved)) &&
			((redacted && item.href == null) ||
				(item.href ?? null) === (resolved.href ?? null)) &&
			((redacted && mentionTarget(item) === undefined) ||
				mentionTarget(item) === mentionTarget(resolved)) &&
			(redacted || item.plain_text === resolved.plain_text)
		) {
			visible.push(resolved);
			if (
				more === true &&
				visible.length === preview.length &&
				position === complete.length - 1
			)
				throw new Error("Incomplete project title hydration");
		} else if (!afterCap || more === false) {
			throw new Error(
				!item
					? "Inconsistent project title length"
					: "Inconsistent project title",
			);
		}
	}

	return visible;
}
