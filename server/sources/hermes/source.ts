// Hermes Agent source (AgentSource 'hermes'): observes active Hermes sessions, subagents,
// background shell processes, and tool activities from HERMES_HOME/state.db & processes.json.
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AgentStats, AgentStatus, SourceInfo, TaskItem } from '../../../shared/types';
import { maskSecrets } from '../../../shared/activity';
import { tr } from '../../../shared/i18n';
import type { AccountsService } from '../../accounts/service';
import type { Office } from '../../model/office';
import type { ConversationSource } from '../../http/terminal';
import type { AgentSource } from '../source';
import {
  contextMaxForModel,
  extractHermesTasks,
  hermesMessagesToActivities,
  openHermesDb,
  parseToolCalls,
  processesToShellJobs,
  queryActiveSessions,
  queryLatestProfileSession,
  queryLatestSessionMessages,
  querySessionContextUsed,
  querySessionMessages,
  readHermesProcesses,
  resolveHermesProjectCwd,
  type HermesMessageRow,
  type HermesProcessInfo,
  type HermesSessionRow,
} from './db';
import { discoverHermesHomes, toDetectedHermesAccount, type HermesHomeInfo } from './discover';
import { HermesConversationSource } from './terminal';

export interface HermesSourceOptions {
  accounts: AccountsService;
  office: Office;
  env?: NodeJS.ProcessEnv;
  home?: string;
  now?: () => number;
  pollMs?: number;
  recentWindowMs?: number;
}

interface TrackedAgent {
  agentId: string;
  accountId: string;
  stateDbPath: string;
  sessionId: string;
  kind: 'main' | 'sub';
  parentAgentId?: string;
  cwd: string;
  lastMessageId: number;
  lastStatus: AgentStatus;
  lastWaitingFor?: string;
  tasks: TaskItem[];
  subagentCount: number;
}

const DEFAULT_POLL_MS = 1_000;
const DEFAULT_RECENT_WINDOW_MS = 48 * 3_600_000;
const WORKING_RECENT_MS = 120_000;
const REFRESH_HOMES_MS = 30_000;
const SOCIAL_ROOM_ID = 'social:lounge';

function isGenericHomePath(p: string, hermesDir: string, userHome: string): boolean {
  const norm = resolve(p).toLowerCase();
  if (norm === resolve(userHome).toLowerCase()) return true;
  if (norm === resolve(hermesDir).toLowerCase()) return true;
  if (norm.includes(`${join('hermes', 'profiles').toLowerCase()}`)) return true;
  return false;
}

function toMs(epochSec: number | null | undefined, fallback: number): number {
  if (typeof epochSec !== 'number' || !Number.isFinite(epochSec) || epochSec <= 0) return fallback;
  return epochSec > 1e12 ? Math.round(epochSec) : Math.round(epochSec * 1000);
}

function buildStats(row: HermesSessionRow, subagentCount: number, contextUsed: number, contextMax: number): AgentStats {
  const tokensIn =
    (row.input_tokens ?? 0) +
    (row.cache_read_tokens ?? 0) +
    (row.cache_write_tokens ?? 0);
  const tokensOut = row.output_tokens ?? 0;
  const cost = row.actual_cost_usd ?? row.estimated_cost_usd;
  return {
    toolCalls: row.tool_call_count ?? 0,
    tokensIn,
    tokensOut,
    ...(typeof cost === 'number' && Number.isFinite(cost) && cost > 0 ? { costUSD: cost } : {}),
    subagents: subagentCount,
    ...(contextMax > 0 ? { contextUsed, contextMax } : {}),
  };
}

function inferStatus(
  row: HermesSessionRow,
  latestMsg: HermesMessageRow | undefined,
  hasActiveLease: boolean,
  hasShellJobs: boolean,
  hasActiveSubagents: boolean,
  nowMs: number,
): { status: AgentStatus; waitingFor?: string } {
  if (row.ended_at !== null && row.ended_at !== undefined) {
    return { status: row.parent_session_id ? 'done' : 'offline' };
  }
  if (!row.parent_session_id && hasActiveSubagents && latestMsg?.role === 'assistant') {
    const calls = parseToolCalls(latestMsg.tool_calls);
    if (calls.some((c) => c.name.toLowerCase() === 'delegate_task')) {
      return { status: 'idle' };
    }
  }
  if (hasActiveLease) return { status: 'working' };

  if (latestMsg) {
    const msgAt = toMs(latestMsg.timestamp, nowMs);
    const isFresh = nowMs - msgAt <= WORKING_RECENT_MS;
    if (latestMsg.role === 'assistant') {
      const calls = parseToolCalls(latestMsg.tool_calls);
      if (calls.some((c) => c.name.toLowerCase() === 'clarify')) {
        return { status: 'waiting', waitingFor: tr('Aguardando resposta') };
      }
      if (latestMsg.finish_reason === 'tool_calls' && isFresh) {
        return { status: 'working' };
      }
    } else if ((latestMsg.role === 'user' || latestMsg.role === 'tool') && isFresh) {
      return { status: 'working' };
    }
  }

  if (hasShellJobs) return { status: 'shell' };
  return { status: 'idle' };
}

/**
 * Watches Hermes Agent state.db and processes.json across all discovered Hermes homes/profiles.
 */
export class HermesSource implements AgentSource {
  readonly provider = 'hermes' as const;
  private readonly now: () => number;
  private readonly pollMs: number;
  private readonly recentWindowMs: number;
  private homes: HermesHomeInfo[] = [];
  private accountIds = new Map<string, string>();
  private tracked = new Map<string, TrackedAgent>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastErrorByHome = new Map<string, string>();
  private lastHomeScanAt = 0;

  constructor(private readonly opts: HermesSourceOptions) {
    this.now = opts.now ?? Date.now;
    this.pollMs = opts.pollMs ?? DEFAULT_POLL_MS;
    this.recentWindowMs = opts.recentWindowMs ?? DEFAULT_RECENT_WINDOW_MS;
  }

  /** Returns the discovered Hermes homes/profiles with resolved account IDs. */
  getAccounts(): Array<{ id: string; dir: string; stateDbPath: string; profile?: string }> {
    return this.homes.map((h) => ({
      id: this.accountIds.get(h.dir) ?? h.id,
      dir: h.dir,
      stateDbPath: h.stateDbPath,
      profile: h.profile,
    }));
  }

  start(): void {
    this.refreshHomes();
    this.opts.office.beginBoot();
    try {
      this.pollAll(true);
    } finally {
      this.opts.office.endBoot();
    }
    this.timer = setInterval(() => {
      this.pollAll(false);
    }, this.pollMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  sources(): SourceInfo[] {
    return this.homes.map((h) => {
      const id = this.accountIds.get(h.dir) ?? h.id;
      const count = [...this.tracked.values()].filter(
        (t) => t.accountId === id && t.kind === 'main' && t.lastStatus !== 'offline',
      ).length;
      const err = this.lastErrorByHome.get(h.dir);
      return {
        label: h.name,
        provider: 'hermes',
        path: h.dir,
        ok: !err,
        sessions: count,
        ...(err ? { error: err } : {}),
      };
    });
  }

  transcriptPathOf(_agentId: string): string | undefined {
    return undefined;
  }

  conversationSource(agentId: string): ConversationSource | undefined {
    const t = this.tracked.get(agentId);
    if (!t) return undefined;
    return new HermesConversationSource({
      agentId,
      stateDbPath: t.stateDbPath,
      sessionId: t.sessionId,
      intervalMs: 400,
    });
  }

  /** Looks up the active office agentId for a given account and sessionId. */
  openAgentOf(account: string, sessionId: string): string | undefined {
    for (const t of this.tracked.values()) {
      if (t.accountId === account && t.sessionId === sessionId && t.lastStatus !== 'offline') {
        return t.agentId;
      }
    }
    return undefined;
  }

  private refreshHomes(): void {
    this.lastHomeScanAt = this.now();
    this.homes = discoverHermesHomes(this.opts.env, this.opts.home);
    const assigned = this.opts.accounts.setProviderAccounts(
      'hermes',
      this.homes.map((h, i) => ({
        dir: h.dir,
        detected: toDetectedHermesAccount(h, i),
      })),
    );
    this.accountIds.clear();
    this.homes.forEach((h, i) => {
      this.accountIds.set(h.dir, assigned[i]?.id ?? h.id);
    });
  }

  private pollAll(isBoot: boolean): void {
    const nowMs = this.now();
    if (!isBoot && nowMs - this.lastHomeScanAt >= REFRESH_HOMES_MS) {
      this.refreshHomes();
    }
    const seenAgents = new Set<string>();

    for (const home of this.homes) {
      const accountId = this.accountIds.get(home.dir) ?? home.id;
      const db = openHermesDb(home.stateDbPath);
      if (!db) continue;

      try {
        this.lastErrorByHome.delete(home.dir);
        const { sessions, activeLeaseIds } = queryActiveSessions(db, nowMs, this.recentWindowMs);
        const procs: HermesProcessInfo[] = readHermesProcesses(home.dir);

        // Count active/recent subagents per parent session.
        const subCounts = new Map<string, number>();
        const activeSubsByParent = new Set<string>();
        for (const s of sessions) {
          if (s.parent_session_id) {
            subCounts.set(s.parent_session_id, (subCounts.get(s.parent_session_id) ?? 0) + 1);
            if (s.ended_at === null || s.ended_at === undefined) {
              activeSubsByParent.add(s.parent_session_id);
            }
          }
        }

        // Process mains first so subagents always find their parent in Office.
        const mains = sessions.filter((s) => !s.parent_session_id);
        const residentIds = new Set<string>();
        if (home.profile && mains.length === 0) {
          const resident = queryLatestProfileSession(db);
          if (resident) {
            residentIds.add(resident.id);
            mains.push({ ...resident, ended_at: null });
          }
        }
        const subs = sessions.filter((s) => !!s.parent_session_id);

        for (const s of [...mains, ...subs]) {
          const isSub = !!s.parent_session_id;
          const agentId = isSub
            ? `${accountId}:sub:${s.id}`
            : `${accountId}:${s.id}`;
          const parentAgentId = isSub ? `${accountId}:${s.parent_session_id}` : undefined;

          if (isSub && (!parentAgentId || !this.tracked.has(parentAgentId))) {
            continue;
          }

          seenAgents.add(agentId);
          const sessionProcs = isSub
            ? []
            : procs.filter(
                (p) =>
                  p.ownerTaskId === s.id ||
                  (!!s.session_key && p.sessionKey === s.session_key),
              );
          const jobs = isSub ? [] : processesToShellJobs(sessionProcs, s);
          const latestRows = queryLatestSessionMessages(db, s.id, 1);
          const latestMsg = latestRows[0];
          const { status, waitingFor } = inferStatus(
            s,
            latestMsg,
            activeLeaseIds.has(s.id),
            jobs.length > 0,
            activeSubsByParent.has(s.id),
            nowMs,
          );

          const existing = this.tracked.get(agentId);
          const seedRows = !existing ? queryLatestSessionMessages(db, s.id, 30) : undefined;
          const userHome = this.opts.home || homedir();
          let cwd: string;
          let virtualRoom = false;
          if (existing) {
            cwd = existing.cwd;
          } else if (residentIds.has(s.id)) {
            cwd = SOCIAL_ROOM_ID;
            virtualRoom = true;
          } else {
            const resolved = resolveHermesProjectCwd(s, seedRows ?? [], sessionProcs, SOCIAL_ROOM_ID);
            if (resolved === SOCIAL_ROOM_ID || isGenericHomePath(resolved, home.dir, userHome)) {
              cwd = SOCIAL_ROOM_ID;
              virtualRoom = true;
            } else {
              cwd = resolved;
            }
          }
          const startedAt = toMs(s.started_at, nowMs);
          const lastAt = toMs(s.last_activity_at ?? s.started_at, nowMs);

          if (!existing) {
            if (isSub && status === 'done') continue;
            if (!isSub) {
              this.opts.office.addMain({
                id: agentId,
                provider: 'hermes',
                account: accountId,
                sessionId: s.id,
                cwd,
                virtualRoom,
                role: home.profile ? `Hermes (${home.profile})` : 'Hermes Agent',
                startedAt,
                status,
                waitingFor,
              });
            } else {
              const added = this.opts.office.addSub({
                id: agentId,
                parentId: parentAgentId!,
                sessionId: s.id,
                role: s.source || 'Subagente',
                title: s.title || undefined,
                background: true,
                startedAt,
              });
              if (!added) continue;
            }

            // Seed recent activities (last 30 messages) without flooding live feed on boot.
            const rows = seedRows ?? [];
            const lastId = rows.length > 0 ? rows[rows.length - 1].id : 0;
            const activities = hermesMessagesToActivities(rows, nowMs);
            const initialTasks = extractHermesTasks(rows) ?? [];
            activities.forEach((act, idx) => {
              const isCurrent = idx === activities.length - 1 && status === 'working';
              this.opts.office.addActivity(agentId, act, isCurrent, { feed: !isBoot });
            });

            this.tracked.set(agentId, {
              agentId,
              accountId,
              stateDbPath: home.stateDbPath,
              sessionId: s.id,
              kind: isSub ? 'sub' : 'main',
              parentAgentId,
              cwd,
              lastMessageId: lastId,
              lastStatus: status,
              lastWaitingFor: waitingFor,
              tasks: initialTasks,
              subagentCount: subCounts.get(s.id) ?? 0,
            });
          } else {
            // Poll incremental messages.
            const newRows = querySessionMessages(db, s.id, existing.lastMessageId, 100);
            if (newRows.length > 0) {
              existing.lastMessageId = newRows[newRows.length - 1].id;
              const updatedTasks = extractHermesTasks(newRows);
              if (updatedTasks) existing.tasks = updatedTasks;
              const activities = hermesMessagesToActivities(newRows, nowMs);
              activities.forEach((act, idx) => {
                const isCurrent = idx === activities.length - 1;
                this.opts.office.addActivity(agentId, act, isCurrent, { feed: true });
              });
            }

            if (existing.lastStatus !== status || existing.lastWaitingFor !== waitingFor) {
              this.opts.office.setStatus(agentId, status, waitingFor);
              existing.lastStatus = status;
              existing.lastWaitingFor = waitingFor;
            }
          }

          if (!isSub) {
            this.opts.office.setShells(agentId, jobs);
          }

          const currentTasks = this.tracked.get(agentId)?.tasks ?? [];
          const rawTitle = s.display_name || s.title;
          const ctxUsed = querySessionContextUsed(db, s.id);
          const ctxMax = contextMaxForModel(s.model, home.dir);
          this.opts.office.applyTranscript(agentId, {
            title: rawTitle ? maskSecrets(rawTitle) : undefined,
            tasks: currentTasks,
            stats: buildStats(s, subCounts.get(s.id) ?? 0, ctxUsed, ctxMax),
            model: s.model || undefined,
            gitBranch: s.git_branch || undefined,
            firstAt: startedAt,
            lastAt,
          });
        }
      } catch (err) {
        this.lastErrorByHome.set(home.dir, String(err).slice(0, 140));
      } finally {
        try {
          db.close();
        } catch {
          // Ignore close error
        }
      }
    }

    // Mark agents that fell out of the active window as offline/done.
    for (const [agentId, t] of this.tracked.entries()) {
      if (!seenAgents.has(agentId)) {
        const endStatus: AgentStatus = t.kind === 'sub' ? 'done' : 'offline';
        if (t.lastStatus !== endStatus) {
          this.opts.office.setStatus(agentId, endStatus);
          t.lastStatus = endStatus;
        }
        this.tracked.delete(agentId);
      }
    }
  }
}
