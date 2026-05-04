/*
 * EthicalCord — Vencord plugin
 * components/DecisionBar.tsx — inline plate shown in place of blocked /
 * blurred media. Lets the user reveal once, trust the domain, or trust the
 * uploader.
 */

import ErrorBoundary from "@components/ErrorBoundary";
import { Button, Forms, useState } from "@webpack/common";

import { setScore, TRUSTED_THRESHOLD } from "../utils/trustScore";

export type MediaKind = "GIF" | "Image" | "Video" | "Embed";

export interface DecisionBarProps {
    /** Final URL of the media (used for the original render and favicon). */
    src: string;
    /** Lower-cased hostname extracted from `src`. */
    hostname: string;
    /** Best-effort detection of media kind to label the plate. */
    kind: MediaKind;
    /** Discord user ID of the message author, when known. */
    userId?: string;
    /** Called when the user wants to reveal this single piece of media. */
    onReveal: () => void;
    /**
     * Called when the user wants to permanently trust the domain. The plugin
     * appends the host to the user's allowlist.
     */
    onTrustDomain: (host: string) => void;
    /**
     * Optional renderer for the underlying media when `revealed` is true. If
     * omitted, the bar simply hides itself and the host renders the original
     * subtree on the next pass.
     */
    renderMedia?: () => React.ReactNode;
}

const KIND_LABEL: Record<MediaKind, string> = {
    GIF: "GIF",
    Image: "Image",
    Video: "Video",
    Embed: "Embed"
};

function buildFaviconUrl(host: string): string {
    const safe = encodeURIComponent(host);
    return `https://www.google.com/s2/favicons?domain=${safe}&sz=32`;
}

const containerStyle: React.CSSProperties = {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    padding: "8px 12px",
    margin: "4px 0",
    width: "100%",
    maxWidth: "432px",
    boxSizing: "border-box",
    border: "1px solid var(--background-modifier-accent)",
    borderRadius: "6px",
    background: "var(--background-secondary)",
    color: "var(--text-normal)",
    fontSize: "14px",
    lineHeight: "20px"
};

const faviconStyle: React.CSSProperties = {
    width: "20px",
    height: "20px",
    flex: "0 0 20px",
    borderRadius: "4px",
    background: "var(--background-tertiary)"
};

const infoStyle: React.CSSProperties = {
    flex: "1 1 auto",
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    overflow: "hidden"
};

const hostStyle: React.CSSProperties = {
    fontWeight: 600,
    color: "var(--header-primary)",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis"
};

const subStyle: React.CSSProperties = {
    color: "var(--text-muted)",
    fontSize: "12px"
};

const buttonsStyle: React.CSSProperties = {
    display: "flex",
    gap: "6px",
    flex: "0 0 auto"
};

const blurWrapStyle: React.CSSProperties = {
    position: "relative",
    display: "inline-block",
    overflow: "hidden",
    borderRadius: "6px"
};

const blurOverlayStyle = (revealed: boolean): React.CSSProperties => ({
    filter: revealed ? "blur(0px)" : "blur(24px)",
    transition: "filter 300ms ease",
    pointerEvents: revealed ? "auto" : "none"
});

/**
 * Inline decision plate. Wrapped in an ErrorBoundary so a render failure in
 * here can never break the surrounding message.
 */
export const DecisionBar = ErrorBoundary.wrap(function DecisionBar(props: DecisionBarProps) {
    const { src, hostname, kind, userId, onReveal, onTrustDomain, renderMedia } = props;
    const [revealed, setRevealed] = useState(false);

    function handleReveal(): void {
        setRevealed(true);
        try {
            onReveal();
        } catch {
            // ignore listener errors
        }
    }

    function handleTrustDomain(): void {
        try {
            onTrustDomain(hostname);
        } catch {
            // ignore
        }
        setRevealed(true);
    }

    function handleTrustUser(): void {
        if (!userId) return;
        void setScore(userId, TRUSTED_THRESHOLD);
        setRevealed(true);
    }

    if (revealed && renderMedia) {
        return (
            <div style={blurWrapStyle}>
                <div style={blurOverlayStyle(true)}>{renderMedia()}</div>
            </div>
        );
    }

    if (revealed) {
        return (
            <div style={blurWrapStyle}>
                <img
                    src={src}
                    alt=""
                    style={{ ...blurOverlayStyle(true), maxWidth: "400px", maxHeight: "300px" }}
                />
            </div>
        );
    }

    return (
        <div role="group" aria-label={`Blocked media from ${hostname}`} style={containerStyle}>
            <img
                src={buildFaviconUrl(hostname)}
                alt=""
                style={faviconStyle}
                onError={e => {
                    (e.currentTarget as HTMLImageElement).style.visibility = "hidden";
                }}
            />
            <div style={infoStyle}>
                <Forms.FormTitle tag="h5" style={hostStyle as never}>
                    {hostname}
                </Forms.FormTitle>
                <span style={subStyle}>
                    {KIND_LABEL[kind]} blocked by EthicalCord
                </span>
            </div>
            <div style={buttonsStyle}>
                <Button
                    size={Button.Sizes.SMALL}
                    color={Button.Colors.PRIMARY}
                    onClick={handleReveal}
                >
                    Show once
                </Button>
                <Button
                    size={Button.Sizes.SMALL}
                    color={Button.Colors.GREEN}
                    onClick={handleTrustDomain}
                >
                    Trust site
                </Button>
                {userId ? (
                    <Button
                        size={Button.Sizes.SMALL}
                        color={Button.Colors.LINK}
                        onClick={handleTrustUser}
                    >
                        Trust user
                    </Button>
                ) : null}
            </div>
        </div>
    );
}, { noop: true });
