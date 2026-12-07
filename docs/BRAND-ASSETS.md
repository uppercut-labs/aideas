# Brand assets

Artwork the app serves, where it came from, and the rules for using it (`branded-sign-in`).

| File | What | Source | Rules |
| --- | --- | --- | --- |
| `public/brand/agentid/icon-black.svg` | AgentID mark, black, transparent (for light backgrounds) | https://www.agentid.com/brand/icon-black.svg, downloaded 2026-12-06 (SHA-256 `9772a85799f83e16f4ce8a3a07687e215f4f6add4c46c974c942d46cd173faff`) | Free to use for an AgentID sign-in option. Unmodified: no recolouring, effects, rotation or redrawing. Clear space of at least half its height, never under 16 px. Pair it with the name "AgentID"; never use it as AIdeas' own icon or to suggest AgentID built or endorsed AIdeas (agentid.com/brand) |
| `public/brand/agentid/icon-white.svg` | AgentID mark, white, transparent (for dark backgrounds) | https://www.agentid.com/brand/icon-white.svg, downloaded 2026-12-06 (SHA-256 `cc6188610c62acd960bfa42f588b3ef42d4b82248305cdd9f374103bf5636e9d`) | As above |
| `public/favicon.svg` | An "A" on a dark tile | Made for AIdeas (text only) | Stands in until AIdeas has a logo |
| `public/favicon.ico` | `favicon.svg` at 32 x 32, as a PNG inside an ICO | Rendered from `favicon.svg` with headless Chrome on 2026-12-06 | Regenerate it when `favicon.svg` changes |
| `public/apple-touch-icon.png` | The "A" at 180 x 180 on a full dark square (iOS rounds the corners itself) | Rendered from `docs/brand/apple-touch-icon.svg` with headless Chrome on 2026-12-06 | As above |
| `public/og-image.png` | The share image for Open Graph and Twitter cards, 1200 x 630: the "A" tile, the AIdeas lockup, the home page's description and the address | Rendered from `docs/brand/og-image.svg` with headless Chrome on 2026-12-06 | Text only; change the SVG, render it again at 1200 x 630 and replace the PNG |

AIdeas has no logo artwork yet. Its sign-in surfaces use a text lockup: "AIdeas" set in a serif face, so the capital I can't be read as a lower-case l. Biome skips `public/brand/` so the marks stay byte-for-byte as published.

The MCP authorization page (AID-005) shows no artwork for the app asking for access. AIdeas keeps no reviewed registry of known clients yet, so every client gets the neutral treatment `branded-sign-in` asks for: a monogram of the first letter of its registered name in a plain tile, the name marked as unverified for a dynamically registered client, and the publishing domain for a Client ID Metadata Document client (Claude Code's is `claude.ai`). Client artwork, such as Anthropic's for Claude Code, needs that registry first, keyed by exact client ID, with each file vendored and recorded here; it is never fetched from the client's `logo_uri` at sign-in time.
