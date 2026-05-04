/*
 * EthicalCord — Vencord plugin
 * utils/favoritesSync.ts — pull the current user's favorite GIFs from
 * Discord's REST API and add their hostnames to the runtime allowlist.
 *
 * The result is intentionally NOT persisted to plugin settings: it is
 * recomputed every plugin start so favorites stay in sync.
 */

import { RestAPI } from "@webpack/common";

import { extractHostname } from "./domainMatcher";

/**
 * Shape of the REST response we care about. Discord's actual schema is much
 * larger; we only declare the fields we read.
 */
interface FavoriteGifEntry {
    url?: string;
    src?: string;
    format?: number;
}

/**
 * In-memory set of hostnames synced from the user's favorites. The set is
 * shared by reference with the plugin engine so updates propagate without
 * having to re-import.
 */
const favoriteHosts = new Set<string>();

/**
 * Get the live runtime favorites set. Callers should NOT mutate it.
 */
export function getFavoriteHosts(): ReadonlySet<string> {
    return favoriteHosts;
}

/**
 * Replace the contents of the runtime favorites set.
 */
function replaceFavorites(hosts: Iterable<string>): void {
    favoriteHosts.clear();
    for (const h of hosts) favoriteHosts.add(h);
}

/**
 * Wipe the in-memory favorites set, e.g. when the plugin stops.
 */
export function clearFavoriteHosts(): void {
    favoriteHosts.clear();
}

/**
 * Try to fetch the favorites from one of several known endpoints. Discord has
 * shipped this under a few different paths over the years; we try them in
 * order and use the first one that responds with a non-empty array.
 */
async function fetchFavoritesPayload(): Promise<FavoriteGifEntry[]> {
    const endpoints = [
        "/users/@me/favorite-gifs",
        "/users/@me/gifs/favorites",
        "/users/@me/sticker-packs"
    ];

    for (const url of endpoints) {
        try {
            const res = await RestAPI.get({ url });
            const body: unknown = res?.body;

            if (Array.isArray(body)) {
                return body as FavoriteGifEntry[];
            }
            if (body && typeof body === "object") {
                const obj = body as Record<string, unknown>;
                if (Array.isArray(obj.items)) return obj.items as FavoriteGifEntry[];
                if (Array.isArray(obj.gifs)) return obj.gifs as FavoriteGifEntry[];
                if (Array.isArray(obj.favorites)) return obj.favorites as FavoriteGifEntry[];
                if (Array.isArray(obj.sticker_packs)) return obj.sticker_packs as FavoriteGifEntry[];
            }
        } catch {
            // try next endpoint
        }
    }
    return [];
}

/**
 * Refresh the runtime favorites allowlist by fetching from Discord.
 *
 * Resolves with the new set of hostnames. Errors are swallowed and result in
 * an empty set so the plugin never breaks the rest of Discord.
 */
export async function syncFavorites(): Promise<ReadonlySet<string>> {
    try {
        const items = await fetchFavoritesPayload();
        const hosts = new Set<string>();
        for (const it of items) {
            const candidate = it?.url ?? it?.src ?? null;
            const host = extractHostname(candidate);
            if (host) hosts.add(host);
        }
        replaceFavorites(hosts);
    } catch {
        replaceFavorites([]);
    }
    return favoriteHosts;
}
