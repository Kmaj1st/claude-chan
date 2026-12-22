# MCP setup

claude-chan exposes a local MCP server (claude-chan-mcp) plus a WebSocket hub that browser pages connect to.

## Start

```bash
npm run build:server
node server/dist/cli.js
```

Environment:

| Variable | Default | Meaning |
|---|---|---|
| CLAUDE_CHAN_TOKEN | random per start | Shared token for hub and HTTP, at least 16 characters. Printed to stderr only when generated. |
| CLAUDE_CHAN_PORT | 8765 | WebSocket hub port (loopback only). |
| CLAUDE_CHAN_HTTP_PORT | unset | Also serve streamable HTTP at `http://127.0.0.1:<port>/mcp` (Bearer token). |

Flag --http-only skips stdio (requires CLAUDE_CHAN_HTTP_PORT).
stdout carries the MCP protocol; all logs go to stderr.

## .mcp.json (stdio)

```json
{
  "mcpServers": {
    "claude-chan": {
      "command": "node",
      "args": ["server/dist/cli.js"],
      "env": { "CLAUDE_CHAN_TOKEN": "change-me-to-a-long-random-token", "CLAUDE_CHAN_PORT": "8765" }
    }
  }
}
```

## .mcp.json (HTTP)

```json
{
  "mcpServers": {
    "claude-chan": {
      "type": "http",
      "url": "http://127.0.0.1:8766/mcp",
      "headers": { "Authorization": "Bearer change-me-to-a-long-random-token" }
    }
  }
}
```

Start the server with:

```bash
CLAUDE_CHAN_HTTP_PORT=8766 CLAUDE_CHAN_TOKEN=change-me-to-a-long-random-token node server/dist/cli.js --http-only
```

## Tools

- claude_chan_act: play a motion/expression and/or say a line (see schema/claude_chan_act.json).
- claude_chan_say: show a speech bubble.
- claude_chan_set_mood: set the idle mood.
- claude_chan_set_state: report the agent state (idle, listening, thinking, working, waiting, speaking, success, error, sleeping); the mascot picks motion, expression and mood.
- claude_chan_list_motions: list the available motions, expressions, moods and priorities.
- claude_chan_set_position: move the mascot; x and y are fractions from 0 to 1 (0 = left/top, 1 = right/bottom). Only when the user asks; ignored when the page docks the mascot.
- claude_chan_reset_position: put the mascot back at its home spot.

There are deliberately no hide/show tools: only the user hides the mascot, with the console commands ([API.md](API.md#console-commands)).

## System prompt snippet

```text
You have a mascot, Claude-chan, driven by the claude_chan_* tools.
Call claude_chan_act briefly when starting, finishing or failing a task.
Use claude_chan_say for short messages (one sentence). Do not spam; skip it when idle.
```

## Connecting a page

The package ships the browser side of the hub: connectHub(controller, { token, port?, host?, reconnect?, onStatus? }) returns a disconnect function. Use the same token as the server. Defaults: host 127.0.0.1, port 8765, reconnect with backoff (1 s up to 15 s). Every message is validated with parseCommand before it runs; messages over 4096 characters are ignored.

The demo page (npm run dev) has an "MCP hub (local)" row: enter the token and port, then press connect to drive the mascot from MCP tool calls. A hot-loaded mascot connects with the hub option ([HOT-LOAD.md](HOT-LOAD.md#options)).

The token ends up in the page, so use this only for local pages.

## Security

The hub binds to loopback, requires the token, checks the Origin header (loopback origins only) and bounds message sizes; at most 16 pages can connect. Tool calls are limited to 10 per second (claude_chan_list_motions does not count). Keep the token out of shared configs.
