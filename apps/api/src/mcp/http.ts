// MCP surface mounting: the authenticated /mcp StreamableHTTP endpoint plus
// the admin REST endpoints for tokens and the AI-approval queue.
//
//   POST /mcp          — JSON-RPC (tools/list, tools/call, …), stateless
//   GET  /mcp          — handled by the transport (405 in stateless mode)
//   DELETE /mcp        — handled by the transport (405 in stateless mode)
//   POST /api/admin/mcp-token              — mint an mcp_ token (once shown)
//   GET  /api/admin/mcp-tokens             — list tokens (hashes never leave)
//   DELETE /api/admin/mcp-tokens/:id       — revoke
//   GET  /api/admin/ai-approvals           — approval queue
//   POST /api/admin/ai-approvals/:id/approve|deny
//   GET  /api/admin/ai-actions             — AI admin action log
//   GET  /api/admin/ai-admin/status        — service status for the portal

import type { Express, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { JWT_SECRET, auth, requireRole, appendAudit } from '../index.js';
import { aiAdminStatus } from '../aiAdmin.js';
import { callTool, executeApprovedTool, listTools, type ToolActor } from './tools.js';
import { mintMcpToken, listMcpTokens, revokeMcpToken, verifyMcpToken, MCP_SCOPES } from './tokens.js';
import {
  listApprovals, decideApproval, markExecuted, markExecutionError,
  listAiActions,
} from './approvals.js';

const ADMIN_SCOPES = ['read', 'write', 'money:write', 'admin'];

interface McpAuthInfo { actor: ToolActor }
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request { mcpAuth?: McpAuthInfo }
  }
}

/** Bearer auth for /mcp: admin JWT (full scopes) or a scoped mcp_ token. */
async function mcpAuth(req: Request, res: Response, next: () => void) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) { res.status(401).json({ error: 'Missing bearer token' }); return; }
  const token = header.slice(7);
  if (token.startsWith('mcp_')) {
    const rec = await verifyMcpToken(token);
    if (!rec) { res.status(401).json({ error: 'Invalid or revoked MCP token' }); return; }
    req.mcpAuth = { actor: { kind: 'mcp', id: rec.id, label: rec.label, scopes: rec.scopes } };
    return next();
  }
  try {
    const payload = jwt.verify(token, JWT_SECRET) as { sub: string; role: string };
    if (payload.role !== 'admin') { res.status(403).json({ error: 'MCP endpoint requires an admin credential' }); return; }
    req.mcpAuth = { actor: { kind: 'admin', id: payload.sub, label: 'admin', scopes: ADMIN_SCOPES } };
    return next();
  } catch {
    res.status(401).json({ error: 'Invalid token' });
  }
}

/** One stateless MCP server+transport pair per HTTP request. */
async function handleMcp(req: Request, res: Response) {
  const mcpAuthInfo = req.mcpAuth;
  if (!mcpAuthInfo) { res.status(401).json({ error: 'Unauthorized' }); return; }
  const actor = mcpAuthInfo.actor;

  const server = new Server(
    { name: 'sweeppro', version: '1.0.0' },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: listTools() }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const out = await callTool(name, (args ?? {}) as Record<string, unknown>, actor);
    const payload = out.requiresApproval
      ? { requiresApproval: true, approvalId: out.approvalId, approval: out.result }
      : out.result;
    // JSON.stringify(undefined) === undefined — coerce so `text` is always a string.
    const text = JSON.stringify(payload === undefined ? (out.ok ? null : { error: out.error }) : payload, null, 2);
    return {
      content: [{ type: 'text' as const, text }],
      isError: !out.ok,
    };
  });

  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on('close', () => { void transport.close(); void server.close(); });
  try {
    await server.connect(transport);
    // req.body is already parsed by express.json — pass it through.
    await transport.handleRequest(req, res, req.body);
  } catch (e) {
    if (!res.headersSent) res.status(500).json({ error: 'MCP transport error' });
    console.error('[mcp] transport error:', e);
  }
}

export function mountMcpSurface(app: Express): void {
  // ── MCP endpoint (Streamable HTTP, stateless) ──
  app.post('/mcp', mcpAuth, (req, res) => { void handleMcp(req, res); });
  app.get('/mcp', mcpAuth, (req, res) => { void handleMcp(req, res); });
  app.delete('/mcp', mcpAuth, (req, res) => { void handleMcp(req, res); });

  // ── Admin: MCP token management ──
  app.post('/api/admin/mcp-token', auth, requireRole('admin'), async (req: Request, res) => {
    const label = String((req.body as { label?: unknown })?.label ?? 'mcp-client').slice(0, 120);
    const requested = (req.body as { scopes?: unknown })?.scopes;
    const scopes = Array.isArray(requested)
      ? requested.filter(s => typeof s === 'string' && (MCP_SCOPES as readonly string[]).includes(s))
      : ['read', 'write'];
    const { token, record } = await mintMcpToken({ label, scopes, createdBy: req.userId! });
    appendAudit(req.userId!, 'mcp_token.created', 'mcp_token', record.id, label);
    // Raw token is returned ONCE — only the hash is stored.
    res.status(201).json({ id: record.id, label: record.label, scopes: record.scopes, token, createdAt: record.createdAt });
  });

  app.get('/api/admin/mcp-tokens', auth, requireRole('admin'), async (_req, res) => {
    res.json(await listMcpTokens());
  });

  app.delete('/api/admin/mcp-tokens/:id', auth, requireRole('admin'), async (req, res) => {
    const ok = await revokeMcpToken(String(req.params.id));
    if (!ok) return res.status(404).json({ error: 'Token not found or already revoked' });
    appendAudit(req.userId!, 'mcp_token.revoked', 'mcp_token', String(req.params.id));
    res.status(204).end();
  });

  // ── Admin: AI administrator approval queue ──
  app.get('/api/admin/ai-approvals', auth, requireRole('admin'), async (req, res) => {
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    res.json(await listApprovals(status as never));
  });

  app.post('/api/admin/ai-approvals/:id/approve', auth, requireRole('admin'), async (req: Request, res) => {
    const id = String(req.params.id);
    const note = typeof (req.body as { note?: unknown })?.note === 'string' ? String((req.body as { note?: string }).note) : undefined;
    // Atomic-ish claim: pending → approved before any execution.
    const decided = await decideApproval(id, 'approved', req.userId!, note);
    if (!decided.ok) return res.status(decided.httpStatus).json({ error: decided.error });
    const approval = decided.approval;
    appendAudit(req.userId!, 'ai_approval.approved', 'ai_approval', approval.id, approval.tool);

    // Replay the STORED tool+args under the approving admin's credential —
    // the client cannot substitute different arguments at decision time.
    const actor: ToolActor = { kind: 'admin', id: req.userId!, label: req.userId!, scopes: ADMIN_SCOPES };
    const out = await executeApprovedTool(approval, actor);
    if (out.ok) {
      const done = await markExecuted(approval.id, out.result);
      if (!done) return res.status(409).json({ error: 'Approval was already executed' });
      appendAudit(req.userId!, 'ai_approval.executed', 'ai_approval', approval.id, approval.tool);
      return res.json({ approval: { ...approval, status: 'executed', result: out.result }, result: out.result });
    }
    await markExecutionError(approval.id, out.error ?? 'execution failed');
    appendAudit(req.userId!, 'ai_approval.execution_failed', 'ai_approval', approval.id, out.error ?? '');
    return res.status(out.status ?? 500).json({ error: out.error ?? 'Tool execution failed', approvalId: approval.id });
  });

  app.post('/api/admin/ai-approvals/:id/deny', auth, requireRole('admin'), async (req: Request, res) => {
    const id = String(req.params.id);
    const note = typeof (req.body as { note?: unknown })?.note === 'string' ? String((req.body as { note?: string }).note) : undefined;
    const decided = await decideApproval(id, 'denied', req.userId!, note);
    if (!decided.ok) return res.status(decided.httpStatus).json({ error: decided.error });
    appendAudit(req.userId!, 'ai_approval.denied', 'ai_approval', id, note ?? '');
    res.json(decided.approval);
  });

  app.get('/api/admin/ai-actions', auth, requireRole('admin'), async (req, res) => {
    const limit = Math.min(parseInt(String(req.query.limit ?? '100'), 10) || 100, 500);
    res.json(await listAiActions(limit));
  });

  app.get('/api/admin/ai-admin/status', auth, requireRole('admin'), (_req, res) => {
    res.json({
      // Effective state: service running AND the persisted admin toggle on.
      enabled: aiAdminStatus().enabled,
      serviceRunning: aiAdminStatus().serviceRunning,
      adminEnabled: aiAdminStatus().adminEnabled,
      brain: process.env.AI_ADMIN_LLM_KEY || process.env.ANTHROPIC_API_KEY || process.env.OPENAI_API_KEY ? 'llm' : 'policy-engine',
      intervalMinutes: parseInt(process.env.AI_ADMIN_INTERVAL_MINUTES ?? '15', 10) || 15,
      mcpEndpoint: '/mcp',
      scopes: MCP_SCOPES,
    });
  });
}
