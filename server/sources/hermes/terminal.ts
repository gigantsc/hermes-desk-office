// Live and historical terminal conversation source for Hermes Agent sessions (reads state.db).
import type { TerminalInit } from '../../../shared/types';
import {
  hermesMessagesToTerminalEntries,
  openHermesDb,
  queryLatestSessionMessages,
  querySessionMessages,
} from './db';

export interface HermesConversationSourceOptions {
  agentId: string;
  stateDbPath: string;
  sessionId: string;
  intervalMs?: number;
  initEntries?: number;
}

/**
 * Streams a Hermes session's messages from state.db to TerminalStreams without temp files.
 */
export class HermesConversationSource {
  readonly intervalMs: number;
  private lastMessageId = 0;
  private readonly initEntries: number;

  constructor(private readonly opts: HermesConversationSourceOptions) {
    this.intervalMs = opts.intervalMs ?? 500;
    this.initEntries = opts.initEntries ?? 500;
  }

  load(): TerminalInit {
    const db = openHermesDb(this.opts.stateDbPath);
    if (!db) return { agentId: this.opts.agentId, entries: [], truncated: false };
    try {
      const rows = queryLatestSessionMessages(db, this.opts.sessionId, this.initEntries);
      if (rows.length > 0) {
        this.lastMessageId = rows[rows.length - 1].id;
      }
      const entries = hermesMessagesToTerminalEntries(rows, Date.now());
      return { agentId: this.opts.agentId, entries, truncated: rows.length >= this.initEntries };
    } finally {
      try {
        db.close();
      } catch {
        // Ignore close error on read-only handle
      }
    }
  }

  poll(): { append?: ReturnType<typeof hermesMessagesToTerminalEntries> } {
    const db = openHermesDb(this.opts.stateDbPath);
    if (!db) return {};
    try {
      const rows = querySessionMessages(db, this.opts.sessionId, this.lastMessageId, 200);
      if (rows.length === 0) return {};
      this.lastMessageId = rows[rows.length - 1].id;
      const entries = hermesMessagesToTerminalEntries(rows, Date.now());
      return entries.length > 0 ? { append: entries } : {};
    } finally {
      try {
        db.close();
      } catch {
        // Ignore close error on read-only handle
      }
    }
  }
}
