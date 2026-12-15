import type { DirectNotionClient } from "./direct-notion-client.js";
import type { ActionRequestRecord } from "./local-portfolio-governance.js";
import { toActionRequestRecord } from "./local-portfolio-governance-live.js";
import { hydrateCompleteRelationProperties } from "./local-portfolio-control-tower-live.js";

// Notion can truncate people properties at 25 without a has_more flag.
export function requireCompleteApprovalPeople(page: {
	properties: Record<string, unknown>;
}) {
	for (const name of ["Requested By", "Approver"]) {
		const property = page.properties?.[name] as
			| import("./local-portfolio-control-tower-live.js").NotionPageProperty
			| undefined;
		if (
			!property ||
			property.type !== "people" ||
			!Array.isArray(property.people) ||
			property.has_more ||
			property.people.length >= 25 ||
			property.people.some((person) => !person.id)
		) {
			throw new RequestChangedAfterExecutionError(
				"Approval people list is incomplete.",
			);
		}
	}
}

export class RequestChangedAfterExecutionError extends Error {}

export function canonicalRequest(request: ActionRequestRecord) {
	// Data-source queries trim titles, while direct page reads preserve whitespace.
	return { ...request, title: request.title.trim() };
}

export async function requireUnchangedRequest(
	api: DirectNotionClient,
	request: ActionRequestRecord,
	sourceId: string,
) {
	const page = await api.retrievePageState(request.id);
	const normalize = (id: string) => id.replace(/-/g, "").toLowerCase();
	if (
		page.archived ||
		!page.parentDataSourceId ||
		normalize(page.parentDataSourceId) !== normalize(sourceId)
	) {
		throw new RequestChangedAfterExecutionError(
			"Request is no longer active in its source.",
		);
	}
	requireCompleteApprovalPeople(page);
	const [hydrated] = await hydrateCompleteRelationProperties(api, [
		page as unknown as import("./local-portfolio-control-tower-live.js").DataSourcePageRef,
	]);
	if (
		!hydrated ||
		JSON.stringify(canonicalRequest(toActionRequestRecord(hydrated))) !==
			JSON.stringify(canonicalRequest(request))
	) {
		throw new RequestChangedAfterExecutionError(
			"Request changed during execution.",
		);
	}
}
