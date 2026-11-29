#!/usr/bin/env node
// SweepPro MCP stdio bridge.
//
// Speaks MCP over stdio (for Claude Desktop, Cursor, etc.) and forwards every
// request to the authenticated HTTP endpoint on the SweepPro API. All tool
// execution — including the money-movement approval gate — happens server-side;
// this process is a thin authenticated proxy and stores no state.
//
// Configuration (env only — never commit tokens):
//   SWEEP_MCP_URL    e.g. http://localhost:4000/mcp   (required)
//   SWEEP_MCP_TOKEN  mcp_… token minted via
//                    POST /api/admin/mcp-token (or an admin JWT)   (required)

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const URL_ENV = 'SWEEP_MCP_URL';
const TOKEN_ENV = 'SWEEP_MCP_TOKEN';

function required(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`[sweeppro-mcp] missing required env ${name} — see apps/mcp/README.md`);
    process.exit(1);
  }
  return v;
}

async function main(): Promise<void> {
  const endpoint = required(URL_ENV);
  const token = required(TOKEN_ENV);

  // Upstream: authenticated Streamable HTTP client to the API's /mcp endpoint.
  const upstream = new Client(
    { name: 'sweeppro-mcp-bridge', version: '1.0.0' },
    { capabilities: {} },
  );
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await upstream.connect(transport);

  // Downstream: stdio server MCP hosts connect to.
  const server = new Server(
    { name: 'sweeppro', version: '1.0.0' },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const res = await upstream.listTools();
    return { tools: res.tools };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    return upstream.callTool(request.params);
  });

  const stdio = new StdioServerTransport();
  await server.connect(stdio);
  console.error(`[sweeppro-mcp] bridging stdio ⇄ ${endpoint}`);
}

main().catch((e) => {
  console.error('[sweeppro-mcp] fatal:', e instanceof Error ? e.message : e);
  process.exit(1);
});
