# Changelog

## 0.1.4

- Fix: `yt-core-mcp auth` shows `npx` login commands and the full vault list.
- Docs: terminal commands without `-y` (mentioned as optional).
- Dependencies: `@googleapis/youtube` 40.1.0, `google-auth-library` 11.3.4.

## 0.1.3

- Security: `cross-spawn` updated to 7.1.2 (GHSA-ghv9-86vm-4v8m, used by the MCP SDK).

## 0.1.2

- Simpler docs for MCP users: plain-English setup, fixed Windows paths, all commands in one section.
- README diagrams as SVG images (npm can show them).

## 0.1.1

- New easy setup guide around `npx -y yt-core-mcp` (README, quick guide, docs).
- First release published by the GitHub Actions workflow (npm trusted publishing).

## 0.1.0

First npm release.

- MCP server for your own YouTube channel: live streams, videos, uploads, thumbnails, playlists, channel, search.
- Optional permission groups: `engagement` (captions, comments) and `analytics`.
- Terminal-only login (`yt-core-mcp auth`) with PKCE; refresh token stored in the OS vault.
- Confirmations before risky actions; local file access limited to `YT_CORE_MCP_MEDIA_ROOT`.
- Node.js 22+.
