import { RollupSource } from "./rollup-source.js";
import {
	exclusiveRollupPayload,
	encodeNotionPathSegment,
	propertyKey,
	marked,
	incompleteEnvelope,
	incompleteStatus,
	markers,
	markedPayload,
} from "./property-evidence.js";
import { isDeepStrictEqual } from "node:util";
import {
	type IdentityFragment,
	validReference,
	normalizedReferenceId,
	dateTarget,
} from "./identity-fragment.js";
type TitleItem = IdentityFragment & { plain_text: string; href?: string };
import type {
	ContentUpdate,
	CreatePageInput,
	DataSourceSchemaSnapshot,
	DestinationConfig,
	MarkdownPatchInput,
	MarkdownReadResult,
	NotionApi,
	PageSnapshot,
	PageUpdateInput,
	PropertySchema,
	ResolvedDestination,
	SearchPageOptions,
	TemplateDescriptor,
} from "../types.js";
import { loadRuntimeConfig } from "../config/runtime-config.js";
import {
	extractNotionIdFromUrl,
	normalizeNotionId,
} from "../utils/notion-id.js";
import { AppError } from "../utils/errors.js";
import { NotionHttp } from "./http.js";
import type { RunLogger } from "../logging/run-logger.js";
import { getCurrentCommandLogger } from "../cli/run-observability.js";

export interface NotionBlockChild {
	id: string;
	type: string;
	plainText: string;
	hasChildren: boolean;
	archived: boolean;
	inTrash: boolean;
}

export interface DirectNotionPageState {
	inTrash?: boolean;
	archived?: boolean;
	parentType?: string;
	rawParent?: unknown;
	id: string;
	url: string;
	title?: string;
	parent?: { page_id?: string; data_source_id?: string };
	parentDataSourceId?: string;
	lastEditedTime?: string;
	createdTime?: string;
	properties: Record<string, unknown>;
}

export class DirectNotionClient implements NotionApi {
	private readonly http: NotionHttp;

	public constructor(
		token: string,
		logger?: RunLogger,
		options: { maxAttempts?: number; timeoutMs?: number } = {},
	) {
		const runtimeConfig = loadRuntimeConfig();
		const resolvedLogger = logger ?? getCurrentCommandLogger();
		this.http = new NotionHttp({
			token,
			notionVersion: runtimeConfig.notion.version,
			logger: resolvedLogger,
			maxAttempts: options.maxAttempts,
			timeoutMs: options.timeoutMs,
		});
	}

	public async verifyAccess(): Promise<{
		id: string;
		name: string;
		type: string;
	}> {
		const user = await this.http.requestJson<{
			id: string;
			name?: string;
			type?: string;
			bot?: { owner?: { type?: string } };
		}>("/users/me");

		return {
			id: normalizeNotionId(user.id),
			name: user.name ?? "Unknown Notion identity",
			type: user.type ?? user.bot?.owner?.type ?? "unknown",
		};
	}

	public async resolveDestination(
		destination: DestinationConfig,
	): Promise<ResolvedDestination> {
		if (destination.destinationType === "page") {
			const pageId = normalizeNotionId(
				destination.resolvedId ??
					extractRequiredId(destination.sourceUrl, destination.alias),
			);
			const page = await this.retrievePage(pageId);
			return {
				alias: destination.alias,
				sourceUrl: destination.sourceUrl,
				destinationType: "page",
				pageId: page.id,
			};
		}

		const storedId = destination.resolvedId
			? normalizeNotionId(destination.resolvedId)
			: undefined;
		if (storedId) {
			const dataSource = await this.retrieveDataSource(storedId);
			return {
				alias: destination.alias,
				sourceUrl: destination.sourceUrl,
				destinationType: "data_source",
				dataSourceId: dataSource.id,
			};
		}

		if (destination.sourceUrl.startsWith("collection://")) {
			return {
				alias: destination.alias,
				sourceUrl: destination.sourceUrl,
				destinationType: "data_source",
				dataSourceId: normalizeNotionId(
					destination.sourceUrl.split("://")[1] ?? "",
				),
			};
		}

		const objectId = extractRequiredId(
			destination.sourceUrl,
			destination.alias,
		);

		try {
			const dataSource = await this.retrieveDataSource(objectId);
			return {
				alias: destination.alias,
				sourceUrl: destination.sourceUrl,
				destinationType: "data_source",
				dataSourceId: dataSource.id,
			};
		} catch {
			const database = await this.http.requestJson<{
				id: string;
				data_sources?: Array<{ id: string }>;
			}>(`/databases/${objectId}`);

			const firstDataSource = database.data_sources?.[0];
			if (!firstDataSource) {
				throw new AppError(
					`Database for alias "${destination.alias}" has no data sources`,
				);
			}

			if ((database.data_sources?.length ?? 0) > 1) {
				throw new AppError(
					`Database for alias "${destination.alias}" exposes multiple data sources; store a resolvedId instead of only a database URL`,
				);
			}

			return {
				alias: destination.alias,
				sourceUrl: destination.sourceUrl,
				destinationType: "data_source",
				dataSourceId: normalizeNotionId(firstDataSource.id),
			};
		}
	}

	public async retrievePage(pageId: string): Promise<PageSnapshot> {
		const response = await this.retrievePageState(pageId);
		return {
			id: response.id,
			url: response.url,
			title: response.title,
			parent: response.parent,
		};
	}

	public async retrievePageState(pageId: string) {
		return new PageIdentityReader(this.http).retrievePageState(pageId);
	}
	public async retrieveFullTitle(pageId: string, propertyId: string) {
		return new PageIdentityReader(this.http).retrieveFullTitle(
			pageId,
			propertyId,
		);
	}
	/** Plain text and reference identity for snapshot fields. Formatting is not exported. */
	public async retrieveRichTextIdentity(
		pageId: string,
		propertyId: string,
	): Promise<TitleItem[]> {
		return new PageIdentityReader(this.http).retrieveRichTextIdentity(
			pageId,
			propertyId,
		);
	}
	public async retrieveSessionIds(pageId: string, propertyId: string) {
		return new PageIdentityReader(this.http).retrieveSessionIds(
			pageId,
			propertyId,
		);
	}
	public async retrieveRollupCount(
		pageId: string,
		propertyId: string,
		expectedSourceId?: string,
	) {
		return new PageIdentityReader(this.http).retrieveRollupCount(
			pageId,
			propertyId,
			expectedSourceId,
		);
	}
	public async retrievePagePropertyItems(input: {
		pageId: string;
		propertyId: string;
		startCursor?: string;
	}): Promise<{
		relationIds: string[];
		hasMore: boolean;
		nextCursor?: string;
	}> {
		const params = new URLSearchParams({ page_size: "100" });
		if (input.startCursor) {
			params.set("start_cursor", input.startCursor);
		}
		const response = await this.http.requestJson<{
			results?: Array<{
				type?: string;
				relation?: { id?: string };
			}>;
			has_more?: boolean;
			next_cursor?: string | null;
		}>(
			`/pages/${encodeNotionPathSegment(input.pageId)}/properties/${encodeNotionPathSegment(input.propertyId)}?${params.toString()}`,
		);
		return {
			relationIds: (response.results ?? []).flatMap((item) => {
				const relationId = item.relation?.id;
				return item.type === "relation" && typeof relationId === "string"
					? [normalizeNotionId(relationId)]
					: [];
			}),
			hasMore: Boolean(response.has_more),
			nextCursor: response.next_cursor ?? undefined,
		};
	}

	public async retrieveDataSource(
		dataSourceId: string,
	): Promise<DataSourceSchemaSnapshot> {
		const response = await this.http.requestJson<{
			id: string;
			title?: unknown;
			name?: string;
			properties: Record<
				string,
				{
					id?: string;
					name?: string;
					type: string;
					relation?: PropertySchema["relation"];
					rollup?: PropertySchema["rollup"];
				}
			>;
		}>(`/data_sources/${dataSourceId}`);

		if (incompleteEnvelope(response))
			throw new Error("Incomplete data source schema");
		if (
			!response.properties ||
			typeof response.properties !== "object" ||
			Array.isArray(response.properties)
		)
			throw new Error("Invalid schema properties");
		const seen = new Set<string>(),
			shared = new Set<string>();
		const descriptors = Object.entries(response.properties).map(
			([name, property]) => ({ name, property, key: schemaKey(property?.id) }),
		);
		for (const { key } of descriptors) {
			if (!key) continue;
			if (seen.has(key)) shared.add(key);
			seen.add(key);
		}
		const properties = Object.fromEntries(
			descriptors.map(({ name, property, key }) => [
				name,
				mapPropertySchema(name, property, key, shared),
			]),
		);

		const titles = Object.values(properties).filter(
			(property) =>
				property.type === "title" &&
				property.writable &&
				!markedPayload(property),
		);
		const titlePropertyName = titles.length === 1 ? titles[0]!.name : undefined;
		if (!titlePropertyName) {
			throw new AppError(
				`Data source ${dataSourceId} does not expose a title property`,
			);
		}

		return {
			id: normalizeNotionId(response.id),
			title:
				response.name ??
				richTextToPlainText(response.title) ??
				"Untitled data source",
			titlePropertyName,
			properties,
		};
	}

	public async listTemplates(
		dataSourceId: string,
	): Promise<TemplateDescriptor[]> {
		const response = await this.http.requestJson<{
			results?: Array<{ id: string; name?: string; is_default?: boolean }>;
		}>(`/data_sources/${dataSourceId}/templates`);

		return (response.results ?? []).map((template) => ({
			id: normalizeNotionId(template.id),
			name: template.name ?? template.id,
			isDefault: Boolean(template.is_default),
		}));
	}

	public async searchPage(
		options: SearchPageOptions,
	): Promise<PageSnapshot | null> {
		if (options.dataSourceId && options.exactTitle) {
			const filter = {
				property: options.titleProperty ?? "title",
				title: {
					equals: options.exactTitle,
				},
			};
			const response = await this.http.requestJson<{
				results?: Array<{
					id: string;
					url: string;
					properties?: Record<string, unknown>;
				}>;
			}>(`/data_sources/${options.dataSourceId}/query`, {
				method: "post",
				body: {
					filter,
					page_size: 1,
				},
			});
			const result = response.results?.[0];
			return result
				? {
						id: normalizeNotionId(result.id),
						url: result.url,
						title: options.exactTitle,
					}
				: null;
		}

		if (!options.query && !options.exactTitle) {
			return null;
		}

		const response = await this.http.requestJson<{
			results: Array<{ id: string; url: string }>;
		}>("/search", {
			method: "post",
			body: {
				query: options.query ?? options.exactTitle ?? "",
				filter: {
					property: "object",
					value: "page",
				},
				page_size: 10,
			},
		});

		const result = response.results[0] as
			{ id: string; url: string } | undefined;
		return result
			? {
					id: normalizeNotionId(result.id),
					url: result.url,
					title: options.exactTitle ?? options.query,
				}
			: null;
	}

	public async createPageWithMarkdown(
		input: CreatePageInput,
	): Promise<PageSnapshot> {
		const response = await this.http.requestJson<{ id: string; url: string }>(
			"/pages",
			{
				method: "POST",
				body: {
					parent: input.parent,
					properties: input.properties,
					markdown: input.markdown,
					template: input.template,
				},
			},
		);

		return {
			id: normalizeNotionId(response.id),
			url: response.url,
		};
	}

	public async updatePageProperties(
		input: PageUpdateInput,
	): Promise<PageSnapshot> {
		const response = await this.http.requestJson<{ id: string; url: string }>(
			`/pages/${input.pageId}`,
			{
				method: "PATCH",
				body: {
					properties: input.properties,
				},
				recordClientErrorAsFailure: input.recordClientErrorAsFailure,
			},
		);

		return {
			id: normalizeNotionId(response.id),
			url: response.url,
		};
	}

	public async archivePage(pageId: string): Promise<void> {
		await this.http.requestJson(`/pages/${pageId}`, {
			method: "PATCH",
			body: {
				in_trash: true,
			},
		});
	}

	public async queryDataSourcePages(input: {
		dataSourceId: string;
		pageSize?: number;
		startCursor?: string;
		filter?: Record<string, unknown>;
		sorts?: Array<Record<string, unknown>>;
	}): Promise<{
		results?: Array<{
			id: string;
			url: string;
			created_time?: string;
			last_edited_time?: string;
			in_trash?: boolean;
			archived?: boolean;
			properties?: Record<string, unknown>;
		}>;
		request_status?: { type?: string; incomplete_reason?: string | null };
		has_more?: boolean;
		next_cursor?: string | null;
	}> {
		return this.http.requestJson(`/data_sources/${input.dataSourceId}/query`, {
			method: "post",
			body: {
				page_size: input.pageSize ?? 100,
				start_cursor: input.startCursor,
				filter: input.filter,
				sorts: input.sorts,
			},
		});
	}

	public async readPageMarkdown(pageId: string): Promise<MarkdownReadResult> {
		const response = await this.http.requestJson<Record<string, unknown>>(
			`/pages/${pageId}/markdown`,
		);
		const markdown =
			typeof response.markdown === "string" ? response.markdown : "";
		const unknownBlockIds = Array.isArray(response.unknown_block_ids)
			? response.unknown_block_ids.filter(
					(value): value is string => typeof value === "string",
				)
			: [];

		return {
			markdown,
			raw: response,
			truncated: Boolean(response.truncated),
			unknownBlockIds,
		};
	}

	public async listBlockChildren(input: {
		blockId: string;
		pageSize?: number;
		startCursor?: string;
	}): Promise<{
		results: NotionBlockChild[];
		hasMore: boolean;
		nextCursor?: string;
	}> {
		const params = new URLSearchParams({
			page_size: String(input.pageSize ?? 100),
		});
		if (input.startCursor) {
			params.set("start_cursor", input.startCursor);
		}
		const response = await this.http.requestJson<{
			results?: Array<Record<string, unknown>>;
			has_more?: boolean;
			next_cursor?: string | null;
		}>(`/blocks/${input.blockId}/children?${params.toString()}`);

		return {
			results: (response.results ?? []).map(mapNotionBlockChild),
			hasMore: Boolean(response.has_more),
			nextCursor: response.next_cursor ?? undefined,
		};
	}

	public async patchPageMarkdown(input: MarkdownPatchInput): Promise<void> {
		const body =
			input.command === "replace_content"
				? {
						type: "replace_content",
						replace_content: {
							new_str: input.newMarkdown ?? "",
							allow_deleting_content: false,
						},
					}
				: {
						type: "update_content",
						update_content: {
							content_updates: (input.contentUpdates ?? []).map(
								(update: ContentUpdate) => ({
									old_str: update.oldStr,
									new_str: update.newStr,
									replace_all_matches: update.replaceAllMatches,
								}),
							),
							allow_deleting_content: false,
						},
					};

		await this.http.requestJson(`/pages/${input.pageId}/markdown`, {
			method: "PATCH",
			body,
			maxAttempts: input.maxAttempts,
			recordClientErrorAsFailure: input.recordClientErrorAsFailure,
		});
	}
}

function mapNotionBlockChild(block: Record<string, unknown>): NotionBlockChild {
	const type = typeof block.type === "string" ? block.type : "unknown";
	const payload =
		type !== "unknown" &&
		typeof block[type] === "object" &&
		block[type] !== null
			? (block[type] as Record<string, unknown>)
			: undefined;
	return {
		id: normalizeNotionId(String(block.id ?? "")),
		type,
		plainText: richTextToPlainText(payload?.rich_text) ?? "",
		hasChildren: Boolean(block.has_children),
		archived: Boolean(block.archived),
		inTrash: Boolean(block.in_trash),
	};
}

function extractRequiredId(sourceUrl: string, alias: string): string {
	const id = extractNotionIdFromUrl(sourceUrl);
	if (!id) {
		throw new AppError(
			`Could not resolve a Notion ID from destination "${alias}"`,
		);
	}

	return id;
}

// Preserve only the option identities used by snapshot projections.
// Schema metadata has bounded structure. Refuse deeper values locally before
// the generic marker reader visits them.
function excessiveSchemaDepth(value: unknown, remaining = 16): boolean {
	if (value === null || typeof value !== "object") return false;
	return (
		remaining === 0 ||
		Object.values(value).some((child) =>
			excessiveSchemaDepth(child, remaining - 1),
		)
	);
}
function schemaKey(id: unknown) {
	try {
		const key = propertyKey(id);
		if (!key) return undefined;
		const decoded = decodeURIComponent(key);
		return decoded.trim() ? schemaIdentity(decoded) : undefined;
	} catch {
		return undefined;
	}
}
function schemaIdentity(id: string) {
	return /^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.test(
		id,
	)
		? id.replaceAll("-", "").toLowerCase()
		: id;
}
function selectionMetadata(
	key: string,
	property: {
		name?: string;
		id?: string;
		type: string;
		select?: { options?: unknown };
		multi_select?: { options?: unknown };
		status?: { options?: unknown; groups?: unknown };
	},
) {
	if (
		property.type !== "select" &&
		property.type !== "status" &&
		property.type !== "multi_select"
	)
		return {};
	if (
		!key.trim() ||
		("description" in property &&
			property.description !== null &&
			typeof property.description !== "string") ||
		(property.name !== undefined && property.name !== key) ||
		typeof property.id !== "string"
	)
		return { unsupported: true };
	const descriptor = property[property.type];

	const options = descriptor?.options;
	if (
		!descriptor ||
		!Array.isArray(options) ||
		Object.keys(descriptor).some(
			(k) =>
				k !== "options" &&
				k !== "request_status" &&
				!(property.type === "status" && k === "groups"),
		)
	)
		return { unsupported: true };
	const selectionOptions: Array<{ id: string; name: string }> = [];
	const ids = new Set<string>(),
		names = new Set<string>();
	for (const option of options) {
		if (
			typeof option?.id !== "string" ||
			Object.keys(option).some(
				(field) => !["name", "id", "color", "description"].includes(field),
			) ||
			("color" in option && typeof option.color !== "string") ||
			("description" in option &&
				option.description !== null &&
				typeof option.description !== "string") ||
			!option.id.trim() ||
			typeof option.name !== "string" ||
			!option.name.trim() ||
			(property.type !== "status" && option.name.includes(",")) ||
			ids.has(schemaIdentity(option.id)) ||
			names.has(option.name.toLowerCase())
		)
			return { unsupported: true };
		ids.add(schemaIdentity(option.id));
		names.add(option.name.toLowerCase());
		selectionOptions.push({ id: option.id, name: option.name });
	}
	const groups = property.status?.groups;
	if (groups !== undefined) {
		if (!Array.isArray(groups)) return { unsupported: true };
		const groupIds = new Set<string>();
		for (const group of groups) {
			if (
				!Array.isArray(group?.option_ids) ||
				Object.keys(group).some(
					(field) => !["name", "id", "color", "option_ids"].includes(field),
				) ||
				("name" in group &&
					(typeof group.name !== "string" || !group.name.trim())) ||
				("color" in group && typeof group.color !== "string")
			)
				return { unsupported: true };
			if ("id" in group) {
				if (
					typeof group.id !== "string" ||
					!group.id.trim() ||
					groupIds.has(schemaIdentity(group.id))
				)
					return { unsupported: true };
				groupIds.add(schemaIdentity(group.id));
			}
			for (const id of group.option_ids)
				if (typeof id !== "string" || !ids.delete(schemaIdentity(id)))
					return { unsupported: true };
		}
		if (ids.size) return { unsupported: true };
	}
	return { selectionOptions };
}
function mapPropertySchema(
	name: string,
	property: {
		id?: string;
		name?: string;
		type: string;
		relation?: PropertySchema["relation"];
		rollup?: PropertySchema["rollup"];
	},
	key: string | undefined,
	shared: ReadonlySet<string>,
): PropertySchema {
	if (!property || typeof property.type !== "string" || !property.type.trim())
		return { name, type: "unknown", writable: false, ...{ unsupported: true } };
	// A descriptor cannot redirect another key or assert a different selection type.
	const selection = selectionMetadata(name, property);
	const conflicting =
		("object" in property && property.object !== "property") ||
		(key ? shared.has(key) : property.id !== undefined) ||
		"unsupported" in selection ||
		(property.name !== undefined && property.name !== name) ||
		Object.keys(property).some(
			(k) =>
				k !== property.type &&
				![
					"id",
					"type",
					"name",
					"description",
					"request_status",
					"object",
					"incomplete",
					"unsupported",
				].includes(k),
		) ||
		excessiveSchemaDepth(property) ||
		markedPayload(property);
	if (conflicting)
		return {
			name,
			type: property.type,
			id: key ? property.id : undefined,
			writable: false,
			...{ unsupported: true },
		};
	return {
		...markers(property),
		...selection,
		...(property.type === "relation" && property.relation
			? { relation: { data_source_id: property.relation.data_source_id } }
			: {}),
		...(markedPayload(property) ? { unsupported: true } : {}),
		id: property.id,
		name,
		type: property.type,
		...(property.type === "rollup" && property.rollup
			? {
					rollup: {
						...markers(property.rollup),
						relation_property_id: property.rollup.relation_property_id,
						rollup_property_id: property.rollup.rollup_property_id,
						function: property.rollup.function,
					},
				}
			: {}),
		writable: !NON_WRITABLE_PROPERTY_TYPES.has(property.type),
	};
}

const NON_WRITABLE_PROPERTY_TYPES = new Set([
	"formula",
	"rollup",
	"created_time",
	"created_by",
	"last_edited_time",
	"last_edited_by",
	"unique_id",
	"verification",
	"button",
]);

function findPageTitle(
	properties?: Record<
		string,
		{ type?: string; title?: Array<{ plain_text?: string }> }
	>,
): string | undefined {
	if (!properties) {
		return undefined;
	}

	for (const property of Object.values(properties)) {
		if (property.type === "title" && property.title) {
			return property.title.map((part) => part.plain_text ?? "").join("");
		}
	}

	return undefined;
}

function normalizePageParent(parent?: {
	page_id?: string;
	data_source_id?: string;
}): { page_id?: string; data_source_id?: string } | undefined {
	if (!parent) {
		return undefined;
	}
	return {
		page_id: parent.page_id ? normalizeNotionId(parent.page_id) : undefined,
		data_source_id: parent.data_source_id
			? normalizeNotionId(parent.data_source_id)
			: undefined,
	};
}

function richTextToPlainText(value: unknown): string | undefined {
	if (!Array.isArray(value)) {
		return undefined;
	}

	const plainText = value
		.map((item) =>
			typeof item === "object" &&
			item !== null &&
			typeof (item as { plain_text?: unknown }).plain_text === "string"
				? (item as { plain_text: string }).plain_text
				: "",
		)
		.join("")
		.trim();

	return plainText || undefined;
}

function continuationMatches(
	value: unknown,
	pageId: string,
	propertyId: string,
	cursor: string,
) {
	if (typeof value !== "string" || !URL.canParse(value)) return false;
	const url = new URL(value);
	const match = /^\/(?:v1\/)?pages\/([^/]+)\/properties\/([^/]+)$/.exec(
		url.pathname,
	);
	const tokens = url.searchParams.getAll("start_cursor");
	if (
		!match ||
		tokens.length !== 1 ||
		tokens[0] !== cursor ||
		url.origin !== "https://api.notion.com" ||
		url.username ||
		url.password ||
		url.hash
	)
		return false;
	try {
		const page = decodeURIComponent(match[1]!);
		return (
			(page === pageId ||
				(!!normalizedReferenceId(pageId) &&
					normalizedReferenceId(pageId) === normalizedReferenceId(page))) &&
			decodeURIComponent(match[2]!) ===
				decodeURIComponent(encodeNotionPathSegment(propertyId))
		);
	} catch {
		return false;
	}
}
function propertyList(response: object) {
	const list = response as { type?: unknown; object?: unknown };
	return (
		(list.type === undefined || list.type === "property_item") &&
		(list.object === undefined || list.object === "list") &&
		Object.keys(response).every((key) =>
			[
				"type",
				"object",
				"property_item",
				"results",
				"has_more",
				"next_cursor",
				"request_id",
				"request_status",
			].includes(key),
		)
	);
}
function exclusiveDescriptor(item: object, type: string) {
	if (!exclusiveItem(item, type, true)) return false;
	const payload = (item as Record<string, unknown>)[type];
	return (
		!Object.hasOwn(item, type) ||
		(!!payload &&
			typeof payload === "object" &&
			!Array.isArray(payload) &&
			Object.keys(payload).length === 0)
	);
}
function exclusiveItem(item: object, type: string, descriptor = false) {
	if (!descriptor && "next_url" in item && item.next_url != null) return false;
	if ("id" in item && (typeof item.id !== "string" || !item.id.trim()))
		return false;
	if ("object" in item && item.object !== "property_item") return false;
	return Object.keys(item).every((key) =>
		["object", "id", "type", "request_status", "next_url", type].includes(key),
	);
}
// The result rows contain the rolled-up values, not the aggregate.
// Their property IDs and types may differ from the count descriptor.
// Limit this reader to session title, relation and numeric count inputs.
// Other rollup families need a separate contract before use here.
function singularResult(value: unknown): boolean {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const row = value as Record<string, unknown>;
	const type = row["type"];
	if (
		typeof type !== "string" ||
		!exclusiveItem(row, type) ||
		!Object.hasOwn(row, type)
	)
		return false;
	const payload = row[type];
	if (type === "number") return payload === null || Number.isFinite(payload);
	if (type === "formula") {
		if (!payload || typeof payload !== "object" || Array.isArray(payload))
			return false;
		const formula = payload as Record<string, unknown>;
		return (
			Object.keys(formula).every((k) => k === "type" || k === "number") &&
			formula["type"] === "number" &&
			(formula["number"] === null || Number.isFinite(formula["number"]))
		);
	}
	if (type === "relation")
		return (
			!!payload &&
			typeof payload === "object" &&
			Object.keys(payload).length === 1 &&
			"id" in payload &&
			!!normalizedReferenceId(payload.id)
		);
	if (
		type !== "title" ||
		!payload ||
		typeof payload !== "object" ||
		Array.isArray(payload)
	)
		return false;
	const part = payload as IdentityFragment;
	if (
		!part.type ||
		(part.type === "text" && typeof part.text?.content !== "string")
	)
		return false;
	return (
		Object.keys(payload).every((k) =>
			["type", "plain_text", "href", "annotations", part.type].includes(k),
		) && validReference(part)
	);
}
export class PageIdentityReader {
	constructor(
		private readonly http: {
			requestJson<T extends object>(path: string): Promise<T>;
		},
	) {}
	public async retrieveSessionIds(pageId: string, propertyId: string) {
		const path =
			"/pages/" +
			encodeNotionPathSegment(pageId) +
			"/properties/" +
			encodeNotionPathSegment(propertyId);
		const ids = new Set<string>(),
			seen = new Set<string>();
		const same = (id: unknown) =>
			typeof id === "string" &&
			encodeNotionPathSegment(id) === encodeNotionPathSegment(propertyId);
		let cursor: string | undefined;
		for (;;) {
			const params = new URLSearchParams({ page_size: "100" });
			if (cursor) params.set("start_cursor", cursor);
			const page = await this.http.requestJson<{
				results?: Array<{
					id?: string;
					type?: string;
					relation?: { id?: string };
				}>;
				property_item?: {
					id?: string;
					type?: string;
					next_url?: string | null;
				};
				has_more?: boolean;
				next_cursor?: string | null;
				request_status?: { type?: string; incomplete_reason?: unknown };
			}>(path + "?" + params.toString());
			const prop = page.property_item;
			if (
				!propertyList(page) ||
				marked(page) ||
				markedPayload(prop) ||
				marked(page.request_status) ||
				prop?.type !== "relation" ||
				!exclusiveDescriptor(prop, "relation") ||
				!same(prop.id) ||
				!Array.isArray(page.results) ||
				typeof page.has_more !== "boolean" ||
				(page.request_status !== undefined &&
					(page.request_status?.type !== "complete" ||
						page.request_status.incomplete_reason != null))
			)
				throw new Error("Unverified session relation");
			for (const item of page.results) {
				const id = normalizedReferenceId(item?.relation?.id);
				if (
					!id ||
					incompleteEnvelope(item) ||
					markedPayload(item.relation) ||
					item.type !== "relation" ||
					!exclusiveItem(item, "relation") ||
					!same(item.id) ||
					ids.has(id)
				)
					throw new Error("Invalid session relation member");
				ids.add(id);
			}
			const next = page.next_cursor;
			if (!page.has_more) {
				if (next != null || prop.next_url != null)
					throw new Error("Incomplete session relation");
				return [...ids].sort();
			}
			if (typeof next !== "string" || !next.trim() || seen.has(next))
				throw new Error("Invalid session cursor");
			if (
				prop.next_url !== undefined &&
				!continuationMatches(prop.next_url, pageId, propertyId, next)
			)
				throw new Error("Inconsistent session continuation");
			seen.add(next);
			cursor = next;
		}
	}
	/** Count rollups expose the aggregate on the last property page only. */
	public async retrieveRollupCount(
		pageId: string,
		propertyId: string,
		expectedSourceId?: string,
	): Promise<number> {
		const source = new RollupSource(expectedSourceId);
		let largest = 0;
		const seen = new Set<string>();
		let cursor: string | undefined;
		const path =
			"/pages/" +
			encodeNotionPathSegment(pageId) +
			"/properties/" +
			encodeNotionPathSegment(propertyId);
		for (;;) {
			const params = new URLSearchParams({ page_size: "100" });
			if (cursor) params.set("start_cursor", cursor);
			const response = await this.http.requestJson<{
				property_item?: {
					type?: string;
					id?: string;
					next_url?: string | null;
					rollup?: {
						type?: string;
						number?: number;
						function?: string;
						unsupported?: unknown;
						incomplete?: unknown;
					};
				};
				results?: unknown[];
				has_more?: boolean;
				next_cursor?: string | null;
				request_status?: { type?: string; incomplete_reason?: unknown };
			}>(path + "?" + params.toString());
			const item = response.property_item,
				rollup = item?.rollup;
			if (
				!Array.isArray(response.results) ||
				typeof response.has_more !== "boolean" ||
				!propertyList(response) ||
				marked(response) ||
				incompleteEnvelope(item) ||
				marked(response.request_status) ||
				item?.type !== "rollup" ||
				!exclusiveItem(item, "rollup", true) ||
				typeof item.id !== "string" ||
				encodeNotionPathSegment(item.id) !==
					encodeNotionPathSegment(propertyId) ||
				rollup?.function !== "count" ||
				"unsupported" in rollup ||
				!exclusiveRollupPayload(rollup) ||
				incompleteStatus(rollup) ||
				!response.results.every(singularResult) ||
				markedPayload(response.results) ||
				(response.request_status !== undefined &&
					(response.request_status?.type !== "complete" ||
						response.request_status.incomplete_reason != null))
			)
				throw new Error("Unverified rollup response");
			for (const value of response.results)
				source.check(value as { id?: unknown; type?: unknown });
			if (rollup.type === "number" && typeof rollup.number === "number") {
				if (rollup.number < largest) throw new Error("Decreasing rollup count");
				largest = rollup.number;
			}
			if (!response.has_more) {
				if (
					response.next_cursor != null ||
					item.next_url != null ||
					rollup.type !== "number" ||
					"incomplete" in rollup ||
					typeof rollup.number !== "number" ||
					!Number.isSafeInteger(rollup.number) ||
					rollup.number < 0
				)
					throw new Error("Incomplete final count");
				return rollup.number;
			}
			const next = response.next_cursor;
			if (
				!(
					(rollup.type === "incomplete" && !("number" in rollup)) ||
					(rollup.type === "number" &&
						!("incomplete" in rollup) &&
						typeof rollup.number === "number" &&
						Number.isSafeInteger(rollup.number) &&
						rollup.number >= 0)
				) ||
				typeof next !== "string" ||
				!next.trim() ||
				seen.has(next)
			)
				throw new Error("Invalid count pagination");
			if (
				item.next_url !== undefined &&
				!continuationMatches(item.next_url, pageId, propertyId, next)
			)
				throw new Error("Inconsistent count continuation");
			seen.add(next);
			cursor = next;
		}
	}
	public async retrievePageState(
		pageId: string,
	): Promise<DirectNotionPageState> {
		const response = await this.http.requestJson<{
			id: string;
			url: string;
			last_edited_time?: string;
			created_time?: string;
			in_trash?: boolean;
			archived?: boolean;
			parent?: { type?: string; page_id?: string; data_source_id?: string };
			properties?: Record<
				string,
				{ type?: string; title?: Array<{ plain_text?: string }> }
			>;
		}>(`/pages/${pageId}`);
		if (incompleteEnvelope(response))
			throw new Error("Incomplete project page");
		const title = findPageTitle(response.properties);
		return {
			id: normalizeNotionId(response.id),
			url: response.url,
			title,
			inTrash: response.in_trash,
			archived: response.archived,
			parentType: response.parent?.type,
			rawParent: response.parent,
			parent: normalizePageParent(response.parent),
			parentDataSourceId: response.parent?.data_source_id
				? normalizeNotionId(response.parent.data_source_id)
				: undefined,
			lastEditedTime: response.last_edited_time,
			...(response.created_time === undefined
				? {}
				: { createdTime: response.created_time }),
			properties: response.properties ?? {},
		};
	}

	public async retrieveFullTitle(
		pageId: string,
		propertyId: string,
	): Promise<TitleItem[]> {
		const first = await this.readTitleItems(pageId, propertyId);
		if (
			!isDeepStrictEqual(first, await this.readTitleItems(pageId, propertyId))
		)
			throw new TitleHydrationConflict(
				"Project changed during title hydration",
			);
		return first;
	}
	/** Plain text and reference identity for snapshot fields. Formatting is not exported. */
	public async retrieveRichTextIdentity(
		pageId: string,
		propertyId: string,
	): Promise<TitleItem[]> {
		const read = () => this.readTitleItems(pageId, propertyId, "rich_text");
		const first = await read();
		if (!isDeepStrictEqual(first, await read()))
			throw new Error("Project changed during rich text hydration");
		return first;
	}
	private async readTitleItems(
		pageId: string,
		propertyId: string,
		field: "title" | "rich_text" = "title",
	) {
		const seen = new Set<string>();
		let cursor: string | undefined;
		const title: TitleItem[] = [];
		do {
			const params = new URLSearchParams({ page_size: "100" });
			if (cursor) params.set("start_cursor", cursor);
			const response = await this.http.requestJson<{
				property_item?: {
					type?: string;
					id?: string;
					next_url?: string | null;
				};
				results?: Array<{
					id?: string;
					type?: string;
					title?: IdentityFragment;
					rich_text?: IdentityFragment;
				}>;
				has_more?: boolean;
				next_cursor?: string | null;
				request_status?: { type?: string; incomplete_reason?: unknown };
			}>(
				"/pages/" +
					encodeNotionPathSegment(pageId) +
					"/properties/" +
					encodeNotionPathSegment(propertyId) +
					"?" +
					params.toString(),
			);
			if (
				!Array.isArray(response.results) ||
				!propertyList(response) ||
				incompleteEnvelope(response) ||
				markedPayload(response.property_item) ||
				response.property_item?.type !== field ||
				!exclusiveDescriptor(response.property_item, field) ||
				propertyKey(response.property_item.id) !== propertyKey(propertyId) ||
				typeof response.has_more !== "boolean" ||
				(response.request_status !== undefined &&
					(response.request_status?.type !== "complete" ||
						response.request_status.incomplete_reason != null))
			)
				throw new Error("Incomplete project title response");
			for (const raw of response.results) {
				if (
					!raw ||
					incompleteEnvelope(raw) ||
					markedPayload(raw[field]) ||
					raw.type !== field ||
					!exclusiveItem(raw, field) ||
					(field === "title" ? "rich_text" : "title") in raw ||
					"unsupported" in raw ||
					"incomplete" in raw
				)
					throw new Error("Invalid project title fragment");
				const item = { id: raw.id, title: raw[field] };
				if (
					typeof item.id !== "string" ||
					encodeNotionPathSegment(item.id) !==
						encodeNotionPathSegment(propertyId) ||
					typeof item.title?.plain_text !== "string"
				)
					throw new Error("Invalid project title fragment");
				const href = item.title.href;
				if (href != null && (typeof href !== "string" || !href.trim()))
					throw new Error("Invalid project title link");
				if (!validReference(item.title))
					throw new Error(
						"Unsupported project title fragment or invalid target",
					);
				const base = {
					plain_text: item.title.plain_text,
					...(href ? { href } : {}),
				};
				if (item.title.type === "equation") {
					title.push({
						...base,
						type: "equation",
						equation: item.title.equation,
					});
					continue;
				}
				const m = item.title.mention;
				if (item.title.type === "text" && m === undefined) {
					const text = item.title.text;
					if (
						!text ||
						text.content !== item.title.plain_text ||
						(text.link != null &&
							(typeof text.link.url !== "string" || !text.link.url.trim())) ||
						(text.link?.url ?? null) !== (href ?? null)
					)
						throw new Error("Invalid project title text");
					title.push({
						type: "text",
						plain_text: item.title.plain_text,
						...(href
							? {
									href,
									text: { content: item.title.plain_text, link: { url: href } },
								}
							: {}),
					});
					continue;
				}
				if (item.title.type !== "mention" || !m?.type)
					throw new Error("Unsupported project title fragment");
				if (
					m.type === "date" ||
					m.type === "template_mention" ||
					m.type === "link_preview" ||
					m.type === "link_mention"
				) {
					const mention =
						m.type === "link_mention"
							? { type: m.type, link_mention: { href: m.link_mention?.href } }
							: m.type === "date"
								? { type: m.type, date: dateTarget(m.date) }
								: { type: m.type, [m.type]: m[m.type] };
					title.push({ ...base, type: "mention", mention });
					continue;
				}
				if (
					m.type !== "user" &&
					m.type !== "page" &&
					m.type !== "database" &&
					m.type !== "custom_emoji"
				)
					throw new Error("Unsupported project title fragment");
				const id = normalizedReferenceId(m[m.type]?.id);
				if (!id) throw new Error("Missing project title reference target");
				title.push({
					type: "mention",
					...(href ? { href } : {}),
					plain_text: item.title.plain_text,
					mention: {
						type: m.type,
						[m.type]: { id },
					},
				});
			}
			if (!response.has_more) {
				if (
					response.next_cursor != null ||
					response.property_item.next_url != null
				)
					throw new Error("Inconsistent project title pagination");
				return title;
			}
			cursor = response.next_cursor ?? undefined;
			if (typeof cursor !== "string" || !cursor.trim() || seen.has(cursor))
				throw new Error("Incomplete project title pagination");
			const next = response.property_item.next_url;
			if (
				next !== undefined &&
				!continuationMatches(next, pageId, propertyId, cursor)
			)
				throw new Error("Inconsistent project title pagination");
			seen.add(cursor);
		} while (cursor);
		throw new Error("Incomplete project title");
	}
}
export class TitleHydrationConflict extends Error {}
