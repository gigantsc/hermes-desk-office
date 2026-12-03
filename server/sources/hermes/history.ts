// HistoryProvider for Hermes Agent sessions stored in state.db.
import type { RecentSession } from '../../../shared/types';
import { maskSecrets } from '../../../shared/activity';
import { tr } from '../../../shared/i18n';
import { HISTORY_LIMIT, HISTORY_MAX_AGE_MS } from '../history';
import type { HistoryProvider, HistoryResolveResult } from '../source';
import { encodeCwd } from '../watcher';
import {
  isValidHermesSessionId,
  openHermesDb,
  queryRecentHistorySessions,
} from './db';
import { HermesConversationSource } from './terminal';

export interface HermesHistoryAccount {
  id: string;
  dir: string;
  stateDbPath: string;
}

export interface HermesHistoryOptions {
  accounts: () => readonly HermesHistoryAccount[];
  openAgentOf: (account: string, sessionId: string) => string | undefined;
  now?: () => number;
  maxAgeMs?: number;
  limit?: number;
}

function toMs(epochSec: number | null | undefined, fallback: number): number {
  if (typeof epochSec !== 'number' || !Number.isFinite(epochSec) || epochSec <= 0) return fallback;
  return epochSec > 1e12 ? Math.round(epochSec) : Math.round(epochSec * 1000);
}

/**
 * Lists and resolves recent Hermes Agent sessions for the /api/sessions/* routes.
 */
export class HermesHistory implements HistoryProvider {
  readonly provider = 'hermes' as const;
  private readonly now: () => number;
  private readonly maxAgeMs: number;
  private readonly limit: number;

  constructor(private readonly opts: HermesHistoryOptions) {
    this.now = opts.now ?? Date.now;
    this.maxAgeMs = opts.maxAgeMs ?? HISTORY_MAX_AGE_MS;
    this.limit = opts.limit ?? HISTORY_LIMIT;
  }

  hasAccount(account: string): boolean {
    return this.opts.accounts().some((a) => a.id === account);
  }

  async list(): Promise<RecentSession[]> {
    const now = this.now();
    const sinceSec = (now - this.maxAgeMs) / 1000;
    const out: RecentSession[] = [];

    for (const acc of this.opts.accounts()) {
      const db = openHermesDb(acc.stateDbPath);
      if (!db) continue;
      try {
        const rows = queryRecentHistorySessions(db, sinceSec, this.limit);
        for (const r of rows) {
          const lastAt = toMs(r.last_activity_at ?? r.started_at, now);
          const agentId = this.opts.openAgentOf(acc.id, r.id);
          const rawTitle = r.display_name || r.title;
          const title = rawTitle ? maskSecrets(rawTitle) : undefined;
          const project = r.cwd ? encodeCwd(r.cwd) : 'hermes';
          const item: RecentSession = {
            account: acc.id,
            provider: 'hermes',
            sessionId: r.id,
            projectDir: project,
            lastAt,
            size: (r.message_count ?? 0) * 512,
            open: !!agentId,
            ...(r.cwd ? { project: r.cwd } : {}),
            ...(title ? { title } : {}),
            ...(agentId ? { agentId } : {}),
          };
          out.push(item);
        }
      } finally {
        try {
          db.close();
        } catch {
          // Ignore close error
        }
      }
    }

    return out.sort((a, b) => b.lastAt - a.lastAt).slice(0, this.limit);
  }

  resolve(account: string, sessionId: string): HistoryResolveResult {
    const acc = this.opts.accounts().find((a) => a.id === account);
    if (!acc) return { status: 404, error: tr('conta desconhecida') };
    if (!isValidHermesSessionId(sessionId)) {
      return { status: 400, error: tr('id de sessão inválido') };
    }
    const db = openHermesDb(acc.stateDbPath);
    if (!db) return { status: 404, error: tr('sessão não encontrada') };
    try {
      const row = db
        .prepare('SELECT id FROM sessions WHERE id = ? LIMIT 1')
        .get(sessionId) as { id: string } | undefined;
      if (!row) return { status: 404, error: tr('sessão não encontrada') };
    } finally {
      try {
        db.close();
      } catch {
        // Ignore close error
      }
    }

    return {
      path: acc.stateDbPath,
      createParser: () => ({ push: () => [] }),
      conversationSource: () =>
        new HermesConversationSource({
          agentId: `session:${account}:${sessionId}`,
          stateDbPath: acc.stateDbPath,
          sessionId,
          intervalMs: 2_000,
        }),
    };
  }
}
