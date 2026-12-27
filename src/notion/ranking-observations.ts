import { isDeepStrictEqual } from "node:util";
import type { DataSourcePageRef } from "./local-portfolio-control-tower-live.js";
import { completeBuildLinks } from "./build-source-reader.js";
import { normalizedReferenceId } from "./identity-fragment.js";

// This is a veto over complete enumerations, never a positive proof of a date.
// Independent callers still validate schema, membership, ranking and witnesses.
export function rankingObservations(
	initial: DataSourcePageRef[],
	kind: "session" | "event",
	parents = new Map<string, string>(),
) {
	function collect(rows: DataSourcePageRef[]) {
		if (!completeBuildLinks(rows)) return;
		const ids = new Set<string>();
		const owners = new Map<string, Map<string, unknown>>();
		for (const row of rows) {
			const id = normalizedReferenceId(row.id);
			if (!id || ids.has(id)) return;
			ids.add(id);
			const prior = parents.get(id);
			if (prior && prior !== kind) parents.set(id, "conflict");
			else parents.set(id, kind);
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
	const membership = new Set<string>(),
		gained = new Set<string>();
	function mark(
		row: { properties: Record<string, unknown> },
		changed: boolean,
	) {
		if (!completeBuildLinks([row as DataSourcePageRef])) {
			invalid = true;
			return;
		}
		const refs = (
			row.properties["Local Project"] as { relation?: unknown } | null
		)?.relation;
		if (!Array.isArray(refs)) {
			invalid = true;
			return;
		}
		for (const ref of refs) {
			const id = normalizedReferenceId(ref?.id);
			if (!id) {
				invalid = true;
				return;
			}
			disputed.add(id);
			if (changed) membership.add(id);
		}
	}
	return {
		invalidate() {
			invalid = true;
		},
		witness(
			row: DataSourcePageRef,
			current:
				| Awaited<
						ReturnType<
							import("./direct-notion-client.js").DirectNotionClient["retrievePageState"]
						>
				  >
				| undefined,
			member = false,
		) {
			const after = current && { ...row, properties: current.properties };
			const moved =
				!member ||
				!after ||
				!isDeepStrictEqual(
					row.properties["Local Project"],
					after.properties["Local Project"],
				);
			if (
				moved ||
				!current ||
				current.lastEditedTime !== row.lastEditedTime ||
				!isDeepStrictEqual(
					row.properties[kind === "session" ? "Session Date" : "Occurred At"],
					current.properties[
						kind === "session" ? "Session Date" : "Occurred At"
					],
				) ||
				(kind === "session" &&
					row.properties["Session Date"]?.date === null &&
					row.createdTime !== current.createdTime) ||
				(kind === "event" &&
					!isDeepStrictEqual(
						row.properties["Signal Type"],
						current.properties["Signal Type"],
					))
			) {
				mark(row, moved);
				if (after) mark(after, moved);
			}
		},
		membershipConflict(project: string, dual = true) {
			const id = normalizedReferenceId(project);
			return (
				invalid ||
				!id ||
				[...parents.values()].includes("conflict") ||
				membership.has(id) ||
				(dual && gained.has(id))
			);
		},
		observe(rows: DataSourcePageRef[]) {
			if (invalid || !original) return;
			const current = collect(rows);
			if (!current) {
				invalid = true;
				return;
			}
			for (const owner of new Set([...original.keys(), ...current.keys()])) {
				const before = original.get(owner),
					after = current.get(owner);
				if (after && [...after.keys()].some((id) => !before?.has(id)))
					gained.add(owner);
				if (before && [...before.keys()].some((id) => !after?.has(id)))
					membership.add(owner);
				if (!isDeepStrictEqual(original.get(owner), current.get(owner)))
					disputed.add(owner);
			}
		},
		conflicts(project: string) {
			const owner = normalizedReferenceId(project);
			return (
				invalid ||
				[...parents.values()].includes("conflict") ||
				!owner ||
				disputed.has(owner)
			);
		},
	};
}
