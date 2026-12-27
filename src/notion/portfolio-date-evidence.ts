import { activeSource } from "./build-source-list.js";
import {
	selectorEvidence,
	ambiguousInventoryId,
	sameTitleEvidence,
	hydrationPreview,
	projectParent,
} from "./local-portfolio-control-tower-live.js";
import { isDeepStrictEqual } from "node:util";
import { snapshotRevision } from "./snapshot-revision.js";
import { normalizedReferenceId, validReference } from "./identity-fragment.js";
import type { DirectNotionClient } from "./direct-notion-client.js";
import type { DataSourcePageRef } from "./local-portfolio-control-tower-live.js";
import {
	activityDate,
	inlineSelector,
} from "../portfolio-audit/portfolio-truth.js";
import {
	incompleteEnvelope,
	markedPayload,
	propertyKey,
} from "./property-evidence.js";
import type { NotionPageProperty } from "./local-portfolio-control-tower-live.js";

type Columns = Record<
	string,
	{ type: string; name?: string; id?: string; writable?: boolean }
>;
export function verifiedColumn(
	columns: Columns,
	name: string,
	cell: NotionPageProperty | undefined,
	type: string,
) {
	const column = columns[name];
	return (
		column?.type === type &&
		column.writable !== false &&
		(column.name === undefined || column.name === name) &&
		typeof column.id === "string" &&
		!!column.id.trim() &&
		!markedPayload(column) &&
		cell?.type === type &&
		propertyKey(column.id) === propertyKey(cell.id) &&
		!markedPayload(cell) &&
		Object.keys(cell).every(
			(k) =>
				(["relation", "rich_text", "title"].includes(type) &&
					k === "has_more" &&
					cell.has_more === false) ||
				["id", "type", type, "request_status"].includes(k),
		)
	);
}
// null denotes a verified empty date. An unreadable or ranged date cannot be replaced.
export function destinationDate(
	columns: Columns,
	name: string,
	cell: NotionPageProperty | undefined,
	at: string,
) {
	if (!verifiedColumn(columns, name, cell, "date")) return undefined;
	if (cell?.date === null) return null;
	if (
		!cell?.date ||
		typeof cell.date !== "object" ||
		Array.isArray(cell.date) ||
		!("end" in cell.date) ||
		cell.date.end !== null
	)
		return undefined;
	return activityDate(cell.date.start, undefined, [at]) ?? undefined;
}

export function sourceDay(
	cell: NotionPageProperty | undefined,
	at: string,
	revision?: string,
) {
	return cell?.type === "date" && !markedPayload(cell)
		? (activityDate(cell.date?.start, undefined, [at, revision ?? at]) ?? "")
		: "";
}

// Notion offers no conditional page update. Narrow the race and surface conflicts.
export class DestinationConflict extends Error {}
export async function confirmPage(
	api: DirectNotionClient,
	page: DataSourcePageRef,
	source: string,
	fields: string[],
	columns: Columns,
	onDispute?: () => void,
) {
	const titles = (properties: Record<string, unknown>) =>
		Object.keys(properties).filter(
			(k) => (properties[k] as { type?: unknown } | null)?.type === "title",
		);
	const selectors = titles(page.properties);

	const key = selectors[0];
	const title = key ? page.properties[key] : undefined;
	const preview = hydrationPreview(page);
	const hydrated = preview !== undefined;
	const full =
		hydrated && title?.id
			? await api.retrieveFullTitle(page.id, title.id)
			: undefined;
	const now = await api.retrievePageState(page.id);
	if (
		!now?.properties ||
		["Local Path", "Project Key"].some(
			(name) => !isDeepStrictEqual(page.properties[name], now.properties[name]),
		) ||
		!isDeepStrictEqual(selectors, titles(now.properties)) ||
		!key ||
		!sameTitleEvidence(hydrated ? preview : title, now.properties[key]) ||
		(hydrated && !sameTitleEvidence(title, { ...title, title: full }))
	)
		onDispute?.();
	if (incompleteEnvelope(now))
		throw new DestinationConflict("Incomplete destination");
	const refreshed = titles(now.properties);
	const required = [
		...fields,
		...(fields.includes("Last Meaningful Work") ? ["Last Active"] : []),
	];
	// Compare only cells already authorized by the caller's schema-specific
	// plan. Independent build updates need no portfolio alias to identify a page.
	const at = new Date().toISOString();
	const identity = fields.some(
		(k) => k !== "Last Build Session Date" && k !== "Build Sessions",
	);
	const unresolvedIdentity =
		identity &&
		(["Project Key", "Local Path"] as const).some((name) => {
			if (!Object.hasOwn(columns, name))
				return (
					Object.hasOwn(page.properties, name) ||
					Object.hasOwn(now.properties, name)
				);
			return (
				!verifiedColumn(columns, name, page.properties[name], "rich_text") ||
				!inlineSelector(page, name).complete
			);
		});
	const unique = (name: string) => {
		const id = propertyKey(columns[name]?.id);
		return (
			!!id &&
			!ambiguousInventoryId(page, id, source, name, columns[name]?.type) &&
			[columns, page.properties, now.properties].every((properties) =>
				Object.entries(properties).every(
					([other, value]) =>
						other === name ||
						propertyKey((value as { id?: unknown } | null)?.id) !== id,
				),
			)
		);
	};
	const present = (name: string) => {
		const cell = page.properties[name];
		if (
			!Object.hasOwn(page.properties, name) ||
			!Object.hasOwn(now.properties, name) ||
			!cell ||
			!verifiedColumn(columns, name, cell, cell.type)
		)
			return false;
		if (name === "Last Active" || name === "Last Build Session Date")
			return destinationDate(columns, name, cell, at) !== undefined;
		if (name === "Last Meaningful Work")
			return (
				cell.type === "rich_text" &&
				Array.isArray(cell.rich_text) &&
				cell.rich_text.length === 0
			);
		switch (cell.type) {
			case "date":
				return cell.date === null;
			case "rich_text":
				return (
					Array.isArray(cell.rich_text) &&
					(cell.rich_text.length === 0 ||
						(name === "Local Path" && inlineSelector(page, name).complete))
				);
			case "select":
				return cell.select === null;
			case "number":
				return cell.number === null;
			case "relation":
				return (
					name === "Build Sessions" &&
					cell.has_more === false &&
					Array.isArray(cell.relation) &&
					cell.relation.every((item) => !!normalizedReferenceId(item?.id))
				);
			default:
				return false;
		}
	};
	if (
		unresolvedIdentity ||
		selectors.length !== 1 ||
		refreshed.length !== 1 ||
		!key ||
		refreshed[0] !== key ||
		!title ||
		!unique(key) ||
		required.some((name) => !unique(name)) ||
		(identity &&
			["Local Path", "Project Key"].some(
				(name) => Object.hasOwn(columns, name) && !unique(name),
			)) ||
		!verifiedColumn(columns, key, title, "title") ||
		markedPayload(title) ||
		(title.has_more !== undefined && title.has_more !== false) ||
		!Array.isArray(title.title) ||
		!title.title.length ||
		(hydrated
			? !sameTitleEvidence(title, { ...title, title: full }) ||
				!sameTitleEvidence(preview, now.properties[key])
			: title.title.length >= 25 ||
				now.title !== page.title ||
				!sameTitleEvidence(title, now.properties[key])) ||
		title.title.some((fragment) => !validReference(fragment)) ||
		!page.title.trim() ||
		title.title.map((fragment) => fragment.plain_text).join("") !==
			page.title ||
		!fields.length ||
		required.some((name) => !present(name)) ||
		!normalizedReferenceId(source) ||
		normalizedReferenceId(now.parentDataSourceId) !==
			normalizedReferenceId(source) ||
		now.parentType !== "data_source_id" ||
		(now.rawParent !== undefined && !projectParent(now.rawParent, source)) ||
		!activeSource(now.archived, now.inTrash) ||
		!normalizedReferenceId(page.id) ||
		normalizedReferenceId(now.id) !== normalizedReferenceId(page.id) ||
		!snapshotRevision(page.lastEditedTime) ||
		now.lastEditedTime !== page.lastEditedTime ||
		(identity &&
			(["Project Key", "Local Path"] as const).some(
				(name) =>
					!isDeepStrictEqual(
						selectorEvidence(page, name),
						selectorEvidence(
							{ properties: now.properties as DataSourcePageRef["properties"] },
							name,
						),
					),
			)) ||
		required.some((name) => {
			const original = page.properties[name],
				current = now.properties[name] as NotionPageProperty | undefined;
			return (
				!current ||
				!original ||
				!isDeepStrictEqual(
					{ ...original, id: propertyKey(original.id) },
					{ ...current, id: propertyKey(current.id) },
				)
			);
		})
	)
		throw new DestinationConflict(
			"Project changed or could not be verified before update. Refresh the inventory.",
		);
}
