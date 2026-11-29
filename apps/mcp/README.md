# @sweeppro/mcp — SweepPro MCP stdio bridge

Exposes the SweepPro administration tool layer to any MCP client that speaks
stdio (Claude Desktop, Cursor, Windsurf, …) by forwarding to the API's
authenticated HTTP endpoint (`POST /mcp`, Streamable HTTP, stateless).

All enforcement — auth scopes and the **money-movement approval gate** — lives
server-side. This process holds no state and never sees tool internals beyond
request/response.

## Configure

```bash
npm install -w apps/mcp && npm run build -w apps/mcp
```

Mint a token (admin JWT required):

```bash
curl -X POST http://localhost:4000/api/admin/mcp-token \
  -H "Authorization: Bearer <admin-jwt>" \
  -H "Content-Type: application/json" \
  -d '{"label":"claude-desktop","scopes":["read","write"]}'
# → { "token": "mcp_…", … }  (shown once)
```

Scopes: `read`, `write`, `money:write`, `admin`. Money-moving tools
(`sweep_execute`, `wallet_operate`, `bank_transfer`, `repo_order_*`,
`billing_set_plan`) require `money:write` for direct human use; calls made by
the AI administrator always create an approval request instead.

## Claude Desktop / Cursor config

```json
{
  "mcpServers": {
    "sweep": {
      "command": "node",
      "args": ["C:/laragon/www/sweep/apps/mcp/dist/index.js"],
      "env": {
        "SWEEP_MCP_URL": "http://localhost:4000/mcp",
        "SWEEP_MCP_TOKEN": "mcp_…"
      }
    }
  }
}
```

Never commit `SWEEP_MCP_TOKEN` — env only.
