const SCHEME_PREFIX = /^[a-z][a-z0-9+.-]*:\/\//i;
const SCP_STYLE_HOST = /^[^\s/:@]+@([^\s/:@]+):/;

/**
 * Reads the host of a URL. A value without a scheme counts as https, and the
 * Git form `git@host:owner/repo` is read too. Returns undefined for anything
 * that has no readable host.
 */
export function parseUrlHost(value: string | undefined): string | undefined {
	const trimmed = value?.trim();
	if (!trimmed) {
		return undefined;
	}

	let candidate = trimmed;
	if (!SCHEME_PREFIX.test(trimmed)) {
		const scpHost = SCP_STYLE_HOST.exec(trimmed)?.[1];
		candidate = `https://${scpHost ?? trimmed}`;
	}

	try {
		const host = new URL(candidate).hostname.toLowerCase().replace(/\.$/, "");
		return host || undefined;
	} catch {
		return undefined;
	}
}

/**
 * True when the URL's host is `domain` or one of its subdomains. With
 * `subdomainsOnly`, `domain` itself does not match.
 */
export function urlHostMatches(
	value: string | undefined,
	domain: string,
	options: { subdomainsOnly?: boolean } = {},
): boolean {
	const host = parseUrlHost(value);
	if (!host) {
		return false;
	}
	return (
		host.endsWith(`.${domain}`) || (!options.subdomainsOnly && host === domain)
	);
}
