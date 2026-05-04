/*
 * EthicalCord — Vencord plugin
 * components/SettingsTab.tsx — secondary settings panel that renders the
 * block log, top-domain analytics, and trust-list import / export.
 *
 * Shown via a `OptionType.COMPONENT` field on the plugin settings so users
 * see it next to the regular toggles in the Vencord plugins page.
 */

import ErrorBoundary from "@components/ErrorBoundary";
import { Button, Forms, useEffect, useState } from "@webpack/common";

import {
    BlockLogEntry,
    clearLog,
    exportLogAsCsv,
    getCachedLog,
    getTopBlockedDomains,
    loadLog,
    subscribeToLog
} from "../utils/blockLog";
import {
    exportScoresAsJson,
    getAllScores,
    importScores,
    loadTrustScores,
    subscribeToTrust,
    TRUSTED_THRESHOLD
} from "../utils/trustScore";

const sectionStyle: React.CSSProperties = {
    marginTop: "16px",
    padding: "12px",
    border: "1px solid var(--background-modifier-accent)",
    borderRadius: "6px",
    background: "var(--background-secondary)"
};

const tableStyle: React.CSSProperties = {
    width: "100%",
    borderCollapse: "collapse",
    fontSize: "12px",
    color: "var(--text-normal)"
};

const thStyle: React.CSSProperties = {
    textAlign: "left",
    padding: "4px 6px",
    borderBottom: "1px solid var(--background-modifier-accent)",
    color: "var(--header-secondary)",
    fontWeight: 600,
    fontSize: "11px",
    textTransform: "uppercase",
    letterSpacing: "0.5px"
};

const tdStyle: React.CSSProperties = {
    padding: "4px 6px",
    borderBottom: "1px solid var(--background-modifier-accent)",
    verticalAlign: "top"
};

const buttonRowStyle: React.CSSProperties = {
    display: "flex",
    gap: "8px",
    marginTop: "10px",
    flexWrap: "wrap"
};

const mutedStyle: React.CSSProperties = {
    color: "var(--text-muted)",
    fontStyle: "italic",
    fontSize: "12px"
};

const PAGE_SIZE = 50;

function formatTimestamp(ts: number): string {
    try {
        return new Date(ts).toLocaleString();
    } catch {
        return String(ts);
    }
}

function downloadFile(filename: string, mime: string, data: string): void {
    try {
        const blob = new Blob([data], { type: mime });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5_000);
    } catch {
        // ignore — best effort
    }
}

async function pickJsonFile(): Promise<string | null> {
    return new Promise(resolve => {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = "application/json,.json";
        input.onchange = () => {
            const file = input.files?.[0];
            if (!file) {
                resolve(null);
                return;
            }
            const reader = new FileReader();
            reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
            reader.onerror = () => resolve(null);
            reader.readAsText(file);
        };
        input.click();
    });
}

interface AnalyticsRow {
    domain: string;
    count: number;
}

/**
 * The actual settings tab. Wrapped in `ErrorBoundary` so a render error here
 * can never crash the surrounding plugin page.
 */
export const SettingsTab = ErrorBoundary.wrap(function SettingsTab() {
    const [entries, setEntries] = useState<readonly BlockLogEntry[]>(getCachedLog());
    const [analytics, setAnalytics] = useState<AnalyticsRow[]>([]);
    const [scoreCount, setScoreCount] = useState<number>(Object.keys(getAllScores()).length);
    const [trustedCount, setTrustedCount] = useState<number>(
        Object.values(getAllScores()).filter(v => v >= TRUSTED_THRESHOLD).length
    );

    useEffect(() => {
        let cancelled = false;
        void loadLog().then(initial => {
            if (!cancelled) {
                setEntries(initial);
                setAnalytics(getTopBlockedDomains());
            }
        });
        void loadTrustScores().then(scores => {
            if (cancelled) return;
            setScoreCount(Object.keys(scores).length);
            setTrustedCount(Object.values(scores).filter(v => v >= TRUSTED_THRESHOLD).length);
        });

        const unsubLog = subscribeToLog(next => {
            if (cancelled) return;
            setEntries(next);
            setAnalytics(getTopBlockedDomains());
        });
        const unsubTrust = subscribeToTrust(scores => {
            if (cancelled) return;
            setScoreCount(Object.keys(scores).length);
            setTrustedCount(Object.values(scores).filter(v => v >= TRUSTED_THRESHOLD).length);
        });

        return () => {
            cancelled = true;
            unsubLog();
            unsubTrust();
        };
    }, []);

    function handleExportCsv(): void {
        const csv = exportLogAsCsv();
        const date = new Date().toISOString().slice(0, 10);
        downloadFile(`ethicalcord-log-${date}.csv`, "text/csv;charset=utf-8", csv);
    }

    function handleClearLog(): void {
        void clearLog();
    }

    function handleExportTrust(): void {
        const json = exportScoresAsJson();
        const date = new Date().toISOString().slice(0, 10);
        downloadFile(`ethicalcord-trust-${date}.json`, "application/json", json);
    }

    async function handleImportTrust(): Promise<void> {
        const text = await pickJsonFile();
        if (!text) return;
        try {
            const parsed = JSON.parse(text);
            await importScores(parsed);
        } catch {
            // ignore — invalid JSON
        }
    }

    const recent = entries.slice(-PAGE_SIZE).reverse();

    return (
        <div>
            <section style={sectionStyle}>
                <Forms.FormTitle tag="h3">Top blocked domains (7 days)</Forms.FormTitle>
                {analytics.length === 0 ? (
                    <span style={mutedStyle}>No blocks recorded yet.</span>
                ) : (
                    <table style={tableStyle}>
                        <thead>
                            <tr>
                                <th style={thStyle}>#</th>
                                <th style={thStyle}>Domain</th>
                                <th style={thStyle}>Count</th>
                            </tr>
                        </thead>
                        <tbody>
                            {analytics.map((row, i) => (
                                <tr key={row.domain}>
                                    <td style={tdStyle}>{i + 1}</td>
                                    <td style={tdStyle}>{row.domain}</td>
                                    <td style={tdStyle}>{row.count}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                )}
            </section>

            <section style={sectionStyle}>
                <Forms.FormTitle tag="h3">Block log (last {PAGE_SIZE})</Forms.FormTitle>
                {recent.length === 0 ? (
                    <span style={mutedStyle}>Log is empty.</span>
                ) : (
                    <div style={{ maxHeight: "320px", overflow: "auto" }}>
                        <table style={tableStyle}>
                            <thead>
                                <tr>
                                    <th style={thStyle}>Time</th>
                                    <th style={thStyle}>Action</th>
                                    <th style={thStyle}>Domain</th>
                                    <th style={thStyle}>User</th>
                                    <th style={thStyle}>Channel</th>
                                </tr>
                            </thead>
                            <tbody>
                                {recent.map((e, i) => (
                                    <tr key={`${e.timestamp}-${i}`}>
                                        <td style={tdStyle}>{formatTimestamp(e.timestamp)}</td>
                                        <td style={tdStyle}>{e.action}</td>
                                        <td style={tdStyle}>{e.domain}</td>
                                        <td style={tdStyle}>{e.userId || "—"}</td>
                                        <td style={tdStyle}>{e.channelId || "—"}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
                <div style={buttonRowStyle}>
                    <Button size={Button.Sizes.SMALL} onClick={handleExportCsv}>
                        Export as CSV
                    </Button>
                    <Button
                        size={Button.Sizes.SMALL}
                        color={Button.Colors.RED}
                        onClick={handleClearLog}
                    >
                        Clear log
                    </Button>
                </div>
            </section>

            <section style={sectionStyle}>
                <Forms.FormTitle tag="h3">Trust list</Forms.FormTitle>
                <Forms.FormText>
                    {scoreCount} known user{scoreCount === 1 ? "" : "s"} •{" "}
                    {trustedCount} trusted (score ≥ {TRUSTED_THRESHOLD}).
                </Forms.FormText>
                <div style={buttonRowStyle}>
                    <Button size={Button.Sizes.SMALL} onClick={handleExportTrust}>
                        Export trust list (JSON)
                    </Button>
                    <Button size={Button.Sizes.SMALL} onClick={() => void handleImportTrust()}>
                        Import trust list (JSON)
                    </Button>
                </div>
            </section>
        </div>
    );
}, { noop: true });

export default SettingsTab;
