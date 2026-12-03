// Read-only SQLite + JSON state reader for Hermes Agent (state.db, processes.json, gateway_state.json).
// Uses Node's built-in node:sqlite (DatabaseSync) with zero external runtime dependencies.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Activity, ActivityKind, ShellJob, TaskItem, TaskStatus, TerminalEntry } from '../../../shared/types';
import { maskSecrets } from '../../../shared/activity';
import { marked, oneLine, prepare, RESULT_MAX, RESULT_MAX_LINES, TEXT_MAX, THINKING_MAX, INPUT_MAX } from '../terminal';

export interface HermesSessionRow {
  id: string;
  source: string | null;
  model: string | null;
  parent_session_id: string | null;
  started_at: number | null;
  ended_at: number | null;
  last_activity_at: number | null;
  message_count: number | null;
  tool_call_count: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read_tokens: number | null;
  cache_write_tokens: number | null;
  estimated_cost_usd: number | null;
  actual_cost_usd: number | null;
  title: string | null;
  display_name: string | null;
  cwd: string | null;
  git_branch: string | null;
  git_repo_root: string | null;
  session_key: string | null;
  profile_name: string | null;
}

export interface HermesMessageRow {
  id: number;
  session_id: string;
  role: string;
  content: string | null;
  tool_call_id: string | null;
  tool_calls: string | null;
  tool_name: string | null;
  timestamp: number | null;
  finish_reason: string | null;
  reasoning: string | null;
  reasoning_content: string | null;
}

export interface HermesProcessInfo {
  sessionId: string;
  pid: number;
  command: string;
  cwd?: string;
  ownerTaskId?: string;
  sessionKey?: string;
  startedAtMs: number;
  alive: boolean;
}

export interface HermesGatewayInfo {
  pid?: number;
  alive: boolean;
  activeAgents: number;
  apiBase?: string;
  updatedAtMs?: number;
}

interface ParsedToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

const VALID_SESSION_ID = /^[A-Za-z0-9_.:-]{1,160}$/;

/** Validates a Hermes session ID to prevent injection or path traversal. */
export function isValidHermesSessionId(id: string): boolean {
  return VALID_SESSION_ID.test(id) && !id.includes('..');
}

/** Checks whether an OS process ID is alive without sending a signal. */
export function isPidAlive(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

/** Opens Hermes state.db in read-only mode; returns undefined if missing or unreadable. */
export function openHermesDb(dbPath: string): DatabaseSync | undefined {
  if (!existsSync(dbPath)) return undefined;
  try {
    return new DatabaseSync(dbPath, { readOnly: true, timeout: 1000 });
  } catch {
    return undefined;
  }
}

function toMs(epochSec: number | null | undefined, fallback: number): number {
  if (typeof epochSec !== 'number' || !Number.isFinite(epochSec) || epochSec <= 0) return fallback;
  // Hermes stores Unix seconds as floats; guard against ms values if ever encountered.
  return epochSec > 1e12 ? Math.round(epochSec) : Math.round(epochSec * 1000);
}

function shortText(raw: string, max = 46): string {
  return oneLine(raw, max, false);
}

function baseFileName(p: string): string {
  const norm = p.replace(/\\/g, '/');
  const idx = norm.lastIndexOf('/');
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

/** Parses OpenAI-style `tool_calls` JSON column from Hermes messages. */
export function parseToolCalls(raw: string | null | undefined): ParsedToolCall[] {
  if (!raw || !raw.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: ParsedToolCall[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const fn = (rec.function && typeof rec.function === 'object' ? rec.function : rec) as Record<string, unknown>;
    const name = typeof fn.name === 'string' ? fn.name : typeof rec.name === 'string' ? rec.name : '';
    if (!name) continue;
    let args: Record<string, unknown> = {};
    const rawArgs = fn.arguments ?? rec.arguments ?? rec.input;
    if (typeof rawArgs === 'string') {
      try {
        const obj = JSON.parse(rawArgs);
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) args = obj as Record<string, unknown>;
      } catch {
        args = { raw: rawArgs };
      }
    } else if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
      args = rawArgs as Record<string, unknown>;
    }
    const id = typeof rec.id === 'string' ? rec.id : typeof rec.call_id === 'string' ? rec.call_id : `${name}_${out.length}`;
    out.push({ id, name, args });
  }
  return out;
}

/** Maps a Hermes tool invocation to Habblaud's ActivityKind, icon, short text, and detail. */
export function describeHermesTool(
  toolName: string,
  args: Record<string, unknown>,
): { kind: ActivityKind; icon: string; text: string; detail?: string } {
  const lower = toolName.toLowerCase();
  const strArg = (...keys: string[]): string | undefined => {
    for (const k of keys) {
      const v = args[k];
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
    return undefined;
  };

  if (lower === 'terminal' || lower === 'execute_code' || lower === 'bash') {
    const cmd = strArg('command', 'code', 'cmd') ?? '';
    const masked = maskSecrets(cmd);
    const first = oneLine(cmd, 120, false);
    if (/^(?:pytest|vitest|npm\s+test|pnpm\s+test|cargo\s+test|go\s+test|jest)\b/i.test(first)) {
      return { kind: 'test', icon: '🧪', text: shortText(`Testando: ${first}`), detail: masked.slice(0, 300) };
    }
    if (/^git\b/i.test(first)) {
      return { kind: 'git', icon: '🌿', text: shortText(first), detail: masked.slice(0, 300) };
    }
    return { kind: 'run', icon: '💻', text: shortText(first || 'Executando comando'), detail: masked.slice(0, 300) || undefined };
  }

  if (lower === 'read_file') {
    const p = strArg('path', 'file_path', 'target') ?? 'arquivo';
    return { kind: 'read', icon: '📖', text: shortText(`Lendo ${baseFileName(p)}`), detail: maskSecrets(p).slice(0, 300) };
  }

  if (lower === 'write_file') {
    const p = strArg('path', 'file_path') ?? 'arquivo';
    return { kind: 'write', icon: '✏️', text: shortText(`Escrevendo ${baseFileName(p)}`), detail: maskSecrets(p).slice(0, 300) };
  }

  if (lower === 'patch' || lower === 'edit_file') {
    const p = strArg('path', 'file_path') ?? 'arquivo';
    return { kind: 'edit', icon: '🔧', text: shortText(`Editando ${baseFileName(p)}`), detail: maskSecrets(p).slice(0, 300) };
  }

  if (lower === 'search_files' || lower === 'grep' || lower === 'find_files') {
    const q = strArg('pattern', 'query', 'path') ?? 'arquivos';
    return { kind: 'search', icon: '🔎', text: shortText(`Buscando ${q}`), detail: maskSecrets(q).slice(0, 300) };
  }

  if (lower === 'web_search' || lower === 'web_extract') {
    const q = strArg('query', 'url') ?? 'web';
    return { kind: 'web', icon: '🌐', text: shortText(q), detail: maskSecrets(q).slice(0, 300) };
  }

  if (lower.startsWith('browser_') || lower === 'browser') {
    const u = strArg('url', 'action', 'selector') ?? 'navegador';
    return { kind: 'browser', icon: '🧭', text: shortText(u), detail: maskSecrets(u).slice(0, 300) };
  }

  if (lower === 'delegate_task') {
    const goal = strArg('goal', 'task', 'prompt') ?? 'subagente';
    return { kind: 'delegate', icon: '🤝', text: shortText(`Delegando: ${goal}`), detail: maskSecrets(goal).slice(0, 300) };
  }

  if (lower === 'todo' || lower === 'plan') {
    return { kind: 'plan', icon: '📋', text: 'Atualizando plano' };
  }

  if (lower === 'send_message') {
    const msg = strArg('message', 'text', 'target') ?? 'mensagem';
    return { kind: 'communicate', icon: '💬', text: shortText(msg) };
  }

  if (lower === 'clarify') {
    const q = strArg('question', 'prompt') ?? 'Aguardando resposta';
    return { kind: 'ask', icon: '❓', text: shortText(q), detail: maskSecrets(q).slice(0, 300) };
  }

  if (lower.startsWith('skill') || lower === 'skills_list') {
    const name = strArg('name', 'skill') ?? toolName;
    return { kind: 'skill', icon: '⚡', text: shortText(name) };
  }

  if (lower.startsWith('mcp_') || lower.includes(':')) {
    return { kind: 'mcp', icon: '🔌', text: shortText(toolName) };
  }

  if (lower === 'process') {
    const action = strArg('action', 'session_id') ?? 'processo';
    return { kind: 'wait', icon: '⏳', text: shortText(`Processo: ${action}`) };
  }

  return { kind: 'other', icon: '⚙️', text: shortText(toolName) };
}

/** Queries active and recently active sessions from Hermes state.db. */
export function queryActiveSessions(
  db: DatabaseSync,
  nowMs: number,
  recentWindowMs = 30 * 60_000,
): { sessions: HermesSessionRow[]; activeLeaseIds: Set<string> } {
  const cutoffSec = (nowMs - recentWindowMs) / 1000;
  const subCutoffSec = (nowMs - 90_000) / 1000;

  const activeLeaseIds = new Set<string>();
  try {
    const nowSec = nowMs / 1000;
    const leases = db
      .prepare('SELECT conversation_id FROM session_turn_leases WHERE expires_at > ?')
      .all(nowSec) as Array<{ conversation_id: string }>;
    for (const l of leases) {
      if (l.conversation_id) activeLeaseIds.add(l.conversation_id);
    }
  } catch {
    // Table may not exist in older Hermes DB schemas.
  }

  const sessions = db
    .prepare(
      `SELECT id, source, model, parent_session_id, started_at, ended_at, last_activity_at,
              message_count, tool_call_count, input_tokens, output_tokens,
              cache_read_tokens, cache_write_tokens, estimated_cost_usd, actual_cost_usd,
              title, display_name, cwd, git_branch, git_repo_root, session_key, profile_name
       FROM sessions
       WHERE COALESCE(hidden, 0) = 0
         AND COALESCE(archived, 0) = 0
         AND (
           (parent_session_id IS NULL AND ended_at IS NULL AND COALESCE(last_activity_at, started_at) >= ?)
           OR (parent_session_id IS NOT NULL AND (ended_at IS NULL OR ended_at >= ?))
         )
       ORDER BY COALESCE(last_activity_at, started_at) DESC
       LIMIT 64`,
    )
    .all(cutoffSec, subCutoffSec) as unknown as HermesSessionRow[];

  // Ensure any session holding an active turn lease is included even if last_activity_at lagged.
  if (activeLeaseIds.size > 0) {
    const seen = new Set(sessions.map((s) => s.id));
    const selectOne = db.prepare(
      `SELECT id, source, model, parent_session_id, started_at, ended_at, last_activity_at,
              message_count, tool_call_count, input_tokens, output_tokens,
              cache_read_tokens, cache_write_tokens, estimated_cost_usd, actual_cost_usd,
              title, display_name, cwd, git_branch, git_repo_root, session_key, profile_name
       FROM sessions WHERE id = ? AND COALESCE(hidden, 0) = 0 LIMIT 1`,
    );
    for (const leaseId of activeLeaseIds) {
      if (seen.has(leaseId)) continue;
      const row = selectOne.get(leaseId) as HermesSessionRow | undefined;
      if (row) sessions.unshift(row);
    }
  }

  return { sessions, activeLeaseIds };
}

/** Returns the most recent main session for a profile (used to keep profile agents alive in idle/social mode). */
export function queryLatestProfileSession(db: DatabaseSync): HermesSessionRow | undefined {
  try {
    return db
      .prepare(
        `SELECT id, source, model, parent_session_id, started_at, ended_at, last_activity_at,
                message_count, tool_call_count, input_tokens, output_tokens,
                cache_read_tokens, cache_write_tokens, estimated_cost_usd, actual_cost_usd,
                title, display_name, cwd, git_branch, git_repo_root, session_key, profile_name
         FROM sessions
         WHERE parent_session_id IS NULL
           AND COALESCE(hidden, 0) = 0
         ORDER BY COALESCE(last_activity_at, started_at) DESC
         LIMIT 1`,
      )
      .get() as unknown as HermesSessionRow | undefined;
  } catch {
    return undefined;
  }
}

/** Queries messages for a session after a given row id. */
export function querySessionMessages(
  db: DatabaseSync,
  sessionId: string,
  afterId = 0,
  limit = 200,
): HermesMessageRow[] {
  return db
    .prepare(
      `SELECT id, session_id, role, content, tool_call_id, tool_calls, tool_name,
              timestamp, finish_reason, reasoning, reasoning_content
       FROM messages
       WHERE session_id = ? AND id > ?
       ORDER BY id ASC
       LIMIT ?`,
    )
    .all(sessionId, afterId, limit) as unknown as HermesMessageRow[];
}

/** Queries the latest N messages for a session (returned in chronological order). */
export function queryLatestSessionMessages(
  db: DatabaseSync,
  sessionId: string,
  limit = 500,
): HermesMessageRow[] {
  const rows = db
    .prepare(
      `SELECT id, session_id, role, content, tool_call_id, tool_calls, tool_name,
              timestamp, finish_reason, reasoning, reasoning_content
       FROM messages
       WHERE session_id = ?
       ORDER BY id DESC
       LIMIT ?`,
    )
    .all(sessionId, limit) as unknown as HermesMessageRow[];
  return rows.reverse();
}

/** Queries recent sessions for the history drawer. */
export function queryRecentHistorySessions(
  db: DatabaseSync,
  sinceSec: number,
  limit: number,
): HermesSessionRow[] {
  return db
    .prepare(
      `SELECT id, source, model, parent_session_id, started_at, ended_at, last_activity_at,
              message_count, tool_call_count, input_tokens, output_tokens,
              cache_read_tokens, cache_write_tokens, estimated_cost_usd, actual_cost_usd,
              title, display_name, cwd, git_branch, git_repo_root, session_key, profile_name
       FROM sessions
       WHERE parent_session_id IS NULL
         AND COALESCE(hidden, 0) = 0
         AND COALESCE(archived, 0) = 0
         AND COALESCE(last_activity_at, started_at) >= ?
       ORDER BY COALESCE(last_activity_at, started_at) DESC
       LIMIT ?`,
    )
    .all(sinceSec, limit) as unknown as HermesSessionRow[];
}

/** Reads active background/foreground processes tracked by Hermes in processes.json. */
export function readHermesProcesses(homeDir: string): HermesProcessInfo[] {
  const file = join(homeDir, 'processes.json');
  if (!existsSync(file)) return [];
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(raw)) return [];
    const out: HermesProcessInfo[] = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const r = item as Record<string, unknown>;
      const pid = typeof r.pid === 'number' ? r.pid : 0;
      const sessionId = typeof r.session_id === 'string' ? r.session_id : '';
      if (!sessionId || !pid) continue;
      const alive = isPidAlive(pid);
      if (!alive) continue;
      out.push({
        sessionId,
        pid,
        command: maskSecrets(typeof r.command === 'string' ? r.command : ''),
        cwd: typeof r.cwd === 'string' ? r.cwd : undefined,
        ownerTaskId: typeof r.owner_task_id === 'string' ? r.owner_task_id : undefined,
        sessionKey: typeof r.session_key === 'string' ? r.session_key : undefined,
        startedAtMs: toMs(typeof r.started_at === 'number' ? r.started_at : undefined, Date.now()),
        alive,
      });
    }
    return out;
  } catch {
    return [];
  }
}

/** Converts Hermes processes owned by a session into Habblaud ShellJob entries. */
export function processesToShellJobs(procs: readonly HermesProcessInfo[], session: HermesSessionRow): ShellJob[] {
  const jobs: ShellJob[] = [];
  for (const p of procs) {
    const matches =
      p.ownerTaskId === session.id ||
      (!!session.session_key && p.sessionKey === session.session_key);
    if (!matches) continue;
    jobs.push({
      id: p.sessionId,
      label: shortText(p.command || 'processo', 60),
      command: p.command.slice(0, 300),
      startedAt: p.startedAtMs,
      background: true,
      kind: 'shell',
    });
  }
  return jobs;
}

/** Reads gateway_state.json if present. */
export function readGatewayState(homeDir: string): HermesGatewayInfo | undefined {
  const file = join(homeDir, 'gateway_state.json');
  if (!existsSync(file)) return undefined;
  try {
    const r = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    const pid = typeof r.pid === 'number' ? r.pid : undefined;
    const alive = pid ? isPidAlive(pid) : false;
    const platforms = (r.platforms && typeof r.platforms === 'object' ? r.platforms : {}) as Record<string, Record<string, unknown>>;
    const apiBase = typeof platforms.api_server?.listener_base === 'string' ? platforms.api_server.listener_base : undefined;
    return {
      pid,
      alive,
      activeAgents: typeof r.active_agents === 'number' ? r.active_agents : 0,
      apiBase,
      updatedAtMs: typeof platforms.api_server?.updated_at === 'string' ? Date.parse(platforms.api_server.updated_at) || undefined : undefined,
    };
  } catch {
    return undefined;
  }
}

/** Converts Hermes message rows into Habblaud Activity events. */
export function hermesMessagesToActivities(rows: readonly HermesMessageRow[], fallbackNowMs: number): Activity[] {
  const out: Activity[] = [];
  for (const row of rows) {
    const at = toMs(row.timestamp, fallbackNowMs);
    if (row.role === 'user' && row.content?.trim()) {
      out.push({
        id: `hmsg:${row.id}:prompt`,
        kind: 'prompt',
        icon: '💬',
        text: shortText(row.content),
        detail: maskSecrets(row.content).slice(0, 300),
        at,
      });
      continue;
    }

    if (row.role === 'assistant') {
      const think = row.reasoning_content || row.reasoning;
      if (think?.trim()) {
        out.push({
          id: `hmsg:${row.id}:think`,
          kind: 'think',
          icon: '💭',
          text: shortText(think),
          at,
        });
      }
      const calls = parseToolCalls(row.tool_calls);
      if (calls.length > 0 && row.content?.trim()) {
        out.push({
          id: `hmsg:${row.id}:say`,
          kind: 'respond',
          icon: '✍️',
          text: shortText(row.content),
          at,
        });
      }
      calls.forEach((c, idx) => {
        const desc = describeHermesTool(c.name, c.args);
        out.push({
          id: `hmsg:${row.id}:tool:${idx}`,
          kind: desc.kind,
          icon: desc.icon,
          text: desc.text,
          detail: desc.detail,
          tool: c.name,
          at,
        });
      });
      if (calls.length === 0 && row.content?.trim()) {
        const isDone = row.finish_reason === 'stop' || row.finish_reason === null;
        out.push({
          id: `hmsg:${row.id}:done`,
          kind: isDone ? 'done' : 'respond',
          icon: isDone ? '✅' : '✍️',
          text: shortText(row.content),
          at,
        });
      }
      continue;
    }

    if (row.role === 'tool' && row.content?.trim()) {
      try {
        const parsed = JSON.parse(row.content) as Record<string, unknown>;
        const errText = typeof parsed.error === 'string' && parsed.error.trim() ? parsed.error.trim() : undefined;
        const exitCode = typeof parsed.returncode === 'number' ? parsed.returncode : typeof parsed.exit_code === 'number' ? parsed.exit_code : 0;
        if (errText || exitCode !== 0) {
          out.push({
            id: `hmsg:${row.id}:err`,
            kind: 'error',
            icon: '⚠️',
            text: shortText(errText || `${row.tool_name || 'tool'} falhou (${exitCode})`),
            tool: row.tool_name ?? undefined,
            error: true,
            at,
          });
        }
      } catch {
        // Non-JSON tool output
      }
    }
  }
  return out;
}

/** Converts Hermes message rows into Habblaud TerminalEntry items for the terminal pane. */
export function hermesMessagesToTerminalEntries(rows: readonly HermesMessageRow[], fallbackNowMs: number): TerminalEntry[] {
  const out: TerminalEntry[] = [];
  let lastToolUseId = '';
  for (const row of rows) {
    const at = toMs(row.timestamp, fallbackNowMs);
    if (row.role === 'user') {
      const raw = row.content ?? '';
      if (!raw.trim()) continue;
      const text = marked(prepare(raw, TEXT_MAX));
      out.push({ id: `h:${row.id}:u`, kind: 'user', at, text });
      continue;
    }

    if (row.role === 'assistant') {
      const think = row.reasoning_content || row.reasoning;
      if (think?.trim()) {
        const text = marked(prepare(think, THINKING_MAX));
        out.push({ id: `h:${row.id}:r`, kind: 'thinking', at, text });
      }
      if (row.content?.trim()) {
        const text = marked(prepare(row.content, TEXT_MAX));
        out.push({ id: `h:${row.id}:a`, kind: 'assistant', at, text });
      }
      const calls = parseToolCalls(row.tool_calls);
      calls.forEach((c, idx) => {
        const desc = describeHermesTool(c.name, c.args);
        const inputStr = JSON.stringify(c.args);
        const input = inputStr.length > 2 ? marked(prepare(inputStr, INPUT_MAX)) : undefined;
        lastToolUseId = c.id;
        out.push({
          id: c.id || `h:${row.id}:tc:${idx}`,
          kind: 'tool',
          at,
          tool: c.name,
          title: desc.text,
          input,
        });
      });
      continue;
    }

    if (row.role === 'tool') {
      let body = row.content ?? '';
      try {
        const parsed = JSON.parse(body);
        if (parsed && typeof parsed === 'object' && typeof parsed.output === 'string') {
          body = parsed.output;
        }
      } catch {
        // Keep raw string
      }
      const prep = prepare(body, RESULT_MAX, RESULT_MAX_LINES);
      out.push({
        id: `h:${row.id}:res`,
        kind: 'result',
        at,
        toolUseId: row.tool_call_id || lastToolUseId || `h:${row.id}`,
        text: prep.text,
        truncated: prep.truncated,
        error: false,
      });
    }
  }
  return out;
}

const PROJECT_MARKERS = ['package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod', 'composer.json', '.git'];

function isDirSync(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function hasProjectMarker(dir: string): boolean {
  return PROJECT_MARKERS.some((m) => existsSync(join(dir, m)));
}

function extractPathsFromMessages(rows: readonly HermesMessageRow[]): string[] {
  const paths: string[] = [];
  for (const row of rows) {
    for (const c of parseToolCalls(row.tool_calls)) {
      for (const k of ['path', 'file_path', 'target', 'cwd', 'dir']) {
        const v = c.args[k];
        if (typeof v === 'string' && v.trim()) paths.push(v.trim());
      }
      const cmd = c.args.command ?? c.args.cmd ?? c.args.code;
      if (typeof cmd === 'string') {
        const cdMatch = /(?:^|[\s;&|])cd\s+["']?([A-Za-z]:[\\/][^\s"';&|]+|\/[^\s"';&|]+)["']?/i.exec(cmd);
        if (cdMatch?.[1]) paths.push(cdMatch[1]);
      }
    }
    if (row.role === 'tool' && row.content) {
      const m = /(?:===|--- [ab]\/|\+\+\+ [ab]\/)\s*([A-Za-z]:[\\/][^\r\n]+|\/[^\r\n]+)/.exec(row.content);
      if (m?.[1]) paths.push(m[1].trim());
    }
  }
  return paths;
}

/**
 * Resolves the most specific project directory for a Hermes session.
 * If `session.cwd` is a generic workspace parent (e.g. D:\DevCod) and tool calls
 * operate inside a child project (e.g. D:\DevCod\my-app), returns that child project.
 */
export function resolveHermesProjectCwd(
  session: Pick<HermesSessionRow, 'cwd' | 'git_repo_root'>,
  recentMessages: readonly HermesMessageRow[],
  procs: readonly HermesProcessInfo[],
  fallbackDir: string,
): string {
  if (session.git_repo_root?.trim()) return session.git_repo_root.trim();
  const baseCwd = session.cwd?.trim() || fallbackDir;
  const normBase = resolve(baseCwd);

  const hasManifest = PROJECT_MARKERS.filter((m) => m !== '.git').some((m) => existsSync(join(normBase, m)));
  if (hasManifest) return normBase;

  const scores = new Map<string, number>();
  const addCandidate = (raw: string, weight: number) => {
    const normalized = raw.replace(/^\/([a-zA-Z])\//, '$1:/');
    const abs = resolve(normBase, normalized);
    const rel = relative(normBase, abs);
    if (!rel || rel.startsWith('..') || rel === '.') return;
    const firstSeg = rel.split(sep)[0];
    if (!firstSeg || firstSeg.startsWith('.')) return;

    let projectDir = join(normBase, firstSeg);
    if (!isDirSync(projectDir)) return;

    let cur = isDirSync(abs) ? abs : dirname(abs);
    while (cur.length > normBase.length && cur.startsWith(normBase)) {
      if (hasProjectMarker(cur)) {
        projectDir = cur;
        break;
      }
      const parent = dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }

    scores.set(projectDir, (scores.get(projectDir) ?? 0) + weight);
  };

  for (const p of procs) {
    if (p.cwd) addCandidate(p.cwd, 100);
  }
  recentMessages.forEach((row, idx) => {
    const weight = idx + 1;
    for (const raw of extractPathsFromMessages([row])) {
      addCandidate(raw, weight);
    }
  });

  let bestDir: string | undefined;
  let bestScore = 0;
  for (const [dir, score] of scores.entries()) {
    if (score > bestScore) {
      bestScore = score;
      bestDir = dir;
    }
  }
  return bestDir ?? normBase;
}

function normalizeTaskStatus(raw: unknown): TaskStatus {
  if (raw === 'completed' || raw === 'done') return 'completed';
  if (raw === 'in_progress' || raw === 'running') return 'in_progress';
  return 'pending';
}

/** Extracts the latest TaskItem list from Hermes `todo` tool calls in chronological message rows. */
export function extractHermesTasks(rows: readonly HermesMessageRow[]): TaskItem[] | undefined {
  let latest: TaskItem[] | undefined;
  for (const row of rows) {
    if (row.role !== 'assistant') continue;
    for (const c of parseToolCalls(row.tool_calls)) {
      if (c.name.toLowerCase() !== 'todo') continue;
      const rawTodos = c.args.todos;
      if (!Array.isArray(rawTodos)) continue;
      const items: TaskItem[] = [];
      rawTodos.forEach((item, idx) => {
        if (!item || typeof item !== 'object') return;
        const r = item as Record<string, unknown>;
        const title =
          (typeof r.content === 'string' && r.content.trim()) ||
          (typeof r.title === 'string' && r.title.trim()) ||
          '';
        if (!title) return;
        const id = typeof r.id === 'string' && r.id.trim() ? r.id.trim() : String(idx + 1);
        items.push({ id, title: shortText(title, 120), status: normalizeTaskStatus(r.status) });
      });
      latest = items;
    }
  }
  return latest;
}

const contextLengthCache = new Map<string, { mtimeMs: number; lengths: Map<string, number> }>();

/** Looks up the context window size for a Hermes model (from context_length_cache.yaml or sensible defaults). */
export function contextMaxForModel(model: string | null | undefined, homeDir: string): number {
  const m = (model ?? '').trim();
  if (m) {
    const cacheFile = join(homeDir, 'context_length_cache.yaml');
    try {
      if (existsSync(cacheFile)) {
        const st = statSync(cacheFile);
        let cached = contextLengthCache.get(cacheFile);
        if (!cached || cached.mtimeMs !== st.mtimeMs) {
          const lengths = new Map<string, number>();
          const lines = readFileSync(cacheFile, 'utf8').split(/\r?\n/);
          for (const line of lines) {
            const match = /^\s+(.+?):\s+(\d+)\s*$/.exec(line);
            if (match) {
              const key = match[1].trim().replace(/^["']|["']$/g, '').split('@')[0];
              const val = Number.parseInt(match[2], 10);
              if (key && Number.isFinite(val) && val > 0) lengths.set(key.toLowerCase(), val);
            }
          }
          cached = { mtimeMs: st.mtimeMs, lengths };
          contextLengthCache.set(cacheFile, cached);
        }
        const hit = cached.lengths.get(m.toLowerCase());
        if (hit) return hit;
      }
    } catch {
      // Ignore unreadable cache file
    }

    const lower = m.toLowerCase();
    if (lower.includes('gemini')) return 1_000_000;
    if (lower.includes('claude')) return 200_000;
    if (lower.includes('gpt-4.1')) return 1_000_000;
    if (lower.includes('gpt-5') || lower.includes('o1') || lower.includes('o3') || lower.includes('o4')) return 200_000;
  }
  return 128_000;
}

/** Estimates active context tokens from non-compacted messages in state.db (~4 chars/token + system prompt). */
export function querySessionContextUsed(db: DatabaseSync, sessionId: string): number {
  try {
    const row = db
      .prepare(
        `SELECT SUM(LENGTH(COALESCE(content, '')) + LENGTH(COALESCE(tool_calls, '')) + LENGTH(COALESCE(reasoning_content, ''))) as chars
         FROM messages
         WHERE session_id = ? AND COALESCE(compacted, 0) = 0`,
      )
      .get(sessionId) as { chars: number | null } | undefined;
    const chars = row?.chars ?? 0;
    if (chars <= 0) return 0;
    return Math.round(chars / 4) + 2_000;
  } catch {
    return 0;
  }
}
