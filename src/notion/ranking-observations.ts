import { isDeepStrictEqual } from "node:util";
import type { DataSourcePageRef } from "./local-portfolio-control-tower-live.js";
import { completeBuildLinks } from "./build-source-reader.js";
import { normalizedReferenceId } from "./identity-fragment.js";

// This is a veto over complete enumerations, never a positive proof of a date.
// Independent callers still validate schema, membership, ranking and witnesses.
export function rankingObservations(
	initial: DataSourcePageRef[],
	kind: "session" | "event",
) {
	function collect(rows: DataSourcePageRef[]) {
		if (!completeBuildLinks(rows)) return;
		const ids = new Set<string>();
		const owners = new Map<string, Map<string, unknown>>();
		for (const row of rows) {
			const id = normalizedReferenceId(row.id);
			if (!id || ids.has(id)) return;
			ids.add(id);
			const relation = row.properties["Local Project"]!;
			const observed = structuredClone({
				revision: row.lastEditedTime,
				relation,
				...(kind === "session"
					? { created: row.createdTime, date: row.properties["Session Date"] }
					: {
							date: row.properties["Occurred At"],
							signal: row.properties["Signal Type"],
						}),
			});
			for (const ref of relation.relation!) {
				const owner = normalizedReferenceId(ref.id);
				if (!owner) return;
				const group = owners.get(owner) ?? new Map<string, unknown>();
				group.set(id, observed);
				owners.set(owner, group);
			}
		}
		return owners;
	}
	const original = collect(initial);
	const disputed = new Set<string>();
	let invalid = !original;
	return {
		observe(rows: DataSourcePageRef[]) {
			if (invalid || !original) return;
			const current = collect(rows);
			if (!current) {
				invalid = true;
				return;
			}
			for (const owner of new Set([...original.keys(), ...current.keys()])) {
				if (!isDeepStrictEqual(original.get(owner), current.get(owner)))
					disputed.add(owner);
			}
		},
		conflicts(project: string) {
			const owner = normalizedReferenceId(project);
			return invalid || !owner || disputed.has(owner);
		},
	};
}
