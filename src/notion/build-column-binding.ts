import type { Client } from "@notionhq/client";
import type { DataSourcePageRef } from "./local-portfolio-control-tower-live.js";
import { linked } from "./build-source-reader.js";
import { normalizedReferenceId } from "./identity-fragment.js";
import { markedPayload, propertyKey } from "./property-evidence.js";
import { classification } from "./source-cell-evidence.js";
import { verifiedColumn } from "./portfolio-date-evidence.js";
type Column = {
	id: string;
	type: string;
	name?: string;
	select?: { options?: { id: string; name: string }[] };
	relation?: {
		data_source_id?: string;
		type?: string;
		dual_property?: { synced_property_id?: string };
		single_property?: object;
	};
};
function validId(id: unknown) {
	if (typeof id !== "string" || !id.trim()) return false;
	try {
		const decoded = decodeURIComponent(propertyKey(id));
		return decoded.trim() === decoded && !!decoded;
	} catch {
		return false;
	}
}
function verifiedSourceDate(
	...[columns, name, cell, type]: Parameters<typeof verifiedColumn>
) {
	if (!cell || cell.has_more !== false)
		return verifiedColumn(columns, name, cell, type);
	const copy = { ...cell };
	Reflect.deleteProperty(copy, "has_more");
	return verifiedColumn(columns, name, copy, type);
}
function completeDescriptor(value: unknown): boolean {
	if (!value || typeof value !== "object") return true;
	if (
		("has_more" in value && value.has_more !== false) ||
		("next_cursor" in value && value.next_cursor !== null)
	)
		return false;
	return Object.values(value).every(completeDescriptor);
}
function projected(column: unknown, type: string) {
	if (
		!column ||
		typeof column !== "object" ||
		Array.isArray(column) ||
		!completeDescriptor(column) ||
		markedPayload(column)
	)
		return false;
	const fields = column as Record<string, unknown>;
	return (
		fields.type === type &&
		(!("writable" in fields) || typeof fields.writable === "boolean") &&
		(!(type in fields) ||
			(!!fields[type] &&
				typeof fields[type] === "object" &&
				!Array.isArray(fields[type]))) &&
		Object.keys(fields).every(
			(k) =>
				k === type ||
				(type === "select" && k === "selectionOptions") ||
				[
					"id",
					"type",
					"name",
					"description",
					"object",
					"request_status",
					"writable",
				].includes(k),
		)
	);
}
function completeSchema(schema: unknown) {
	if (!schema || typeof schema !== "object" || Array.isArray(schema))
		return false;
	const { properties, ...envelope } = schema as Record<string, unknown>;
	return (
		!!properties &&
		typeof properties === "object" &&
		!Array.isArray(properties) &&
		Object.getPrototypeOf(properties) === Object.prototype &&
		Object.values(properties).every(
			(c) =>
				c &&
				typeof c === "object" &&
				!Array.isArray(c) &&
				validId(c.id) &&
				typeof c.type === "string" &&
				!!c.type.trim(),
		) &&
		(!("object" in envelope) || envelope.object === "data_source") &&
		!markedPayload(envelope) &&
		(!("has_more" in envelope) || envelope.has_more === false) &&
		envelope.next_cursor == null &&
		(!("archived" in envelope) || envelope.archived === false) &&
		(!("in_trash" in envelope) || envelope.in_trash === false)
	);
}
async function columns(sdk: Client, id: string) {
	if (!normalizedReferenceId(id)) throw new Error("Invalid source identifier");
	const schema = await sdk.request<{
		id: string;
		properties: Record<string, Column>;
	}>({ method: "get", path: "data_sources/" + id });
	const { properties, ...envelope } = structuredClone(schema);
	if (!completeSchema(schema)) throw new Error("Invalid schema envelope");
	if (
		!normalizedReferenceId(id) ||
		normalizedReferenceId(schema.id) !== normalizedReferenceId(id) ||
		markedPayload(envelope) ||
		!properties ||
		typeof properties !== "object" ||
		Array.isArray(properties)
	)
		throw new Error("Invalid source schema");
	return (name: string, type: string) => {
		const c = properties[name];
		if (
			!c ||
			c.type !== type ||
			typeof c.id !== "string" ||
			!validId(c.id) ||
			Object.keys(c).some(
				(k) =>
					k !== type &&
					![
						"id",
						"name",
						"description",
						"object",
						"type",
						"request_status",
					].includes(k),
			) ||
			!projected(c, type) ||
			markedPayload(c) ||
			(c.name !== undefined && c.name !== name) ||
			Object.values(properties).filter(
				(other) => propertyKey(other?.id) === propertyKey(c.id),
			).length !== 1
		)
			return undefined;
		return c;
	};
}
async function buildBindings(
	sdk: Client,
	projectId: string,
	buildId: string,
	eventId: string | undefined,
	failures: string[],
	directEvents?: {
		id: string;
		properties: Record<
			string,
			{
				id?: string;
				type: string;
				name?: string;
				select?: Column["select"];
				selectionOptions?: { id: string; name: string }[];
				relation?: { data_source_id?: string };
			}
		>;
	},
	directBuild?: import("../types.js").DataSourceSchemaSnapshot,
) {
	// Snapshot both direct readers before starting any asynchronous SDK work.
	directEvents = structuredClone(directEvents);
	directBuild = structuredClone(directBuild);
	const [build, event] = await Promise.all(
		[
			columns(sdk, buildId),
			eventId === undefined ? undefined : columns(sdk, eventId),
		].map(async (read, i) =>
			read?.catch(() => {
				const failure = ["SDK session schema", "SDK event schema"][i]!;
				if (!failures.includes(failure)) failures.push(failure);
				return undefined;
			}),
		),
	);
	const session = build?.("Session Date", "date"),
		signal = event?.("Signal Type", "select"),
		occurred = event?.("Occurred At", "date");
	const options = signal?.select?.options;
	function agrees(name: string, column: Column | undefined) {
		if (!directEvents) return true;
		const direct = directEvents.properties[name];
		return (
			!!column &&
			!!direct &&
			Object.values(directEvents.properties).filter(
				(other) => propertyKey(other?.id) === propertyKey(column.id),
			).length === 1 &&
			projected(direct, column.type) &&
			!markedPayload(direct) &&
			(direct.name === undefined || direct.name === name) &&
			direct.type === column.type &&
			propertyKey(direct.id) === propertyKey(column.id) &&
			(name !== "Local Project" ||
				normalizedReferenceId(direct.relation?.data_source_id) ===
					normalizedReferenceId(projectId))
		);
	}
	const buildProject = build?.("Local Project", "relation"),
		eventProject = event?.("Local Project", "relation");
	const directLocal = directBuild?.properties?.["Local Project"];
	const consistent =
		directBuild === undefined ||
		(completeSchema(directBuild) &&
			!!directLocal &&
			Object.values(directBuild.properties).filter(
				(other) => propertyKey(other?.id) === propertyKey(directLocal.id),
			).length === 1 &&
			!!buildProject &&
			projected(directLocal, "relation") &&
			!markedPayload(directLocal) &&
			normalizedReferenceId(directBuild.id) ===
				normalizedReferenceId(buildId) &&
			directLocal.type === "relation" &&
			(directLocal.name === undefined ||
				directLocal.name === "Local Project") &&
			propertyKey(directLocal.id) === propertyKey(buildProject.id) &&
			normalizedReferenceId(directLocal.relation?.data_source_id) ===
				normalizedReferenceId(projectId));
	function local(column: Column | undefined, row: DataSourcePageRef) {
		return (
			!!column &&
			normalizedReferenceId(column.relation?.data_source_id) ===
				normalizedReferenceId(projectId) &&
			propertyKey(column.id) ===
				propertyKey(row.properties["Local Project"]?.id)
		);
	}
	function dates(
		id: string,
		sessions: DataSourcePageRef[],
		events: DataSourcePageRef[],
	) {
		return (
			!!build &&
			!!normalizedReferenceId(id) &&
			!!normalizedReferenceId(projectId) &&
			consistent &&
			normalizedReferenceId(projectId) !== normalizedReferenceId(buildId) &&
			(eventId === undefined
				? events.length === 0
				: !!event &&
					normalizedReferenceId(eventId) !== normalizedReferenceId(projectId) &&
					normalizedReferenceId(eventId) !== normalizedReferenceId(buildId)) &&
			(directEvents === undefined ||
				(completeSchema(directEvents) &&
					!!eventId &&
					normalizedReferenceId(directEvents.id) ===
						normalizedReferenceId(eventId))) &&
			(!events.length || agrees("Local Project", eventProject)) &&
			sessions.every((row) => local(buildProject, row)) &&
			events.every((row) => local(eventProject, row)) &&
			sessions.every(
				(row) =>
					!linked(row, id) ||
					(!!session &&
						(!directBuild ||
							(Object.values(directBuild.properties).filter(
								(other) => propertyKey(other?.id) === propertyKey(session.id),
							).length === 1 &&
								projected(directBuild.properties["Session Date"], "date") &&
								verifiedSourceDate(
									directBuild.properties,
									"Session Date",
									row.properties["Session Date"],
									"date",
								))) &&
						verifiedSourceDate(
							{ "Session Date": session },
							"Session Date",
							row.properties["Session Date"],
							"date",
						)),
			) &&
			events.every((row) => {
				if (!linked(row, id)) return true;
				const found = classification(row.properties["Signal Type"]);
				if (
					!found ||
					!agrees("Signal Type", signal) ||
					!signal ||
					propertyKey(signal.id) !== found.id
				)
					return false;
				const direct = directEvents?.properties["Signal Type"];
				const lists = [options];
				if (direct && !("select" in direct) && !("selectionOptions" in direct))
					return false;
				if (direct && "select" in direct) lists.push(direct.select?.options);
				if (direct && "selectionOptions" in direct)
					lists.push(direct.selectionOptions);
				return (
					lists.every((list) => {
						if (
							!Array.isArray(list) ||
							Array.from(list).some(
								(o) =>
									!validId(o?.id) ||
									typeof o?.name !== "string" ||
									!o.name.trim() ||
									o.name.trim() !== o.name,
							)
						)
							return false;
						const key = (v: string) =>
							v.normalize("NFKC").toUpperCase().toLowerCase();
						const matches = list.filter(
							(o) =>
								propertyKey(o.id) === found.option ||
								key(o.name) === key(found.name),
						);
						return (
							matches.length === 1 &&
							matches[0]?.name === found.name &&
							propertyKey(matches[0].id) === found.option
						);
					}) &&
					(found.name !== "Workflow Run" ||
						(!!occurred &&
							agrees("Occurred At", occurred) &&
							verifiedSourceDate(
								{ "Occurred At": occurred },
								"Occurred At",
								row.properties["Occurred At"],
								"date",
							)))
				);
			})
		);
	}
	return { dates };
}
// One reader per command. Every observed schema must support the candidate,
// even when a later response returns to its initial shape.
export function bindingReader(...args: Parameters<typeof buildBindings>) {
	type Binding = Awaited<ReturnType<typeof buildBindings>>;
	const seen: Binding[] = [];
	let failed = false;
	let pending = 0;
	return async () => {
		try {
			pending++;
			const current = await buildBindings(...args);
			seen.push(current);
			return {
				dates: (...values: Parameters<Binding["dates"]>) =>
					!pending &&
					!failed &&
					seen.every((schema) => schema.dates(...values)),
			};
		} catch (error) {
			failed = true;
			throw error;
		} finally {
			pending--;
		}
	};
}
