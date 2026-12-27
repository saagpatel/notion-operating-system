import { sourceParent } from "./build-source-list.js";
import {
	linked,
	activeSource,
	readBuildSources,
	completeRanking,
	completeBuildLinks,
} from "./build-source-reader.js";
import { AppError } from "../utils/errors.js";
import { isDeepStrictEqual } from "node:util";
import { normalizedReferenceId } from "./identity-fragment.js";
import type { DirectNotionClient } from "./direct-notion-client.js";
import type { DataSourcePageRef } from "./local-portfolio-control-tower-live.js";
import { compareInstants, snapshotRevision } from "./snapshot-revision.js";
import { classification, sourceCell } from "./source-cell-evidence.js";
import { markedPayload, propertyKey } from "./property-evidence.js";
import {
	verifiedColumn,
	sourceDay,
	destinationDate,
} from "./portfolio-date-evidence.js";
import { activityDate } from "../portfolio-audit/portfolio-truth.js";

type Columns = Parameters<typeof destinationDate>[0];
export function createdFallback(
	row: DataSourcePageRef,
	columns: Columns,
	at: string,
) {
	if (!sourceCell(columns, "Session Date")) return "";
	return destinationDate(
		columns,
		"Session Date",
		row.properties["Session Date"],
		at,
	) === null && snapshotRevision(row.createdTime)
		? (activityDate(row.createdTime, undefined, [at]) ?? "")
		: "";
}
type Watch = ReturnType<
	typeof import("./ranking-observations.js").rankingObservations
>;
async function unchanged(
	api: DirectNotionClient,
	row: DataSourcePageRef,
	source: string,
	fields: string[],
	checkCreation = false,
	onDateChange?: () => void,
	onMembershipChange?: () => void,
	watch?: Watch,
) {
	if (
		!normalizedReferenceId(row.id) ||
		!normalizedReferenceId(source) ||
		!snapshotRevision(row.lastEditedTime)
	)
		return false;
	let current;
	try {
		current = await api.retrievePageState(row.id);
	} catch (error) {
		watch?.witness(row, undefined);
		if (error instanceof AppError && error.details?.status === 404)
			return undefined;
		throw error;
	}
	if (
		onDateChange &&
		(!isDeepStrictEqual(
			sourceCell(row.properties, "Session Date"),
			sourceCell(current.properties, "Session Date"),
		) ||
			(row.properties["Session Date"]?.date === null &&
				row.createdTime !== current.createdTime))
	)
		onDateChange();
	const member =
		activeSource(current.archived, current.inTrash) &&
		sourceParent(current.rawParent, source) &&
		current.parentType === "data_source_id" &&
		normalizedReferenceId(current.parentDataSourceId) ===
			normalizedReferenceId(source) &&
		normalizedReferenceId(current.id) === normalizedReferenceId(row.id) &&
		current.lastEditedTime === row.lastEditedTime &&
		!!sourceCell(row.properties, "Local Project") &&
		isDeepStrictEqual(
			sourceCell(row.properties, "Local Project"),
			sourceCell(current.properties, "Local Project"),
		);
	watch?.witness(row, current, member);
	if (!member) onMembershipChange?.();
	return (
		member &&
		(!checkCreation || current.createdTime === row.createdTime) &&
		fields.every((k) => {
			const before = sourceCell(row.properties, k);
			return (
				!!before && isDeepStrictEqual(before, sourceCell(current.properties, k))
			);
		})
	);
}
function identified(
	project: string,
	rows: DataSourcePageRef[],
	sessions: boolean | null,
) {
	const ids = new Map<string, string>();
	const options = new Map<string, string>(),
		labels = new Map<string, string>(),
		names = new Map<string, string>();
	const members = new Set<string>();
	return rows.every((row) => {
		const member = normalizedReferenceId(row.id);
		if (!member || members.has(member)) return false;
		members.add(member);
		const fields = ["Local Project"];
		if (sessions !== null && linked(row, project)) {
			if (sessions) fields.push("Session Date");
			else {
				const signal = classification(row.properties["Signal Type"]);
				if (!signal) return false;
				const { option, name } = signal;
				if (
					(options.has(option) && options.get(option) !== name) ||
					(labels.has(name) && labels.get(name) !== option)
				)
					return false;
				options.set(option, name);
				labels.set(name, option);
				fields.push("Signal Type");
				if (row.properties["Signal Type"]?.select?.name === "Workflow Run")
					fields.push("Occurred At");
			}
		}
		return fields.every((name) => {
			if (!sourceCell(row.properties, name)) return false;
			const id = propertyKey(row.properties[name]!.id)!;
			if (ids.has(name) && ids.get(name) !== id) return false;
			if (names.has(id) && names.get(id) !== name) return false;
			names.set(id, name);
			ids.set(name, id);
			return true;
		});
	});
}
export function verifiedRanking(...args: Parameters<typeof completeRanking>) {
	const [project, builds, events] = args;
	return (
		completeRanking(...args) &&
		identified(project, builds, true) &&
		identified(project, events, false)
	);
}
// A missing tied witness is tolerable. A changed one invalidates ranking. Never
// substitute an older date if the winning observation has disappeared.
export async function confirmBuildDate(
	api: DirectNotionClient,
	project: string,
	day: string,
	at: string,
	builds: DataSourcePageRef[],
	buildId: string,
	events: DataSourcePageRef[],
	eventId?: string,
	fallbackColumns?: Columns,
	onSourceConflict?: () => void,
	history?: { sessions: Watch; events: Watch },
) {
	if (
		!normalizedReferenceId(buildId) ||
		((events.length > 0 || eventId !== undefined) &&
			!normalizedReferenceId(eventId)) ||
		!activityDate(day, undefined, [at]) ||
		!verifiedRanking(
			project,
			builds,
			events,
			at,
			fallbackColumns
				? (row) => !!createdFallback(row, fallbackColumns, at)
				: null,
		) ||
		events.some(
			(row) =>
				linked(row, project) && !classification(row.properties["Signal Type"]),
		)
	)
		return false;
	let witnessed = false;
	if (fallbackColumns && builds.some((row) => linked(row, project))) {
		const original = sourceCell(fallbackColumns, "Session Date");
		if (
			!original ||
			builds.some(
				(row) =>
					linked(row, project) &&
					!verifiedColumn(
						fallbackColumns,
						"Session Date",
						row.properties["Session Date"],
						"date",
					),
			)
		)
			return false;
		const schema = await api.retrieveDataSource(buildId);
		if (
			!isDeepStrictEqual(
				schema.properties["Local Project"],
				fallbackColumns["Local Project"],
			) ||
			normalizedReferenceId(schema.id) !== normalizedReferenceId(buildId)
		) {
			onSourceConflict?.();
			return false;
		}
		if (
			normalizedReferenceId(schema.id) !== normalizedReferenceId(buildId) ||
			!isDeepStrictEqual(
				sourceCell(schema.properties, "Session Date"),
				original,
			)
		)
			return false;
	}
	for (const row of builds) {
		if (!linked(row, project)) continue;
		const session = sourceDay(
			row.properties["Session Date"],
			at,
			row.lastEditedTime,
		);
		const created =
			!session && fallbackColumns && createdFallback(row, fallbackColumns, at);
		if ((session || created) !== day) continue;
		const result = await unchanged(
			api,
			row,
			buildId,
			["Session Date"],
			!!created,
			undefined,
			onSourceConflict,
			history?.sessions,
		);
		if (result === undefined) onSourceConflict?.();
		if (result === false) return false;
		if (result) witnessed = true;
	}
	if (eventId)
		for (const row of events) {
			const signal = row.properties["Signal Type"];
			if (
				!linked(row, project) ||
				signal?.type !== "select" ||
				markedPayload(signal) ||
				signal.select?.name !== "Workflow Run" ||
				sourceDay(row.properties["Occurred At"], at, row.lastEditedTime) !== day
			)
				continue;
			const result = await unchanged(
				api,
				row,
				eventId,
				["Occurred At", "Signal Type"],
				false,
				undefined,
				undefined,
				history?.events,
			);
			if (result === false) return false;
			if (result) witnessed = true;
		}
	return witnessed;
}
export function completeSessionLinks(
	project: string,
	builds: DataSourcePageRef[],
	at: string,
) {
	return (
		snapshotRevision(at) &&
		completeBuildLinks(builds) &&
		builds.every(
			(row) =>
				snapshotRevision(row.lastEditedTime) &&
				compareInstants(row.lastEditedTime, at) <= 0,
		) &&
		identified(project, builds, null)
	);
}
export async function confirmNewLinks(
	api: DirectNotionClient,
	project: string,
	ids: string[],
	builds: DataSourcePageRef[],
	source: string,
	at: string,
	onDateChange?: () => void,
	watch?: Watch,
) {
	if (!completeSessionLinks(project, builds, at)) return false;
	for (const id of ids) {
		const rows = builds.filter(
			(row) => normalizedReferenceId(row.id) === normalizedReferenceId(id),
		);
		const row = rows[0];
		if (
			rows.length !== 1 ||
			!row ||
			!linked(row, project) ||
			!(await unchanged(
				api,
				row,
				source,
				[],
				false,
				onDateChange,
				undefined,
				watch,
			))
		)
			return false;
	}
	return true;
}

// Reread both configured lists, including non-winners and newly linked rows.
// Refuse any change in project membership or evidence, even if the day ties.
export async function confirmLatest(
	sdk: Parameters<typeof readBuildSources>[0],
	policy: {
		observed: string;
		bind?: () => ReturnType<
			typeof import("./build-column-binding.js").buildBindings
		>;
		observeEvents?: (
			rows: Awaited<ReturnType<typeof readBuildSources>>,
		) => void;
		observeSessions?: (
			rows: Awaited<ReturnType<typeof readBuildSources>>,
		) => void;
	},
	...args: Parameters<typeof confirmBuildDate>
) {
	const [, project, day, at, builds, buildId, events, eventId, columns] = args;
	const [sessionResult, runResult] = await Promise.allSettled([
		readBuildSources(sdk, buildId),
		eventId ? readBuildSources(sdk, eventId) : Promise.resolve([]),
	]);
	if (sessionResult.status === "fulfilled")
		policy.observeSessions?.(structuredClone(sessionResult.value));
	if (runResult.status === "fulfilled")
		policy.observeEvents?.(structuredClone(runResult.value));
	if (sessionResult.status === "rejected") args[10]?.sessions.invalidate();
	if (runResult.status === "rejected") args[10]?.events.invalidate();
	if (sessionResult.status === "rejected") throw sessionResult.reason;
	const sessions = sessionResult.value;

	if (runResult.status === "rejected") throw runResult.reason;
	const runs = runResult.value;

	if (policy.bind) {
		const binding = await policy.bind();
		if (
			!binding.dates(project, sessions, runs) ||
			!binding.dates(project, builds, events)
		)
			return false;
	}
	if (
		runs.some(
			(row) =>
				linked(row, project) && !classification(row.properties["Signal Type"]),
		)
	)
		return false;
	if (
		!verifiedRanking(
			project,
			sessions,
			runs,
			new Date().toISOString(),
			columns ? (row) => !!createdFallback(row, columns, at) : null,
		)
	)
		return false;
	const members = (rows: DataSourcePageRef[]) =>
		new Map(
			rows
				.filter((row) => linked(row, project))
				.map((row) => [normalizedReferenceId(row.id)!, row]),
		);
	const evidence = (rows: DataSourcePageRef[], session: boolean) =>
		new Map(
			Array.from(members(rows), ([id, row]) => {
				const date = row.properties[session ? "Session Date" : "Occurred At"];
				return [
					id,
					{
						revision: row.lastEditedTime,
						relation: sourceCell(row.properties, "Local Project"),
						date: sourceCell(
							row.properties,
							session ? "Session Date" : "Occurred At",
						),
						signal: session
							? undefined
							: classification(row.properties["Signal Type"]),
						created:
							session && columns && date?.date === null
								? row.createdTime
								: undefined,
					},
				] as const;
			}),
		);
	if (
		!isDeepStrictEqual(evidence(sessions, true), evidence(builds, true)) ||
		!isDeepStrictEqual(evidence(runs, false), evidence(events, false))
	)
		return false;
	const days = [
		...Array.from(
			members(sessions).values(),
			(row) =>
				sourceDay(row.properties["Session Date"], at, row.lastEditedTime) ||
				(columns ? createdFallback(row, columns, at) : ""),
		),
		...Array.from(members(runs).values(), (row) =>
			row.properties["Signal Type"]?.select?.name === "Workflow Run"
				? sourceDay(row.properties["Occurred At"], at, row.lastEditedTime)
				: "",
		),
	];
	return (
		latestObservedDay(days, policy.observed, at) === day &&
		confirmBuildDate(...args)
	);
}

export function latestObservedDay(
	dates: string[],
	observed: string,
	at: string,
) {
	return dates.reduce<string>((best, value) => {
		const day = activityDate(value, observed, [at]);
		return day && day > best ? day : best;
	}, "");
}
