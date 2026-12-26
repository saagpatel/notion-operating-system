import { losAngelesToday } from "../utils/date.js";

export function activityDate(
	value: unknown,
	observed = losAngelesToday(),
): string | null {
	if (
		typeof value !== "string" ||
		!/^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?$/.test(
			value,
		) ||
		!Number.isFinite(Date.parse(value))
	)
		return null;
	const day = value.slice(0, 10);
	if (new Date(day).toISOString().slice(0, 10) !== day) return null;
	const localDay = /(?:Z|[+-]\d{2}:\d{2})$/.test(value)
		? losAngelesToday(new Date(value))
		: day;
	return localDay <= observed ? localDay : null;
}

function groupBy<T, K>(rows: T[], key: (row: T) => K): Map<K, T[]> {
	const groups = new Map<K, T[]>();
	for (const row of rows) {
		const id = key(row);
		const group = groups.get(id);
		if (group) group.push(row);
		else groups.set(id, [row]);
	}
	return groups;
}

export function indexLabels<T>(
	rows: T[],
	label: (row: T) => string,
	blocked = new Set<string>(),
) {
	const groups = groupBy(rows, label);
	const ambiguous = rows.filter(
		(row) => blocked.has(label(row)) || groups.get(label(row))!.length !== 1,
	).length;
	return {
		coverage: { rows: rows.length, unique: rows.length - ambiguous, ambiguous },
		get(name: string) {
			if (blocked.has(name)) return undefined;
			const matches = groups.get(name);
			return matches?.length === 1 ? matches[0] : undefined;
		},
	};
}

export function parseRegistry(registryText: string) {
	const rows: {
		label: string;
		status?: string;
		tool?: string;
		contextQuality?: string;
		notes?: string;
	}[] = [];
	let header: string[] | undefined;
	let malformed = 0;
	const blocked = new Set<string>();

	let comment = false;
	let fence = "";
	let damaged = false;
	let pending: string[] | undefined;
	for (const raw of registryText.split("\n")) {
		const line = raw.trim();
		// The producer emits top-level tables. Examples and headings cannot
		// start or extend an authoritative project section.
		if (fence) {
			if (/^ {0,3}(?:~{3,}|`{3,})\s*$/.test(raw) && line.startsWith(fence))
				fence = "";
			continue;
		}
		if (comment || line.startsWith("<!--")) {
			comment = !line.includes("-->");
			header = pending = undefined;
			damaged = false;
			continue;
		}
		const opening = /^ {0,3}(~{3,}|`{3,})/.exec(raw);
		if (opening) fence = opening[1]!;
		if (
			fence ||
			line.startsWith(">") ||
			/^(?: {4}| {0,3}\t| {0,3}#{1,6}(?:\s|$))/.test(raw) ||
			!line.includes("|")
		) {
			header = undefined;
			damaged = false;
			pending = undefined;

			continue;
		}
		const leading = line.startsWith("|");
		const parts: string[] = [];
		let cell = "";
		let closed = false;
		for (let i = leading ? 1 : 0; i < line.length; i++) {
			const ch = line[i]!;
			closed = false;
			if (ch === "\\" && (line[i + 1] === "|" || line[i + 1] === "\\")) {
				cell += line[++i]!;
			} else if (ch === "|") {
				parts.push(cell);
				cell = "";
				closed = true;
			} else cell += ch;
		}
		if (!closed) parts.push(cell);
		const cells = parts.map((value) => value.trim());
		if (!header && !pending) {
			// Only top-level delimited headers are emitted by the registry.
			if (!raw.startsWith("|") || !closed) continue;

			if (cells.includes("Project") && cells.includes("Status"))
				pending = cells;
			continue;
		}
		if (pending) {
			header = pending;
			pending = undefined;
			if (
				cells.length === header.length &&
				cells.every((cell) => /^:?-+:?$/.test(cell))
			)
				continue;
			// A damaged table is not a source of values. Its labels can still
			// conflict with rows in other sections.
			damaged = true;
		}
		if (!header) continue;
		const row = Object.fromEntries(
			header.map((column, i) => [column, cells[i]]),
		);
		if (
			damaged ||
			!leading ||
			!closed ||
			!row.Project ||
			!row.Status ||
			cells.length !== header.length ||
			new Set(header).size !== header.length
		) {
			malformed++;
			// Bound recovery work on corrupt input instead of enumerating unbounded fragments.
			if (parts.length > 64 || header.length > 64 || line.length > 8192)
				throw new Error("Damaged registry row exceeds recovery limits");
			const width = header.length;
			header.forEach((column, i) => {
				if (column !== "Project") return;
				const extra = parts.length - width;
				// Each additional delimiter can shift the project column to
				// the right or split its value. Compare whole decoded fields.
				if (extra >= 0) {
					for (let start = i; start <= (i === 0 ? 0 : i + extra); start++) {
						let candidate = "";
						for (let j = start; j <= i + extra; j++) {
							candidate += (j === start ? "" : "|") + parts[j]!;
							if ((i !== width - 1 || j === i + extra) && candidate.trim())
								blocked.add(candidate.trim());
						}
					}
					return;
				}
				// Missing delimiters can shift the column left or merge it
				// with its neighbours. Restore only at whitespace boundaries.
				for (
					let start = Math.max(0, i + extra);
					start <= Math.min(i, parts.length - 1);
					start++
				) {
					const label = cells[start]!;
					if (!label) continue;
					blocked.add(label);
					const left = i - start;
					const right = -extra - left;
					const starts = [0],
						ends = [label.length];
					for (const space of label.matchAll(/\s+/g)) {
						if (left > 0) starts.push(space.index + space[0].length);
						if (right > 0 && i < width - 1) ends.push(space.index);
					}
					if (starts.length * ends.length > 4096)
						throw new Error("Damaged registry row exceeds recovery limits");
					for (const a of starts)
						for (const b of ends) if (b > a) blocked.add(label.slice(a, b));
				}
			});
			continue;
		}
		rows.push({
			label: row.Project,
			status: row.Status,
			tool: row.Tool,
			contextQuality: row["Context Quality"],
			notes: row.Notes,
		});
	}
	const index = indexLabels(rows, (row) => row.label, blocked);
	return {
		get: index.get,
		coverage: { ...index.coverage, rows: rows.length + malformed, malformed },
	};
}
