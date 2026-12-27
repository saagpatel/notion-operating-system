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
function validRelation(r: Column["relation"], to: string) {
	if (
		!r ||
		markedPayload(r) ||
		!normalizedReferenceId(to) ||
		normalizedReferenceId(r.data_source_id) !== normalizedReferenceId(to)
	)
		return false;
	if (r.type === "single_property")
		return (
			!("dual_property" in r) &&
			!!r.single_property &&
			typeof r.single_property === "object" &&
			!Array.isArray(r.single_property) &&
			Object.keys(r.single_property).length === 0
		);
	return (
		r.type === "dual_property" &&
		!("single_property" in r) &&
		validId(r.dual_property?.synced_property_id)
	);
}
async function columns(sdk: Client, id: string) {
	const schema = await sdk.request<{
		id: string;
		properties: Record<string, Column>;
	}>({ method: "get", path: "data_sources/" + id });
	const { properties, ...envelope } = structuredClone(schema);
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
	links: boolean,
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
	const [build, event, project] = await Promise.all(
		[
			columns(sdk, buildId),
			eventId ? columns(sdk, eventId) : undefined,
			links ? columns(sdk, projectId) : undefined,
		].map(async (read, i) =>
			read?.catch(() => {
				const failure = [
					"SDK session schema",
					"SDK event schema",
					"SDK project schema",
				][i]!;
				if (!failures.includes(failure)) failures.push(failure);
				return undefined;
			}),
		),
	);
	const session = build?.("Session Date", "date"),
		signal = event?.("Signal Type", "select"),
		occurred = event?.("Occurred At", "date"),
		target = project?.("Build Sessions", "relation"),
		relation = target?.relation;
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
	const directLocal = directBuild?.properties["Local Project"];
	const consistent =
		!directBuild ||
		(!!directLocal &&
			Object.values(directBuild.properties).filter(
				(other) => propertyKey(other?.id) === propertyKey(directLocal.id),
			).length === 1 &&
			!!buildProject &&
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
			(!eventId || !!event) &&
			(!directEvents ||
				normalizedReferenceId(directEvents.id) ===
					normalizedReferenceId(eventId)) &&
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
								verifiedColumn(
									directBuild.properties,
									"Session Date",
									row.properties["Session Date"],
									"date",
								))) &&
						verifiedColumn(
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
							list.some(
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
							verifiedColumn(
								{ "Occurred At": occurred },
								"Occurred At",
								row.properties["Occurred At"],
								"date",
							)))
				);
			})
		);
	}
	function paired(
		id: string,
		sessions: DataSourcePageRef[],
		destinationId: unknown,
		outgoing: string[],
		direct: Column["relation"],
	) {
		if (
			!build ||
			!sessions.every((row) => local(buildProject, row)) ||
			!validRelation(buildProject?.relation, projectId) ||
			!validRelation(direct, buildId) ||
			!validRelation(relation, buildId) ||
			!validId(destinationId) ||
			!normalizedReferenceId(id) ||
			(directBuild && !validRelation(directLocal?.relation, projectId)) ||
			!target ||
			!relation ||
			!direct ||
			direct.type !== relation.type ||
			normalizedReferenceId(direct.data_source_id) !==
				normalizedReferenceId(buildId) ||
			(relation.type === "dual_property" &&
				("single_property" in direct ||
					propertyKey(direct.dual_property?.synced_property_id) !==
						propertyKey(relation.dual_property?.synced_property_id))) ||
			(relation.type === "single_property" &&
				("dual_property" in direct ||
					!direct.single_property ||
					typeof direct.single_property !== "object" ||
					Array.isArray(direct.single_property))) ||
			propertyKey(target.id) !== propertyKey(destinationId) ||
			normalizedReferenceId(relation.data_source_id) !==
				normalizedReferenceId(buildId)
		)
			return false;
		const source = buildProject;
		const reverse = source?.relation?.dual_property?.synced_property_id;
		if (!source?.relation || !consistent) return false;
		if (directBuild) {
			const observed = directLocal?.relation;
			if (
				!observed ||
				observed.type !== source.relation.type ||
				"dual_property" in observed !== "dual_property" in source.relation ||
				"single_property" in observed !==
					"single_property" in source.relation ||
				propertyKey(observed.dual_property?.synced_property_id) !==
					propertyKey(reverse)
			)
				return false;
		}
		if (relation.type === "single_property")
			return (
				!!relation.single_property &&
				!relation.dual_property &&
				((source.relation.type === "single_property" &&
					!!source.relation.single_property &&
					!source.relation.dual_property) ||
					(source.relation.type === "dual_property" &&
						!source.relation.single_property &&
						!!source.relation.dual_property?.synced_property_id &&
						propertyKey(source.relation.dual_property.synced_property_id) !==
							propertyKey(target.id)))
			);
		const included = new Set(outgoing?.map(normalizedReferenceId));
		if (
			outgoing &&
			(included.has(undefined) ||
				included.size !== outgoing.length ||
				included.size !== sessions.filter((row) => linked(row, id)).length ||
				sessions.some(
					(row) =>
						linked(row, id) && !included.has(normalizedReferenceId(row.id)),
				))
		)
			return false;

		return (
			relation.type === "dual_property" &&
			!relation.single_property &&
			!!source &&
			source.relation?.type === "dual_property" &&
			!source.relation.single_property &&
			propertyKey(source.relation.dual_property?.synced_property_id) ===
				propertyKey(target.id) &&
			propertyKey(relation.dual_property?.synced_property_id) ===
				propertyKey(source.id) &&
			sessions.some((row) => linked(row, id))
		);
	}
	return { dates, paired, dual: relation?.type === "dual_property" };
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
				dual: current.dual,
				dates: (...values: Parameters<Binding["dates"]>) =>
					!pending &&
					!failed &&
					seen.every((schema) => schema.dates(...values)),
				paired: (...values: Parameters<Binding["paired"]>) =>
					!pending &&
					!failed &&
					seen.every((schema) => schema.paired(...values)),
			};
		} catch (error) {
			failed = true;
			throw error;
		} finally {
			pending--;
		}
	};
}
