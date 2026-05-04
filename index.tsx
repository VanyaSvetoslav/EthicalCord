/*
 * EthicalCord — a Vencord plugin that filters in-message media against an
 * allowlist, with per-user trust scores, a blur preview, an inline decision
 * bar, per-channel overrides, and a local block log.
 */

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import * as DataStore from "@api/DataStore";
import { definePluginSettings } from "@api/Settings";
import ErrorBoundary from "@components/ErrorBoundary";
import { Logger } from "@utils/Logger";
import { ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalRoot, ModalSize, openModal } from "@utils/modal";
import definePlugin, { OptionType } from "@utils/types";
import { findByPropsLazy } from "@webpack";
import {
    Button,
    FluxDispatcher,
    Forms,
    Menu,
    RelationshipStore,
    TextInput,
    UserStore,
    useState
} from "@webpack/common";

import { DecisionBar, MediaKind } from "./components/DecisionBar";
import SettingsTab from "./components/SettingsTab";
import { appendLogEntry, loadLog } from "./utils/blockLog";
import {
    decideDomain,
    extractHostname,
    isBlacklisted,
    parseDomainList,
    validateDomainList
} from "./utils/domainMatcher";
import {
    clearFavoriteHosts,
    getFavoriteHosts,
    syncFavorites
} from "./utils/favoritesSync";
import {
    adjustScore,
    AUTO_TRUST_DELTA,
    FRIEND_DEFAULT_SCORE,
    isTrusted,
    loadTrustScores,
    MANUAL_BLOCK_DELTA,
    setScore,
    SCORE_MIN,
    TRUSTED_THRESHOLD
} from "./utils/trustScore";

const logger = new Logger("EthicalCord");

const CHANNEL_RULES_KEY = "EthicalCord_ChannelRules_v1";
const GUILD_RULES_KEY = "EthicalCord_GuildRules_v1";
const SESSION_REVEAL: Set<string> = new Set();

type Mode = "strict" | "balanced" | "off";

interface ScopeRules {
    mode?: Mode;
    whitelist?: string;
}

type ScopeMap = Record<string, ScopeRules>;

let channelRules: ScopeMap = {};
let guildRules: ScopeMap = {};

const settings = definePluginSettings({
    allowedDomains: {
        type: OptionType.STRING,
        description:
            'Comma-separated allowlist. Supports wildcard subdomains, e.g. "*.tenor.com".',
        default: "tenor.com,*.tenor.com,media.tenor.com,giphy.com,*.giphy.com,clippy.com",
        isValid(value: string) {
            return validateDomainList(value);
        }
    },
    defaultMode: {
        type: OptionType.SELECT,
        description: "Global preset applied to channels with no override.",
        options: [
            { label: "Strict — only allowlist, hide everything else", value: "strict", default: true },
            { label: "Balanced — allowlist + blur preview for everything else", value: "balanced" },
            { label: "Off — show everything", value: "off" }
        ]
    },
    syncFavorites: {
        type: OptionType.BOOLEAN,
        description: "Sync your favorite GIF hosts into the runtime allowlist on startup.",
        default: true
    },
    showInlineBar: {
        type: OptionType.BOOLEAN,
        description: "Show the inline decision bar instead of fully hiding blocked media.",
        default: true
    },
    enableTrustScore: {
        type: OptionType.BOOLEAN,
        description: "Track per-user trust scores (0–100). Trusted users always see media.",
        default: true
    },
    autoTrustFriends: {
        type: OptionType.BOOLEAN,
        description: `Set Discord friends to score ${FRIEND_DEFAULT_SCORE} on plugin start.`,
        default: true
    },
    blockLog: {
        type: OptionType.BOOLEAN,
        description: "Keep a local log of blocked / blurred media (max 1000 entries).",
        default: true
    },
    panel: {
        type: OptionType.COMPONENT,
        description: "EthicalCord control panel (log, analytics, trust list).",
        component: () => <SettingsTab />
    }
});

/**
 * Resolve the most-specific mode for a (guildId, channelId) pair, falling
 * back to the global default when nothing is set.
 */
function resolveMode(guildId: string | null | undefined, channelId: string | null | undefined): Mode {
    if (channelId && channelRules[channelId]?.mode) return channelRules[channelId].mode!;
    if (guildId && guildRules[guildId]?.mode) return guildRules[guildId].mode!;
    // Fallback matches the configured `defaultMode.default` so a corrupted /
    // missing setting never silently weakens the filter.
    return (settings.store.defaultMode as Mode) ?? "strict";
}

/**
 * Build the active allowlist for a (guildId, channelId) pair: global +
 * guild-scoped + channel-scoped patterns, deduplicated.
 */
function resolveAllowlist(guildId: string | null | undefined, channelId: string | null | undefined): string[] {
    const merged = new Set<string>();
    for (const p of parseDomainList(settings.store.allowedDomains)) merged.add(p);
    if (guildId && guildRules[guildId]?.whitelist) {
        for (const p of parseDomainList(guildRules[guildId].whitelist)) merged.add(p);
    }
    if (channelId && channelRules[channelId]?.whitelist) {
        for (const p of parseDomainList(channelRules[channelId].whitelist)) merged.add(p);
    }
    return [...merged];
}

interface MediaCandidate {
    /** Source URL — required. */
    url: string;
    /** Best-effort media kind label. */
    kind: MediaKind;
    /** Discord author ID, when known. */
    userId?: string;
    /** Discord channel ID, when known. */
    channelId?: string;
    /** Discord guild ID, when known. */
    guildId?: string;
}

type Action = "show" | "hide" | "blur";

interface Decision {
    action: Action;
    hostname: string | null;
}

/**
 * The core engine: given a media candidate, decide what to do with it.
 *
 * Order of evaluation is deliberate:
 *   1. HARD_BLACKLIST — always wins, cannot be bypassed by trust score, "off"
 *      mode, or any user-controlled allowlist.
 *   2. Mode "off" — short-circuit show.
 *   3. Trusted user (score ≥ 80) — short-circuit show.
 *   4. Per-(guild, channel) allowlist + favorites + always-trusted hosts.
 *   5. Fallback: hide (strict) or blur (balanced).
 *
 * @param candidate Media metadata gathered by a Webpack patch.
 */
function decideMedia(candidate: MediaCandidate): Decision {
    const hostname = extractHostname(candidate.url);
    const mode = resolveMode(candidate.guildId, candidate.channelId);

    // Phishing CDNs are blocked unconditionally — trust scores, "off" mode and
    // user-trusted users must NOT be able to override this.
    if (isBlacklisted(hostname)) {
        recordLog(candidate, hostname, "blocked");
        return { action: "hide", hostname };
    }

    if (mode === "off") {
        recordLog(candidate, hostname, "allowed");
        return { action: "show", hostname };
    }

    if (settings.store.enableTrustScore && candidate.userId && isTrusted(candidate.userId)) {
        recordLog(candidate, hostname, "allowed");
        return { action: "show", hostname };
    }

    const allowlist = resolveAllowlist(candidate.guildId, candidate.channelId);
    const decision = decideDomain(candidate.url, allowlist, getFavoriteHosts());

    if (decision.allowed) {
        recordLog(candidate, hostname, "allowed");
        return { action: "show", hostname };
    }

    if (mode === "balanced") {
        recordLog(candidate, hostname, "blurred");
        return { action: "blur", hostname };
    }

    recordLog(candidate, hostname, "blocked");
    return { action: "hide", hostname };
}

function recordLog(
    candidate: MediaCandidate,
    hostname: string | null,
    action: "blocked" | "blurred" | "allowed"
): void {
    if (!settings.store.blockLog) return;
    if (!hostname && action === "allowed") return;
    void appendLogEntry({
        timestamp: Date.now(),
        domain: hostname ?? "(unknown)",
        userId: candidate.userId ?? "",
        channelId: candidate.channelId ?? "",
        action
    });
}

/**
 * Persist the current channel/guild rule maps to DataStore.
 */
async function persistRules(): Promise<void> {
    try {
        await Promise.all([
            DataStore.set(CHANNEL_RULES_KEY, channelRules),
            DataStore.set(GUILD_RULES_KEY, guildRules)
        ]);
    } catch (err) {
        logger.warn("Failed to persist scoped rules", err);
    }
}

async function loadRules(): Promise<void> {
    try {
        const [chRaw, gRaw] = await Promise.all([
            DataStore.get<ScopeMap>(CHANNEL_RULES_KEY),
            DataStore.get<ScopeMap>(GUILD_RULES_KEY)
        ]);
        channelRules = chRaw && typeof chRaw === "object" ? chRaw : {};
        guildRules = gRaw && typeof gRaw === "object" ? gRaw : {};
    } catch {
        channelRules = {};
        guildRules = {};
    }
}

/**
 * Append a host to the global allowlist (used by the "Trust site" button).
 *
 * The host is validated against the same regex used by the settings UI so
 * placeholders like "(unknown)" — produced when extractHostname returns null
 * — can never poison `allowedDomains` and break the settings panel.
 */
function trustDomain(host: string): void {
    if (!host) return;
    if (validateDomainList(host) !== true) return;
    const cur = parseDomainList(settings.store.allowedDomains);
    if (cur.includes(host)) return;
    cur.push(host);
    settings.store.allowedDomains = cur.join(",");
}

interface ChannelSettingsModalProps {
    channelId: string;
    transitionState: import("@utils/modal").ModalProps["transitionState"];
    onClose: () => void;
}

/**
 * Modal opened from the channel context menu.
 */
function ChannelSettingsModal({ channelId, transitionState, onClose }: ChannelSettingsModalProps) {
    const initial = channelRules[channelId] ?? {};
    const [whitelist, setWhitelist] = useState<string>(initial.whitelist ?? "");
    const [mode, setMode] = useState<Mode | "inherit">(initial.mode ?? "inherit");
    const [error, setError] = useState<string | null>(null);

    function save(): void {
        const result = validateDomainList(whitelist);
        if (result !== true) {
            setError(result);
            return;
        }
        const next: ScopeRules = {};
        if (whitelist.trim().length > 0) next.whitelist = whitelist.trim();
        if (mode !== "inherit") next.mode = mode;
        if (Object.keys(next).length === 0) {
            delete channelRules[channelId];
        } else {
            channelRules[channelId] = next;
        }
        void persistRules();
        onClose();
    }

    return (
        <ModalRoot size={ModalSize.MEDIUM} transitionState={transitionState}>
            <ModalHeader>
                <Forms.FormTitle tag="h2">EthicalCord — channel rules</Forms.FormTitle>
                <ModalCloseButton onClick={onClose} />
            </ModalHeader>
            <ModalContent>
                <div style={{ marginBottom: "16px" }}>
                    <Forms.FormTitle>Mode</Forms.FormTitle>
                    <select
                        value={mode}
                        onChange={e => setMode(e.currentTarget.value as Mode | "inherit")}
                        style={{
                            width: "100%",
                            padding: "8px",
                            background: "var(--input-background)",
                            color: "var(--text-normal)",
                            border: "1px solid var(--background-modifier-accent)",
                            borderRadius: "4px",
                            marginBottom: "12px"
                        }}
                    >
                        <option value="inherit">Inherit from global / guild</option>
                        <option value="strict">Strict</option>
                        <option value="balanced">Balanced</option>
                        <option value="off">Off</option>
                    </select>
                </div>
                <div>
                    <Forms.FormTitle>Channel-specific allowlist</Forms.FormTitle>
                    <Forms.FormText>
                        Comma-separated. Merged with the global allowlist for this channel only.
                    </Forms.FormText>
                    <TextInput
                        value={whitelist}
                        placeholder="example.com, *.cdn.example.com"
                        onChange={(value: string) => {
                            setWhitelist(value);
                            setError(null);
                        }}
                    />
                    {error ? (
                        <Forms.FormText style={{ color: "var(--text-danger)" }}>{error}</Forms.FormText>
                    ) : null}
                </div>
            </ModalContent>
            <ModalFooter>
                <Button color={Button.Colors.BRAND} onClick={save}>
                    Save
                </Button>
                <Button color={Button.Colors.PRIMARY} look={Button.Looks.LINK} onClick={onClose}>
                    Cancel
                </Button>
            </ModalFooter>
        </ModalRoot>
    );
}

function openChannelSettings(channelId: string): void {
    openModal(props => (
        <ErrorBoundary>
            <ChannelSettingsModal
                channelId={channelId}
                transitionState={props.transitionState}
                onClose={props.onClose}
            />
        </ErrorBoundary>
    ));
}

/* -------------------------------------------------------------------------- */
/* Context menus                                                              */
/* -------------------------------------------------------------------------- */

const userContextPatch: NavContextMenuPatchCallback = (children, props: { user?: { id?: string } }) => {
    const userId = props?.user?.id;
    if (!userId) return;
    if (!settings.store.enableTrustScore) return;

    children.push(
        <Menu.MenuSeparator />,
        <Menu.MenuItem id="ethicalcord-trust-user" label="Trust this user (EthicalCord)" action={() => {
            void setScore(userId, TRUSTED_THRESHOLD);
        }} />,
        <Menu.MenuItem id="ethicalcord-block-user" label="Block media from user (EthicalCord)" action={() => {
            void adjustScore(userId, MANUAL_BLOCK_DELTA);
        }} />,
        <Menu.MenuItem id="ethicalcord-reset-user" label="Reset user score (EthicalCord)" action={() => {
            void setScore(userId, SCORE_MIN);
        }} />
    );
};

const channelContextPatch: NavContextMenuPatchCallback = (children, props: { channel?: { id?: string } }) => {
    const channelId = props?.channel?.id;
    if (!channelId) return;
    children.push(
        <Menu.MenuSeparator />,
        <Menu.MenuItem
            id="ethicalcord-channel-settings"
            label="EthicalCord settings"
            action={() => openChannelSettings(channelId)}
        />
    );
};

/* -------------------------------------------------------------------------- */
/* Flux listeners                                                             */
/* -------------------------------------------------------------------------- */

interface ReactionAddPayload {
    type: "MESSAGE_REACTION_ADD";
    userId: string;
    messageAuthorId?: string;
}

interface MessageCreatePayload {
    type: "MESSAGE_CREATE";
    message: {
        author?: { id?: string };
        message_reference?: { author_id?: string };
        referenced_message?: { author?: { id?: string } };
    };
}

const MessageStore = findByPropsLazy("getMessage", "getMessages");

function handleReactionAdd(payload: ReactionAddPayload): void {
    if (!settings.store.enableTrustScore) return;
    try {
        const me = UserStore.getCurrentUser?.()?.id;
        if (!me || payload.userId !== me) return;
        const authorId = payload.messageAuthorId;
        if (authorId && authorId !== me) {
            void adjustScore(authorId, AUTO_TRUST_DELTA);
        }
    } catch (err) {
        logger.warn("reaction handler failed", err);
    }
}

function handleMessageCreate(payload: MessageCreatePayload): void {
    if (!settings.store.enableTrustScore) return;
    try {
        const me = UserStore.getCurrentUser?.()?.id;
        if (!me) return;
        if (payload.message?.author?.id !== me) return;
        const refAuthor =
            payload.message?.message_reference?.author_id ??
            payload.message?.referenced_message?.author?.id;
        if (refAuthor && refAuthor !== me) {
            void adjustScore(refAuthor, AUTO_TRUST_DELTA);
        }
    } catch (err) {
        logger.warn("message-create handler failed", err);
    }
}

/* -------------------------------------------------------------------------- */
/* Public surface used by Webpack patches                                     */
/* -------------------------------------------------------------------------- */

interface PatchCandidate {
    url?: string;
    src?: string;
    href?: string;
    proxy_url?: string;
    type?: string;
    kind?: MediaKind;
    user?: { id?: string };
    author?: { id?: string };
    message?: { author?: { id?: string }; channel_id?: string };
    channel?: { id?: string; guild_id?: string };
}

function pickUrl(c: PatchCandidate): string {
    return c.url ?? c.src ?? c.href ?? c.proxy_url ?? "";
}

function pickKind(c: PatchCandidate): MediaKind {
    if (c.kind) return c.kind;
    const t = (c.type ?? "").toLowerCase();
    if (t.includes("gif")) return "GIF";
    if (t.includes("video")) return "Video";
    if (t.includes("image")) return "Image";
    return "Embed";
}

function buildCandidate(c: PatchCandidate): MediaCandidate {
    return {
        url: pickUrl(c),
        kind: pickKind(c),
        userId: c.user?.id ?? c.author?.id ?? c.message?.author?.id,
        channelId: c.channel?.id ?? c.message?.channel_id,
        guildId: c.channel?.guild_id
    };
}

const $self = {
    /**
     * Called from inside an embed/image/video render. Returns a node when the
     * media should be replaced, or `null` to fall through to the original
     * render.
     */
    renderForCandidate(c: PatchCandidate): React.ReactNode | null {
        try {
            const candidate = buildCandidate(c);
            const url = candidate.url;
            if (!url) return null;

            const sessionKey = `${candidate.channelId ?? ""}::${url}`;
            if (SESSION_REVEAL.has(sessionKey)) return null;

            const decision = decideMedia(candidate);
            if (decision.action === "show") return null;

            if (decision.action === "hide" && !settings.store.showInlineBar) {
                return <span style={{ display: "none" }} aria-hidden="true" />;
            }

            const host = decision.hostname ?? "(unknown)";
            return (
                <DecisionBar
                    src={url}
                    hostname={host}
                    kind={candidate.kind}
                    userId={candidate.userId}
                    onReveal={() => SESSION_REVEAL.add(sessionKey)}
                    onTrustDomain={h => trustDomain(h)}
                />
            );
        } catch (err) {
            logger.error("renderForCandidate failed", err);
            return null;
        }
    },
    /**
     * Predicate used by simpler patches that just want a yes/no answer.
     */
    shouldHide(c: PatchCandidate): boolean {
        try {
            const candidate = buildCandidate(c);
            if (!candidate.url) return false;
            const decision = decideMedia(candidate);
            return decision.action !== "show";
        } catch {
            return false;
        }
    }
};

/* -------------------------------------------------------------------------- */
/* Plugin definition                                                          */
/* -------------------------------------------------------------------------- */

export default definePlugin({
    name: "EthicalCord",
    description:
        "Filter media in Discord chats by allowlist, per-user trust score, and per-channel rules. " +
        "Blocked media is replaced by an inline decision bar with reveal / trust-site / trust-user actions.",
    authors: [{ name: "kozzllov", id: 0n }],
    tags: ["Privacy", "Chat", "Media"],
    settings,

    /*
     * NOTE: Vencord patches operate on minified Discord source, so the exact
     * `find` strings below are illustrative and may need to be tuned to the
     * current Discord build. The patches insert a call to
     * `$self.renderForCandidate(props)` before the original render and
     * short-circuit when it returns a non-null React node.
     */
    patches: [
        {
            find: "renderEmbed=",
            replacement: {
                match: /(renderEmbed=function\((\i)\)\{)/,
                replace: "$1const __ec=$self.renderForCandidate($2);if(__ec)return __ec;"
            },
            noWarn: true
        },
        {
            find: "renderAttachments=",
            replacement: {
                match: /(renderAttachments=function\((\i)\)\{)/,
                replace: "$1const __ec=$self.renderForCandidate($2);if(__ec)return __ec;"
            },
            noWarn: true
        },
        {
            find: ".embedVideo,",
            replacement: {
                match: /(function \i\((\i)\)\{)(?=[^}]*\.embedVideo)/,
                replace: "$1const __ec=$self.renderForCandidate($2);if(__ec)return __ec;"
            },
            noWarn: true
        }
    ],

    contextMenus: {
        "user-context": userContextPatch,
        "channel-context": channelContextPatch
    },

    flux: {
        MESSAGE_REACTION_ADD: handleReactionAdd as (e: unknown) => void,
        MESSAGE_CREATE: handleMessageCreate as (e: unknown) => void
    },

    renderForCandidate: $self.renderForCandidate,
    shouldHide: $self.shouldHide,

    async start() {
        SESSION_REVEAL.clear();
        await Promise.all([loadLog(), loadTrustScores(), loadRules()]);

        if (settings.store.autoTrustFriends && settings.store.enableTrustScore) {
            try {
                const friends: string[] = RelationshipStore?.getFriendIDs?.() ?? [];
                for (const id of friends) {
                    if (!isTrusted(id)) {
                        await setScore(id, FRIEND_DEFAULT_SCORE);
                    }
                }
            } catch (err) {
                logger.warn("autoTrustFriends failed", err);
            }
        }

        if (settings.store.syncFavorites) {
            try {
                await syncFavorites();
            } catch (err) {
                logger.warn("syncFavorites failed", err);
            }
        }

        // Suppress unused warnings — these are referenced inside JSX paths
        // that some linters can't follow back to imports.
        void FluxDispatcher;
        void MessageStore;
    },

    stop() {
        SESSION_REVEAL.clear();
        clearFavoriteHosts();
    }
});
