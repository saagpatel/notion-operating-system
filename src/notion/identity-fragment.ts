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
export function validReference(fragment: IdentityFragment) {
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
	const m = fragment.mention;
	if ("unsupported" in fragment || "incomplete" in fragment) return false;
	if (fragment.type === "equation")
		return (
			m === undefined &&
			typeof fragment.equation?.expression === "string" &&
			Boolean(fragment.equation.expression.trim())
		);
	if (fragment.type === undefined || fragment.type === "text")
		return (
			m === undefined &&
			fragment.equation === undefined &&
			(fragment.text?.content === undefined ||
				fragment.text.content === fragment.plain_text)
		);
	if (fragment.type !== "mention") return false;
	if (!m?.type) return false;
	switch (m.type) {
		case "user":
		case "page":
		case "custom_emoji":
		case "database": {
			const id = m[m.type]?.id;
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
				Boolean(m.link_mention.href.trim())
			);
		case "template_mention": {
			const t = m.template_mention;
			return t?.type === "template_mention_user"
				? t.template_mention_user === "me"
				: t?.type === "template_mention_date" &&
						(t.template_mention_date === "today" ||
							t.template_mention_date === "now");
		}
		case "link_preview":
			return (
				typeof m.link_preview?.url === "string" &&
				Boolean(m.link_preview.url.trim())
			);
		case "date":
			return typeof m.date?.start === "string" && Boolean(m.date.start.trim());
		default:
			return false;
	}
}
