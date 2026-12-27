export interface IdentityFragment {
	plain_text?: string;
	href?: string | null;
	text?: { content?: string; link?: { url?: string } | null };
	equation?: { expression?: string };
	type?: string;
	mention?: {
		type?: string;
		user?: { id?: string };
		page?: { id?: string };
		database?: { id?: string };
		custom_emoji?: { id?: string };
		date?: { start?: string; end?: string | null; time_zone?: string | null };
		link_preview?: { url?: string };
		link_mention?: { href?: string };
		template_mention?: {
			type?: string;
			template_mention_date?: string;
			template_mention_user?: string;
		};
	};
}
function webDestination(value: string) {
	if (
		!/^https?:\/\/[^/]/i.test(value) ||
		/[\s\\]/.test(value) ||
		!URL.canParse(value)
	)
		return false;
	const url = new URL(value);
	return (
		(url.protocol === "https:" || url.protocol === "http:") &&
		Boolean(url.hostname) &&
		!url.username &&
		!url.password
	);
}
export function validReference(
	fragment: IdentityFragment,
	allowRedacted = false,
) {
	if (
		!fragment ||
		typeof fragment !== "object" ||
		typeof fragment.plain_text !== "string"
	)
		return false;
	if (
		fragment.href != null &&
		(typeof fragment.href !== "string" || !fragment.href.trim())
	)
		return false;
	if (
		fragment.type === "mention" &&
		(fragment.text !== undefined || fragment.equation !== undefined)
	)
		return false;
	const link = fragment.text?.link;
	if (
		fragment.text !== undefined &&
		(!fragment.text ||
			typeof fragment.text !== "object" ||
			Array.isArray(fragment.text) ||
			(Object.hasOwn(fragment.text, "link") &&
				(link?.url ?? null) !== (fragment.href ?? null)) ||
			(link != null && (!link.url || link.url !== fragment.href)))
	)
		return false;
	const m = fragment.mention;
	if ("unsupported" in fragment || "incomplete" in fragment) return false;
	if (fragment.type === "equation")
		return (
			m === undefined &&
			fragment.href == null &&
			fragment.text === undefined &&
			typeof fragment.equation?.expression === "string" &&
			Boolean(fragment.equation.expression.trim()) &&
			fragment.plain_text === fragment.equation.expression
		);
	if (fragment.type === undefined || fragment.type === "text")
		return (
			m === undefined &&
			fragment.equation === undefined &&
			(fragment.href == null ||
				(link?.url === fragment.href && webDestination(fragment.href))) &&
			(fragment.text?.content === undefined ||
				fragment.text.content === fragment.plain_text)
		);
	if (fragment.type !== "mention") return false;
	if (!m?.type || Object.keys(m).some((k) => k !== "type" && k !== m.type))
		return false;
	if (
		fragment.href != null &&
		!["page", "database", "link_preview", "link_mention"].includes(m.type)
	)
		return false;
	switch (m.type) {
		case "user":
		case "page":
		case "custom_emoji":
		case "database": {
			const payload = m[m.type];
			const id = payload?.id;
			if (
				(m.type === "page" || m.type === "database") &&
				fragment.href &&
				!matchingDestination(fragment.href, id, m.type)
			)
				return false;
			if (
				allowRedacted &&
				(m.type === "user" || m.type === "page") &&
				id === undefined &&
				(payload === undefined ||
					(payload !== null &&
						typeof payload === "object" &&
						!Array.isArray(payload) &&
						Object.keys(payload).every((k) => k === "id"))) &&
				fragment.plain_text === (m.type === "user" ? "Anonymous" : "Untitled")
			)
				return true;
			return normalizedReferenceId(id) !== undefined;
		}
		case "link_mention":
			return (
				typeof m.link_mention?.href === "string" &&
				webDestination(m.link_mention.href) &&
				(fragment.href == null || fragment.href === m.link_mention.href)
			);
		case "template_mention": {
			const t = m.template_mention;
			if (!t || Object.keys(t).some((k) => k !== "type" && k !== t.type))
				return false;
			return t?.type === "template_mention_user"
				? t.template_mention_user === "me"
				: t?.type === "template_mention_date" &&
						(t.template_mention_date === "today" ||
							t.template_mention_date === "now");
		}
		case "link_preview":
			return (
				typeof m.link_preview?.url === "string" &&
				webDestination(m.link_preview.url) &&
				(fragment.href == null || fragment.href === m.link_preview.url)
			);
		case "date":
			return validDate(m.date);
		default:
			return false;
	}
}

// The final path component identifies a page or database. A database view
// can instead open a particular page with the p query parameter.
function matchingDestination(
	href: string,
	id: string | undefined,
	kind: "page" | "database",
) {
	try {
		if (
			!/^(?:(?:https|notion):\/\/[^/]|\/[^/])/i.test(href) ||
			/[\s\\]/.test(href)
		)
			return false;
		const url = new URL(href, "https://www.notion.so/");
		if (
			!["https:", "notion:"].includes(url.protocol) ||
			url.username ||
			url.password ||
			url.port ||
			!/^(?:(?:www\.)?notion\.so|[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.notion\.site)$/i.test(
				url.hostname,
			) ||
			!/^\/(?:[a-z0-9_-]+\/)?[^/]+\/?$/i.test(url.pathname) ||
			/^\/(?:api|v\d+|users|pricing|settings|login|help|templates|integrations|image|icons|file|s|share|oauth|product|marketplace)\//i.test(
				url.pathname,
			) ||
			/(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(href.split(/[?#]/, 1)[0]!)
		)
			return false;
		const pageIds = kind === "page" ? url.searchParams.getAll("p") : [];
		const segment = decodeURIComponent(
			url.pathname.replace(/\/+$/, "").split("/").at(-1) ?? "",
		);
		const pattern =
			/(?:^|-)([0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
		if (
			/[/\\?#\u0000-\u001f]/.test(segment) ||
			!pattern.test(segment) ||
			pageIds.length > 1 ||
			(kind === "database" && url.searchParams.has("p"))
		)
			return false;
		if (
			pageIds.length &&
			!/^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(
				pageIds[0]!,
			)
		)
			return false;
		const targets = pageIds.length ? pageIds : [segment];
		return targets.every((value) => {
			const target = pattern.exec(value)?.[1];
			if (!target) return false;
			return (
				typeof id === "string" &&
				target.replaceAll("-", "").toLowerCase() ===
					id.replaceAll("-", "").toLowerCase()
			);
		});
	} catch {
		return false;
	}
}

// Node 26 has Temporal. The project targets ES2022 declaration files.
declare const Temporal: {
	PlainDateTime: {
		from(value: string): {
			toZonedDateTime(
				zone: string,
				options: { disambiguation: "reject" },
			): { epochMilliseconds: number };
		};
	};
	Instant: { from(value: string): { epochMilliseconds: number } };
};
export function zonedMilliseconds(value: string, zone: string) {
	return Temporal.PlainDateTime.from(value).toZonedDateTime(zone, {
		disambiguation: "reject",
	}).epochMilliseconds;
}
function validDate(date: NonNullable<IdentityFragment["mention"]>["date"]) {
	if (!date) return false;
	const zone = date.time_zone;
	if (zone != null) {
		if (typeof zone !== "string" || !/^[A-Za-z][A-Za-z0-9_+./-]*$/.test(zone))
			return false;
		try {
			new Intl.DateTimeFormat("en", { timeZone: zone });
		} catch {
			return false;
		}
	}
	function instant(value: unknown) {
		if (typeof value !== "string") return NaN;
		const match =
			/^(\d{4}-\d{2}-\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?)?$/.exec(
				value,
			);
		if (!match) return NaN;
		const day = new Date(match[1] + "T00:00:00Z");
		if (
			!Number.isFinite(day.valueOf()) ||
			day.toISOString().slice(0, 10) !== match[1]
		)
			return NaN;
		if (value.length === 10) return zone == null ? day.valueOf() : NaN;
		if ((zone == null) !== Boolean(match[2])) return NaN;
		try {
			return zone == null
				? Temporal.Instant.from(value).epochMilliseconds
				: zonedMilliseconds(value, zone);
		} catch {
			return NaN;
		}
	}
	const start = instant(date.start);
	return (
		Number.isFinite(start) &&
		(date.end == null ||
			(typeof date.end === "string" &&
				(date.end.length === 10) === (date.start?.length === 10) &&
				instant(date.end) >= start))
	);
}

export function normalizedReferenceId(id: unknown) {
	if (!(
		typeof id === "string" &&
		/^(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.test(
			id,
		)
	))
		return undefined;
	return id.replaceAll("-", "").toLowerCase();
}

export function dateTarget(
	date: NonNullable<IdentityFragment["mention"]>["date"],
) {
	return {
		start: date?.start,
		end: date?.end ?? undefined,
		time_zone: date?.time_zone ?? undefined,
	};
}
