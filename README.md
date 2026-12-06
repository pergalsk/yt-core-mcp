# yt-core-mcp

Local stdio MCP server for **your own YouTube channel**: live streams, videos, uploads, playlists, captions, comments and analytics. Official Google APIs only, runs only on your computer.

Website: [yt-core-mcp.bytenose.com](https://yt-core-mcp.bytenose.com) — [Quick guide](https://yt-core-mcp.bytenose.com/quick-guide) · [Docs](https://yt-core-mcp.bytenose.com/docs)

## What it can do

- **Live streams**: schedule, update, publish, list and delete broadcasts; list streams.
- **Videos**: read and edit details, set a thumbnail, upload, delete. Settings: audio language, license, altered (AI) content, paid promotion, recording date, brand partner.
- **Playlists**: list, create, add and remove videos.
- **Channel**: channel info, video categories, trending videos, public search.
- **Captions**: list and upload caption tracks. Needs *engagement*.
- **Comments**: read comments and reply. Needs *engagement*.
- **Analytics**: overview, top videos, one video, daily numbers, traffic sources, audience, countries, watch time. Needs *analytics*.

Each tool description tells the model which permission it needs and how much quota it costs.

## Setup

Let your AI run your own YouTube channel. It needs a few minutes of one-time setup. You need Node.js 22+ and the Google account that owns the channel.

1. **Add the server to your MCP client** (Windows needs `cmd /c`, see [Connect options](#connect-options)):
   ```sh
   claude mcp add yt-core -- npx -y yt-core-mcp
   ```
   Or in a JSON config:
   ```json
   {
     "mcpServers": {
       "yt-core": {
         "command": "npx",
         "args": ["-y", "yt-core-mcp"]
       }
     }
   }
   ```
   Check: reconnect your client and ask *"Check yt-core auth status"*. "Not logged in" is fine for now.
2. **Create your own Google app** (one time, about 10 minutes).
   *Why?* To change your channel, Google lets programs in only through a registered app. Tools that skip this can only read public data, or they send your data through their own servers. With your own app, your data goes only between your computer and Google, and you get your own daily quota.
   In [Google Cloud Console](https://console.cloud.google.com/):
   - Create a new project.
   - Enable **YouTube Data API v3** (and **YouTube Analytics API** if you want analytics).
   - Set up the consent screen (*Google Auth Platform*): audience **External**.
   - Publish the app **In production** (in *Testing* mode Google logs you out every 7 days).
   - Create an OAuth client of type **Desktop app** and download its JSON file.
   - Rename the JSON file to `client_secret.json` and move it here (make the `yt-core-mcp` folder first):
     ```sh
     %APPDATA%\yt-core-mcp\client_secret.json         # Windows
     ~/.config/yt-core-mcp/client_secret.json         # macOS and Linux
     ```
3. **Log in** in a terminal. Your browser opens; sign in with the channel owner account and approve:
   ```sh
   npx -y yt-core-mcp auth
   ```
   *Why a terminal?* So only you can log in. The AI never sees your password or token.
   Google warns that the app isn't verified. Choose *Advanced → Go to … (unsafe)*.
   *Why is this safe?* It's your own app from step 2. Google reviews only apps that many people use. You are its only user, and the access goes only to the server on your computer.
   For captions, comments and analytics, add `--add all` (see [Commands](#commands)). Then reconnect your client.

## Connect options

### Claude Code

The basic command:

```sh
claude mcp add yt-core -- npx -y yt-core-mcp
```

Optional parts you can add:

- **Use it in all projects**: add `-s user` after `yt-core`.
- **Allow file uploads**: add `-e YT_CORE_MCP_MEDIA_ROOT=<folder>` after `yt-core`.
- **Windows**: put `cmd /c` before `npx`.

All together on Windows, with `D:/Media/YouTube` as the upload folder:

```sh
claude mcp add yt-core -s user -e YT_CORE_MCP_MEDIA_ROOT=D:/Media/YouTube -- cmd /c npx -y yt-core-mcp
```

### JSON config (Claude Desktop and others)

Settings go in `env`. On Windows, use `cmd` as the command:

```json
{
  "mcpServers": {
    "yt-core": {
      "command": "cmd",
      "args": ["/c", "npx", "-y", "yt-core-mcp"],
      "env": { "YT_CORE_MCP_MEDIA_ROOT": "D:/Media/YouTube" }
    }
  }
}
```

On macOS and Linux, use `"command": "npx"` and leave `/c` and `npx` out of `args`.

## Commands

Run these in a terminal. The model can't run them for you — login stays with you.

```sh
npx yt-core-mcp auth                   # log in
npx yt-core-mcp auth --add analytics   # add one permission group
npx yt-core-mcp auth --add all         # add all permission groups
npx yt-core-mcp auth --status          # show login and granted groups
npx yt-core-mcp auth --logout          # log out and revoke access at Google
```

The first time, `npx` asks *"Ok to proceed?"* before it downloads the package. To skip that question, add `-y`: `npx -y yt-core-mcp auth`.

## Permission groups

- **core** (always, scope `youtube`): live streams, videos, uploads, thumbnails, playlists, channel, search.
- **engagement** (optional, scope `youtube.force-ssl`): captions and comments.
- **analytics** (optional, scope `yt-analytics.readonly`): analytics reports, read only.

The first login asks only for *core*. Add the others any time (see [Commands](#commands)). If a tool needs a group you don't have, it tells you what to run.

## Settings

All settings are environment variables, set in your MCP client config.

| Variable | Default | Meaning |
|---|---|---|
| `YT_CORE_MCP_MEDIA_ROOT` | not set ⇒ uploads off | The only folder the server may read files from. |
| `YT_CORE_MCP_TIMEZONE` | `Europe/Bratislava` | Default time zone for live stream start times. |
| `YT_CORE_MCP_REGION` | `SK` | Default region for trending videos and categories. |
| `YT_CORE_MCP_CLIENT_FILE` | app data folder | Custom path to the Google client JSON file. |

## Change settings or update

- **Claude Code**: remove the server and add it again with the new options. Then reconnect with `/mcp`.
- **JSON config**: edit `env` and restart the client.
- **More permissions**: add a group (see [Commands](#commands)), then reconnect.
- **New version**: `npx` may keep an old cached copy. Run any command once with `yt-core-mcp@latest` instead of `yt-core-mcp`, then reconnect.

## How it works

![Login flow: log in in a terminal, Google sends a code to 127.0.0.1, the refresh token is saved in the system password vault](https://yt-core-mcp.bytenose.com/diagrams/login-flow.svg)

![Tool call: permission check, confirmation for risky actions, then the YouTube API](https://yt-core-mcp.bytenose.com/diagrams/tool-call.svg)

## Security

- **Login only in a terminal**: the model can't log in, add permissions or see tokens.
- **Secure login**: OAuth for installed apps with PKCE and a state check, redirect only to 127.0.0.1, 5-minute timeout.
- **Least access**: basic YouTube access by default, more only when you add it.
- **Token** kept in the system password vault (Windows Credential Manager, macOS Keychain, Secret Service). Logging out also revokes it at Google.
- **Confirmations** (MCP elicitation) before deleting, replying, publishing or making anything public. Clients without elicitation get a refusal.
- **Untrusted text**: titles, descriptions and comments are marked as data, not instructions.
- **Files**: read only from the one upload folder; no links or escapes; type and size checks (thumbnail 2 MB, video 256 GB, caption 100 MB).
- **Supply chain**: exact dependency versions, no install scripts, npm provenance on releases.

You can remove access any time in your [Google account permissions](https://myaccount.google.com/permissions).

## Quota

- Each Google project gets **10,000 units per day**. Most reads cost 1, most writes 50.
- Uploads and public search have their own limit: 100 per day each.
- Analytics has a separate quota.
- Details: [YouTube quota costs](https://developers.google.com/youtube/v3/determine_quota_cost).

## Troubleshooting

- **Not logged in** or **login expired**: log in again. If it expires every 7 days, publish your Google app *In production*.
- **Permission not granted**: add the group (see [Commands](#commands)), then reconnect.
- **Client file not found**: check the file is `client_secret.json` in the `yt-core-mcp` folder in your app data folder.
- **Client does not support elicitation**: your MCP client can't ask for confirmation. Use one that can, like Claude Code.
- **Uploaded videos stay private**: Google keeps uploads from unverified projects private until a YouTube audit.
- **File upload refused**: set the upload folder ([Settings](#settings)) and put the file inside it.

## Development

```sh
git clone https://github.com/pergalsk/yt-core-mcp.git
cd yt-core-mcp
npm ci
npm run lint && npm run typecheck && npm test && npm run build
```

- Use your local build in Claude Code: `claude mcp add yt-core -- node <repo folder>/dist/bin.js`.
- Release: bump `version` in `package.json`, merge, then push a tag `vX.Y.Z`. The *Publish to npm* workflow publishes it.
- Website (`web/`): plain HTML + CSS on Vercel. Preview with `npx serve web`.
