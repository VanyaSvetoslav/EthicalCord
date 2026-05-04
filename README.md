# EthicalCord

EthicalCord is a [Vencord](https://vencord.dev) **userplugin** that filters
in-message media (embeds, image attachments, video attachments, GIFs) against
an allowlist before they ever mount in the DOM, with optional per-user trust
scores, per-channel overrides, and a local block log.

> Status: **scaffold ready, patches need to be tuned to the current Discord
> build.** See [Patches](#patches) below.

## Features

| # | Feature | Where |
|---|---------|-------|
| 1 | Media filter engine — hostname-based decision before render | `index.tsx → renderForCandidate` |
| 2 | Allowlist with `*.subdomain` wildcards + hard blacklist | `utils/domainMatcher.ts` |
| 3 | Per-user trust score (0–100), auto bump / drop, JSON export | `utils/trustScore.ts` |
| 4 | Sync favorite GIF hosts into runtime allowlist | `utils/favoritesSync.ts` |
| 5 | Safe preview mode (CSS `filter: blur` + reveal animation) | `components/DecisionBar.tsx` |
| 6 | Context-aware rules — global → guild → channel | `index.tsx → resolveMode/resolveAllowlist` |
| 7 | Block log — FIFO 1000 entries, CSV export, top-5 analytics | `utils/blockLog.ts`, `components/SettingsTab.tsx` |
| 8 | Inline decision bar with favicon + 3 action buttons | `components/DecisionBar.tsx` |

## File layout

```
EthicalCord/
├── index.tsx                  ← definePlugin, settings, patches, context menus
├── components/
│   ├── DecisionBar.tsx        ← inline plate (eye-off icon, host, 3 buttons)
│   └── SettingsTab.tsx        ← settings panel: log table, top-domain analytics, JSON import/export
└── utils/
    ├── domainMatcher.ts       ← extractHostname, hostnameMatches, validateDomainList, decideDomain
    ├── trustScore.ts          ← getScore / adjustScore / setScore / import / export
    ├── blockLog.ts            ← appendLogEntry / getTopBlockedDomains / exportLogAsCsv
    └── favoritesSync.ts       ← REST call to /users/@me/favorite-gifs (with fallbacks)
```

## Settings

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `allowedDomains` | string | `tenor.com,*.tenor.com,media.tenor.com,giphy.com,*.giphy.com,clippy.com` | Comma-separated allowlist. Validated on save. |
| `defaultMode` | select | `strict` | Global preset: `strict` / `balanced` / `off`. |
| `syncFavorites` | boolean | `true` | Sync your favorite GIFs into the runtime allowlist. |
| `showInlineBar` | boolean | `true` | Show the inline decision bar instead of hiding blocked media. |
| `enableTrustScore` | boolean | `true` | Track per-user trust scores (0–100). |
| `autoTrustFriends` | boolean | `true` | Set Discord friends to score 80 on plugin start. |
| `blockLog` | boolean | `true` | Keep a local FIFO log of blocked / blurred media (max 1000). |

## Installing as a Vencord userplugin

1. Build Vencord from source — see
   [the official docs](https://docs.vencord.dev/installing/custom-plugins/).
2. Inside your Vencord checkout create the `src/userplugins` directory if it
   does not already exist.
3. Clone this repo into `src/userplugins/EthicalCord` (the folder name must
   match the plugin name):
   ```bash
   git clone https://github.com/VanyaSvetoslav/EthicalCord.git \
       src/userplugins/EthicalCord
   ```
4. Re-build Vencord (`pnpm build` or `pnpm watch`) and restart Discord.
5. Open *User Settings → Vencord → Plugins*, search for **EthicalCord**, and
   enable it.

## Type-checking the source standalone

This repo also includes a `tsconfig.json` and `package.json` so you can lint /
type-check the source without having to drop it into a Vencord checkout:

```bash
npm install            # pulls @vencord/types
npm run typecheck      # tsc --noEmit
```

## Context menu

| Where | Item | Action |
|-------|------|--------|
| User context | **Trust this user (EthicalCord)** | sets score to 80 |
| User context | **Block media from user (EthicalCord)** | score −20 |
| User context | **Reset user score (EthicalCord)** | score = 0 |
| Channel context | **EthicalCord settings** | opens a modal to set channel-specific mode + allowlist |

## Patches

Vencord plugins instrument minified Discord source via Webpack patches. The
patches in `index.tsx` insert a call to `$self.renderForCandidate(props)` into
the embed, attachment, and video render functions; if the helper returns a
non-null React node it short-circuits the original render.

The exact `find` / `match` strings below are the most fragile part of any
Vencord plugin and may need tuning when Discord re-mangles its bundle:

```ts
patches: [
    { find: "renderEmbed=",       /* … */ },
    { find: "renderAttachments=", /* … */ },
    { find: ".embedVideo,",       /* … */ }
]
```

If a patch fails to match you will see a warning in DevTools console and the
original media will simply render as-is. The plugin will not break Discord.

## Storage keys

All state is persisted via Vencord's `DataStore`:

| Key | Purpose |
|-----|---------|
| `EthicalCord_BlockLog_v1`     | block-log FIFO ring |
| `EthicalCord_TrustScores_v1`  | `{ userId: score }` map |
| `EthicalCord_ChannelRules_v1` | per-channel `{ mode, whitelist }` |
| `EthicalCord_GuildRules_v1`   | per-guild `{ mode, whitelist }` |

## License

GPL-3.0-or-later — see [LICENSE](./LICENSE).
