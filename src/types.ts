import { markedPayload } from "./notion/property-evidence.js";
import { z } from "zod";

import type { WriteVerification } from "./publishing/write-verification.js";

export const PublishModeSchema = z.enum([
	"create_new_page",
	"update_existing_page",
	"replace_full_content",
	"targeted_search_replace",
]);

export const DestinationTypeSchema = z.enum(["data_source", "page"]);
export const TemplateModeSchema = z.enum(["none", "default", "specific"]);

export const TitleRuleSchema = z.object({
	source: z.enum([
		"literal",
		"filename",
		"first_heading",
		"frontmatter",
		"none",
	]),
	value: z.string().optional(),
	frontmatterField: z.string().optional(),
	propertyName: z.string().optional(),
	fallback: z.string().optional(),
});

export const LookupRuleSchema = z.object({
	by: z.enum(["page_id", "url", "title", "query"]),
	value: z.string().optional(),
	titleProperty: z.string().optional(),
	queryProperty: z.string().optional(),
});

export const SafeDefaultsSchema = z
	.object({
		allowDeletingContent: z.boolean().default(false),
		templatePollIntervalMs: z.number().int().positive().default(1500),
		templatePollTimeoutMs: z.number().int().positive().default(30000),
		// Per-destination write-verification knob (PR-3). Left optional (no
		// schema-level default) rather than defaulted so a missing key does not
		// force every hand-built SafeDefaults literal in tests/config to name it;
		// consumers resolve a missing value to "warn" at read time.
		verifyWrites: z.enum(["warn", "fail", "off"]).optional(),
	})
	.default({
		allowDeletingContent: false,
		templatePollIntervalMs: 1500,
		templatePollTimeoutMs: 30000,
	});

const propertyMetadata = z.object({
	id: z.string().optional(),
	relation: z.object({ data_source_id: z.string().optional() }).optional(),
	rollup: z
		.object({
			relation_property_id: z.string().optional(),
			rollup_property_id: z.string().optional(),
			function: z.string().optional(),
		})
		.optional(),
});
export const SchemaSnapshotPropertySchema = z.preprocess(
	(value) => {
		if (!value || typeof value !== "object" || Array.isArray(value))
			return value;
		// Old snapshots validated only these three fields. Invalid optional metadata
		// must not make the rest of a registry unreadable or become trusted evidence.
		const { name, type, writable } = value as Record<string, unknown>;
		const metadata = propertyMetadata.safeParse(value);
		return {
			name,
			type,
			writable,
			...(metadata.success ? metadata.data : {}),
			...("incomplete" in value ? { incomplete: true } : {}),
			...(!metadata.success || markedPayload(value)
				? { unsupported: true }
				: {}),
		};
	},
	propertyMetadata.extend({
		unsupported: z.boolean().optional(),
		incomplete: z.boolean().optional(),
		name: z.string(),
		type: z.string(),
		writable: z.boolean(),
	}),
);

export const SchemaSnapshotSchema = z.object({
	id: z.string().optional(),
	title: z.string(),
	titlePropertyName: z.string(),
	properties: z.record(z.string(), SchemaSnapshotPropertySchema),
});

export const DestinationSchema = z.object({
	alias: z.string().min(1),
	description: z.string().optional(),
	destinationType: DestinationTypeSchema,
	sourceUrl: z.string().min(1),
	resolvedId: z.string().optional(),
	templateMode: TemplateModeSchema.default("none"),
	templateId: z.string().optional(),
	templateName: z.string().optional(),
	titleRule: TitleRuleSchema.default({
		source: "first_heading",
		fallback: "Untitled",
	}),
	fixedProperties: z.record(z.string(), z.unknown()).default({}),
	defaultProperties: z.record(z.string(), z.unknown()).default({}),
	mode: PublishModeSchema,
	lookup: LookupRuleSchema.optional(),
	safeDefaults: SafeDefaultsSchema,
	postTemplatePatchMode: z.enum(["none", "replace_content"]).optional(),
	schemaSnapshot: SchemaSnapshotSchema.optional(),
});

export const DestinationRegistrySchema = z.object({
	version: z.literal(1),
	destinations: z.array(DestinationSchema),
});

export const ContentUpdateSchema = z.object({
	oldStr: z.string().min(1),
	newStr: z.string(),
	replaceAllMatches: z.boolean().default(false),
});

export const PublishRequestSchema = z.object({
	destinationAlias: z.string().min(1),
	inputFile: z.string().min(1),
	dryRun: z.boolean().optional(),
	live: z.boolean().optional(),
	titleOverride: z.string().optional(),
	propertyOverrides: z.record(z.string(), z.unknown()).optional(),
	lookupOverride: LookupRuleSchema.optional(),
	contentUpdates: z.array(ContentUpdateSchema).optional(),
	allowDeletingContent: z.boolean().optional(),
});

export type PublishMode = z.infer<typeof PublishModeSchema>;
export type DestinationType = z.infer<typeof DestinationTypeSchema>;
export type TemplateMode = z.infer<typeof TemplateModeSchema>;
export type TitleRule = z.infer<typeof TitleRuleSchema>;
export type LookupRule = z.infer<typeof LookupRuleSchema>;
export type SafeDefaults = z.infer<typeof SafeDefaultsSchema>;
export type DestinationConfig = z.infer<typeof DestinationSchema>;
export type DestinationRegistryConfig = z.infer<
	typeof DestinationRegistrySchema
>;
export type PublishRequest = z.infer<typeof PublishRequestSchema>;
export type ContentUpdate = z.infer<typeof ContentUpdateSchema>;

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogEvent {
	timestamp: string;
	level: LogLevel;
	action: string;
	details?: Record<string, unknown>;
}

export interface ParsedInputFile {
	absolutePath: string;
	rawText: string;
	body: string;
	frontmatter: Record<string, unknown>;
	firstHeading?: string;
	basename: string;
}

export interface ResolvedDestinationBase {
	alias: string;
	sourceUrl: string;
}

export interface ResolvedPageDestination extends ResolvedDestinationBase {
	destinationType: "page";
	pageId: string;
}

export interface ResolvedDataSourceDestination extends ResolvedDestinationBase {
	destinationType: "data_source";
	dataSourceId: string;
}

export type ResolvedDestination =
	ResolvedPageDestination | ResolvedDataSourceDestination;

export interface TemplateDescriptor {
	id: string;
	name: string;
	isDefault: boolean;
}

export type WritablePropertyType =
	| "title"
	| "rich_text"
	| "number"
	| "select"
	| "multi_select"
	| "status"
	| "date"
	| "people"
	| "relation"
	| "checkbox"
	| "url"
	| "email"
	| "phone_number"
	| "files";

export interface PropertySchema {
	relation?: {
		data_source_id?: string;
		type?: string;
		single_property?: object;
		dual_property?: {
			synced_property_id?: string;
			synced_property_name?: string;
		};
	};
	rollup?: {
		relation_property_id?: string;
		rollup_property_id?: string;
		function?: string;
	};
	id?: string;
	name: string;
	type: string;
	writable: boolean;
}

export interface DataSourceSchemaSnapshot {
	id: string;
	title: string;
	titlePropertyName: string;
	properties: Record<string, PropertySchema>;
}

export interface PageSnapshot {
	id: string;
	url: string;
	title?: string;
	parent?: { page_id?: string; data_source_id?: string };
}

export interface MarkdownReadResult {
	markdown: string;
	raw: Record<string, unknown>;
	truncated: boolean;
	unknownBlockIds: string[];
}

export interface CreatePageInput {
	parent: { page_id?: string; data_source_id?: string };
	properties: Record<string, unknown>;
	markdown?: string;
	template?: { type: "default" } | { type: "template_id"; template_id: string };
}

export interface PageUpdateInput {
	pageId: string;
	properties?: Record<string, unknown>;
	recordClientErrorAsFailure?: boolean;
}

export interface MarkdownPatchInput {
	pageId: string;
	command: "replace_content" | "update_content";
	newMarkdown?: string;
	contentUpdates?: ContentUpdate[];
	maxAttempts?: number;
	recordClientErrorAsFailure?: boolean;
}

export interface SearchPageOptions {
	dataSourceId?: string;
	titleProperty?: string;
	exactTitle?: string;
	query?: string;
}

export interface NotionApi {
	resolveDestination(
		destination: DestinationConfig,
	): Promise<ResolvedDestination>;
	retrievePage(pageId: string): Promise<PageSnapshot>;
	retrieveDataSource(dataSourceId: string): Promise<DataSourceSchemaSnapshot>;
	listTemplates(dataSourceId: string): Promise<TemplateDescriptor[]>;
	searchPage(options: SearchPageOptions): Promise<PageSnapshot | null>;
	createPageWithMarkdown(input: CreatePageInput): Promise<PageSnapshot>;
	updatePageProperties(input: PageUpdateInput): Promise<PageSnapshot>;
	readPageMarkdown(pageId: string): Promise<MarkdownReadResult>;
	patchPageMarkdown(input: MarkdownPatchInput): Promise<void>;
}

export interface PublishSummary {
	destinationAlias: string;
	dryRun: boolean;
	mode: PublishMode;
	resolvedDestination: ResolvedDestination;
	pageId?: string;
	pageUrl?: string;
	title?: string;
	propertiesApplied: Record<string, unknown>;
	templateUsed?: string;
	finalMarkdownReadback?: MarkdownReadResult;
	// Present on live runs that perform a readback; absent on dry runs, which
	// stay read-only and gain no verification (PR-3).
	verification?: WriteVerification;
	warnings: string[];
}
