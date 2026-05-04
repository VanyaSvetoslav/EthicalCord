/*
 * EthicalCord — Vencord plugin
 * utils/trustScore.ts — per-user trust scores persisted in DataStore.
 */

import * as DataStore from "@api/DataStore";

/** Score floor / ceiling. */
export const SCORE_MIN = 0;
export const SCORE_MAX = 100;

/** A user with score >= this threshold is considered "trusted" — show their media. */
export const TRUSTED_THRESHOLD = 80;

/** Score given to Discord friends when `autoTrustFriends` is enabled. */
export const FRIEND_DEFAULT_SCORE = 80;

/** Reaction / reply auto-bump amount. */
export const AUTO_TRUST_DELTA = 5;

/** Manual block penalty. */
export const MANUAL_BLOCK_DELTA = -20;

const STORE_KEY = "EthicalCord_TrustScores_v1";

type ScoreMap = Record<string, number>;

let cache: ScoreMap | null = null;
let loadPromise: Promise<ScoreMap> | null = null;

const listeners = new Set<(scores: Readonly<ScoreMap>) => void>();

function notify(): void {
    if (cache === null) return;
    const snapshot: ScoreMap = { ...cache };
    for (const fn of listeners) {
        try {
            fn(snapshot);
        } catch {
            // ignore subscriber errors
        }
    }
}

/**
 * Subscribe to trust-score changes. Returns an unsubscribe function.
 */
export function subscribeToTrust(fn: (scores: Readonly<ScoreMap>) => void): () => void {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
}

/**
 * Load the persisted score map into memory. Idempotent.
 */
export async function loadTrustScores(): Promise<ScoreMap> {
    if (cache !== null) return cache;
    if (loadPromise !== null) return loadPromise;
    loadPromise = (async () => {
        try {
            const raw = await DataStore.get<ScoreMap>(STORE_KEY);
            cache = sanitise(raw);
        } catch {
            cache = {};
        }
        return cache;
    })();
    return loadPromise;
}

function sanitise(raw: unknown): ScoreMap {
    const out: ScoreMap = {};
    if (!raw || typeof raw !== "object") return out;
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        if (typeof k === "string" && typeof v === "number" && Number.isFinite(v)) {
            out[k] = clamp(v);
        }
    }
    return out;
}

function clamp(n: number): number {
    if (n < SCORE_MIN) return SCORE_MIN;
    if (n > SCORE_MAX) return SCORE_MAX;
    return Math.round(n);
}

async function persist(): Promise<void> {
    if (cache === null) return;
    try {
        await DataStore.set(STORE_KEY, cache);
    } catch {
        // best-effort
    }
}

/**
 * Read the score for `userId`. Defaults to 0 (stranger) when unset.
 */
export function getScore(userId: string): number {
    if (!userId) return SCORE_MIN;
    return cache?.[userId] ?? SCORE_MIN;
}

/**
 * Returns true when `userId` is trusted (score >= TRUSTED_THRESHOLD).
 */
export function isTrusted(userId: string): boolean {
    return getScore(userId) >= TRUSTED_THRESHOLD;
}

/**
 * Add `delta` to the user's score (clamped to [SCORE_MIN, SCORE_MAX]) and
 * persist the new map.
 */
export async function adjustScore(userId: string, delta: number): Promise<number> {
    if (!userId || !Number.isFinite(delta) || delta === 0) return getScore(userId);
    if (cache === null) await loadTrustScores();
    const cur = cache?.[userId] ?? SCORE_MIN;
    const next = clamp(cur + delta);
    if (cache !== null) cache[userId] = next;
    await persist();
    notify();
    return next;
}

/**
 * Force the score to a specific value (clamped). Useful for "Trust this user"
 * / "Block media from user" context-menu actions.
 */
export async function setScore(userId: string, value: number): Promise<number> {
    if (!userId) return SCORE_MIN;
    if (cache === null) await loadTrustScores();
    const next = clamp(value);
    if (cache !== null) cache[userId] = next;
    await persist();
    notify();
    return next;
}

/**
 * Remove a user from the score map entirely.
 */
export async function removeScore(userId: string): Promise<void> {
    if (!userId) return;
    if (cache === null) await loadTrustScores();
    if (cache && userId in cache) {
        delete cache[userId];
        await persist();
        notify();
    }
}

/**
 * Snapshot of the entire score map (safe to copy / iterate).
 */
export function getAllScores(): Readonly<ScoreMap> {
    return cache ?? {};
}

/**
 * Bulk import. Existing entries are overwritten.
 */
export async function importScores(raw: unknown): Promise<void> {
    if (cache === null) await loadTrustScores();
    const merged = sanitise(raw);
    if (cache !== null) {
        for (const [k, v] of Object.entries(merged)) {
            cache[k] = v;
        }
    }
    await persist();
    notify();
}

/**
 * Serialise the score map as pretty JSON for the export button.
 */
export function exportScoresAsJson(): string {
    return JSON.stringify(cache ?? {}, null, 2);
}
