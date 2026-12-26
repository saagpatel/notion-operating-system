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
		date?: { start?: string };
		link_preview?: { url?: string };
		link_mention?: { href?: string };
		template_mention?: {
			type?: string;
			template_mention_date?: string;
			template_mention_user?: string;
		};
	};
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
			fragment.text === undefined &&
			typeof fragment.equation?.expression === "string" &&
			Boolean(fragment.equation.expression.trim()) &&
			fragment.plain_text === fragment.equation.expression
		);
	if (fragment.type === undefined || fragment.type === "text")
		return (
			m === undefined &&
			fragment.equation === undefined &&
			(fragment.text?.content === undefined ||
				fragment.text.content === fragment.plain_text)
		);
	if (fragment.type !== "mention") return false;
	if (!m?.type || Object.keys(m).some((k) => k !== "type" && k !== m.type))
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
			return (
				typeof id === "string" &&
				/^(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.test(
					id,
				)
			);
		}
		case "link_mention":
			return (
				typeof m.link_mention?.href === "string" &&
				Boolean(m.link_mention.href.trim()) &&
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
				Boolean(m.link_preview.url.trim()) &&
				(fragment.href == null || fragment.href === m.link_preview.url)
			);
		case "date":
			return typeof m.date?.start === "string" && Boolean(m.date.start.trim());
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
		const url = new URL(href, "https://www.notion.so/");
		if (
			!/(^|\.)notion\.(so|site|com)$/i.test(url.hostname) &&
			url.protocol !== "notion:"
		)
			return true;
		const pageIds = kind === "page" ? url.searchParams.getAll("p") : [];
		const segment = decodeURIComponent(
			url.pathname.replace(/\/+$/, "").split("/").at(-1) ?? "",
		);
		const pattern =
			/(?:^|-)([0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
		const targets = pageIds.length ? pageIds : [segment];
		return targets.every((value) => {
			const target = pattern.exec(value)?.[1];
			if (!target) return !pageIds.length;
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
