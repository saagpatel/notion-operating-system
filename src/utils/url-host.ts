const SCHEME_PREFIX = /^[a-z][a-z0-9+.-]*:\/\//i;
const SCP_STYLE_HOST = /^[a-z0-9._-]+@([a-z0-9.-]+):/i;

/**
 * Reads the host of a URL. A value without a scheme counts as https, and the
 * Git form `git@host:owner/repo` is read too. Returns undefined for anything
 * that has no readable host, such as a path or a mail address.
 */
export function parseUrlHost(value: string | undefined): string | undefined {
	const trimmed = value?.trim();
	if (!trimmed) {
		return undefined;
	}

	const hasScheme = SCHEME_PREFIX.test(trimmed);
	// The URL parser skips extra slashes, which would turn a path into a host.
	if (!hasScheme && /^[/\\]/.test(trimmed)) {
		return undefined;
	}
	const scpHost = hasScheme ? undefined : SCP_STYLE_HOST.exec(trimmed)?.[1];

	try {
		const url = new URL(hasScheme ? trimmed : `https://${scpHost ?? trimmed}`);
		if (!hasScheme && (url.username || url.password)) {
			return undefined;
		}
		return url.hostname.toLowerCase().replace(/\.$/, "") || undefined;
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
