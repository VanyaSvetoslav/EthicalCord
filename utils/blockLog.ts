/*
 * EthicalCord — Vencord plugin
 * utils/blockLog.ts — local block-log storage with FIFO trimming, CSV export,
 * and lightweight analytics.
 */

import * as DataStore from "@api/DataStore";

/**
 * One line in the block log.
 */
export interface BlockLogEntry {
    /** Unix epoch in milliseconds. */
    timestamp: number;
    /** Hostname of the offending media (lowercased). */
    domain: string;
    /** Discord user ID that posted the media (best-effort, may be empty). */
    userId: string;
    /** Discord channel ID where the media appeared (best-effort, may be empty). */
    channelId: string;
    /** Final action taken by the engine. */
    action: "blocked" | "blurred" | "allowed";
}

const STORE_KEY = "EthicalCord_BlockLog_v1";

/** Maximum number of entries kept in storage; older entries are dropped FIFO. */
export const LOG_LIMIT = 1000;

/**
 * In-memory mirror of the on-disk log. We keep this so render code can read it
 * synchronously without awaiting DataStore on every paint.
 */
let cache: BlockLogEntry[] | null = null;
let loadPromise: Promise<BlockLogEntry[]> | null = null;

/**
 * Listeners notified whenever the log changes (used by the settings tab).
 */
const listeners = new Set<(entries: readonly BlockLogEntry[]) => void>();

function notify(): void {
    if (cache === null) return;
    const snapshot = cache.slice();
    for (const fn of listeners) {
        try {
            fn(snapshot);
        } catch {
            // ignore listener errors so one bad subscriber can't break others
        }
    }
}

/**
 * Subscribe to log changes. Returns an unsubscribe function.
 */
export function subscribeToLog(fn: (entries: readonly BlockLogEntry[]) => void): () => void {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
}

/**
 * Load the persisted log into memory. Safe to call repeatedly; only the first
 * call hits the DataStore.
 */
export async function loadLog(): Promise<BlockLogEntry[]> {
    if (cache !== null) return cache;
    if (loadPromise !== null) return loadPromise;

    loadPromise = (async () => {
        try {
            const raw = await DataStore.get<BlockLogEntry[]>(STORE_KEY);
            cache = Array.isArray(raw) ? raw.filter(isEntry) : [];
        } catch {
            cache = [];
        }
        return cache;
    })();
    return loadPromise;
}

function isEntry(value: unknown): value is BlockLogEntry {
    if (!value || typeof value !== "object") return false;
    const v = value as Record<string, unknown>;
    return (
        typeof v.timestamp === "number" &&
        typeof v.domain === "string" &&
        typeof v.userId === "string" &&
        typeof v.channelId === "string" &&
        (v.action === "blocked" || v.action === "blurred" || v.action === "allowed")
    );
}

/**
 * Read the current log synchronously from the in-memory cache. Returns an
 * empty array if the log has not been loaded yet.
 */
export function getCachedLog(): readonly BlockLogEntry[] {
    return cache ?? [];
}

/**
 * Append a new entry, trim to LOG_LIMIT, persist to DataStore, and notify
 * subscribers. Failures are swallowed — logging is best-effort.
 */
export async function appendLogEntry(entry: BlockLogEntry): Promise<void> {
    try {
        if (cache === null) await loadLog();
        const next = (cache ?? []).concat(entry);
        if (next.length > LOG_LIMIT) next.splice(0, next.length - LOG_LIMIT);
        cache = next;
        await DataStore.set(STORE_KEY, next);
        notify();
    } catch {
        // best-effort; ignore
    }
}

/**
 * Wipe the log from disk and memory.
 */
export async function clearLog(): Promise<void> {
    cache = [];
    try {
        await DataStore.set(STORE_KEY, []);
    } catch {
        // ignore
    }
    notify();
}

/**
 * Compute the top N most-blocked domains within the given window.
 *
 * @param windowMs window length in ms; defaults to 7 days.
 * @param topN     number of rows to return; defaults to 5.
 */
export function getTopBlockedDomains(
    windowMs = 7 * 24 * 60 * 60 * 1000,
    topN = 5
): Array<{ domain: string; count: number }> {
    const cutoff = Date.now() - windowMs;
    const tally = new Map<string, number>();
    for (const e of cache ?? []) {
        if (e.timestamp < cutoff) continue;
        if (e.action === "allowed") continue;
        tally.set(e.domain, (tally.get(e.domain) ?? 0) + 1);
    }
    return [...tally.entries()]
        .map(([domain, count]) => ({ domain, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, topN);
}

/**
 * Encode the current log as a CSV string. The output uses CRLF line endings
 * and a UTF-8 BOM so spreadsheet apps recognise the encoding.
 */
export function exportLogAsCsv(): string {
    const rows: string[] = [];
    rows.push("timestamp,iso_time,domain,user_id,channel_id,action");
    for (const e of cache ?? []) {
        const iso = new Date(e.timestamp).toISOString();
        rows.push([e.timestamp, iso, e.domain, e.userId, e.channelId, e.action].map(csvField).join(","));
    }
    return "\uFEFF" + rows.join("\r\n");
}

function csvField(value: string | number): string {
    const s = String(value);
    if (/[",\r\n]/.test(s)) {
        return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
}
