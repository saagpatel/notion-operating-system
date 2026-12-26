// Check both the declared schema and each returned property set. A partial
// query result alone cannot establish that the schema has a single title.
export function singleTitle(
	properties: Record<string, unknown> | undefined,
	name: string,
) {
	const titles = Object.entries(properties ?? {}).filter(
		([, value]) => (value as { type?: unknown } | null)?.type === "title",
	);
	return titles.length === 1 && titles[0]?.[0] === name;
}
