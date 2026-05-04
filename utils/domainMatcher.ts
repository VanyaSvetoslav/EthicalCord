/*
 * EthicalCord — Vencord plugin
 * utils/domainMatcher.ts — wildcard / regex / blacklist domain matching.
 */

/**
 * Hosts that are always trusted regardless of user settings.
 * Discord's own CDN is included so first-party uploads are never blocked.
 */
export const ALWAYS_TRUSTED_HOSTS: readonly string[] = Object.freeze([
    "cdn.discordapp.com",
    "media.discordapp.net",
    "images-ext-1.discordapp.net",
    "images-ext-2.discordapp.net"
]);

/**
 * Hard-coded denylist of hostnames known to be abused as phishing / scam CDNs.
 * These are blocked even if the user adds them to their allowlist.
 *
 * NOTE: this list is intentionally short and illustrative; the real source of
 * truth for phishing domains should be community-maintained. We only ship a
 * tiny seed here so the feature is verifiable out of the box.
 */
export const HARD_BLACKLIST: readonly string[] = Object.freeze([
    "discord-nitro.gift",
    "discordnitro-free.com",
    "stearmcommunity.com",
    "discrod-app.com",
    "discordapp.click",
    "dlscord.gift",
    "steamcommnuity.com",
    "discordgift-nitro.com",
    "discord-airdrop.xyz",
    "free-nitro.app"
]);

/**
 * Result of a single allow/deny decision.
 */
export interface DomainDecision {
    /** Final decision after applying every layer of rules. */
    allowed: boolean;
    /** Source that produced the decision, useful for logging / debugging. */
    reason:
        | "blacklist"
        | "always-trusted"
        | "allowlist"
        | "favorite"
        | "data-uri"
        | "no-host"
        | "default-deny";
}

/**
 * Extract the lowercase hostname from a URL string.
 * Returns `null` for malformed URLs, empty strings, or `data:` URIs.
 *
 * @param raw The raw URL or attachment href.
 */
export function extractHostname(raw: string | null | undefined): string | null {
    if (!raw) return null;
    const trimmed = raw.trim();
    if (trimmed.length === 0) return null;
    if (trimmed.startsWith("data:") || trimmed.startsWith("blob:")) return null;

    try {
        // Only accept absolute URLs — anything else is treated as host-less so
        // it falls through to the default-deny path.
        const url = new URL(trimmed);
        if (!url.hostname) return null;
        return url.hostname.toLowerCase();
    } catch {
        return null;
    }
}

/**
 * Test a single hostname against a single pattern.
 *
 * Supported patterns:
 *  - exact match: `media.tenor.com`
 *  - wildcard subdomain: `*.tenor.com` matches `tenor.com`, `media.tenor.com`,
 *    `a.b.tenor.com`
 */
export function hostnameMatches(host: string, pattern: string): boolean {
    const h = host.trim().toLowerCase();
    const p = pattern.trim().toLowerCase();
    if (h.length === 0 || p.length === 0) return false;

    if (p.startsWith("*.")) {
        const base = p.slice(2);
        return h === base || h.endsWith("." + base);
    }
    return h === p;
}

/**
 * Returns true when `host` matches any pattern in `HARD_BLACKLIST`. The
 * hard blacklist cannot be bypassed by trust score, "off" mode, or any
 * user-controlled allowlist — callers should check this *before* applying
 * any allow rules.
 */
export function isBlacklisted(host: string | null | undefined): boolean {
    if (!host) return false;
    for (const bad of HARD_BLACKLIST) {
        if (hostnameMatches(host, bad)) return true;
    }
    return false;
}

/**
 * Validate that a comma-separated list of patterns is well-formed.
 * Returns either `true` (valid) or a human-readable error message string.
 *
 * Acceptable patterns: a hostname (`example.com`), a wildcard host
 * (`*.example.com`). Anything else (slashes, schemes, spaces inside a token)
 * is rejected so the user does not silently put garbage in their settings.
 */
export function validateDomainList(input: string): true | string {
    if (typeof input !== "string") return "Whitelist must be a string.";
    if (input.trim().length === 0) return true;

    const PATTERN_RE = /^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;

    const tokens = input.split(",").map(t => t.trim()).filter(t => t.length > 0);
    for (const token of tokens) {
        if (!PATTERN_RE.test(token)) {
            return `Invalid domain pattern: "${token}". Use "example.com" or "*.example.com".`;
        }
    }
    return true;
}

/**
 * Parse a comma-separated allowlist string into deduplicated lowercase tokens.
 */
export function parseDomainList(input: string | null | undefined): string[] {
    if (!input) return [];
    const out = new Set<string>();
    for (const token of input.split(",")) {
        const t = token.trim().toLowerCase();
        if (t.length > 0) out.add(t);
    }
    return [...out];
}

/**
 * Decide whether a hostname is allowed.
 *
 * Order of evaluation:
 *   1. data:/blob: URIs and missing hosts → deny (caller should handle).
 *   2. HARD_BLACKLIST → deny.
 *   3. ALWAYS_TRUSTED_HOSTS → allow.
 *   4. Runtime favorite hosts (synced from user's GIF favorites) → allow.
 *   5. User allowlist patterns → allow.
 *   6. default → deny.
 */
export function decideDomain(
    rawUrl: string | null | undefined,
    allowlistPatterns: readonly string[],
    favoriteHosts: ReadonlySet<string>
): DomainDecision {
    if (rawUrl && (rawUrl.trim().startsWith("data:") || rawUrl.trim().startsWith("blob:"))) {
        return { allowed: false, reason: "data-uri" };
    }
    const host = extractHostname(rawUrl);
    if (!host) return { allowed: false, reason: "no-host" };

    for (const bad of HARD_BLACKLIST) {
        if (hostnameMatches(host, bad)) return { allowed: false, reason: "blacklist" };
    }

    for (const trusted of ALWAYS_TRUSTED_HOSTS) {
        if (hostnameMatches(host, trusted)) return { allowed: true, reason: "always-trusted" };
    }

    if (favoriteHosts.has(host)) return { allowed: true, reason: "favorite" };

    for (const pattern of allowlistPatterns) {
        if (hostnameMatches(host, pattern)) return { allowed: true, reason: "allowlist" };
    }

    return { allowed: false, reason: "default-deny" };
}
