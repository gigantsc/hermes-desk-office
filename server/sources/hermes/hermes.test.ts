import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountsService } from '../../accounts/service';
import { NameStore } from '../../model/names';
import { Office } from '../../model/office';
import { hermesChatArgs, sanitizedHermesEnv } from '../../messages/hermes';
import {
  describeHermesTool,
  extractHermesTasks,
  hermesMessagesToActivities,
  hermesMessagesToTerminalEntries,
  isValidHermesSessionId,
  parseToolCalls,
  resolveHermesProjectCwd,
} from './db';
import { discoverHermesHomes } from './discover';
import { HermesHistory } from './history';
import { HermesSource } from './source';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createTestStateDb(dbPath: string, nowSec: number): void {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      source TEXT,
      model TEXT,
      parent_session_id TEXT,
      started_at REAL,
      ended_at REAL,
      last_activity_at REAL,
      message_count INTEGER DEFAULT 0,
      tool_call_count INTEGER DEFAULT 0,
      input_tokens INTEGER DEFAULT 0,
      output_tokens INTEGER DEFAULT 0,
      cache_read_tokens INTEGER DEFAULT 0,
      cache_write_tokens INTEGER DEFAULT 0,
      estimated_cost_usd REAL,
      actual_cost_usd REAL,
      title TEXT,
      display_name TEXT,
      cwd TEXT,
      git_branch TEXT,
      git_repo_root TEXT,
      session_key TEXT,
      profile_name TEXT,
      hidden INTEGER DEFAULT 0,
      archived INTEGER DEFAULT 0
    );
    CREATE TABLE messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT,
      tool_call_id TEXT,
      tool_calls TEXT,
      tool_name TEXT,
      timestamp REAL,
      finish_reason TEXT,
      reasoning TEXT,
      reasoning_content TEXT
    );
    CREATE TABLE session_turn_leases (
      conversation_id TEXT PRIMARY KEY,
      holder TEXT,
      acquired_at REAL,
      expires_at REAL
    );
  `);

  db.prepare(
    `INSERT INTO sessions (id, source, model, parent_session_id, started_at, last_activity_at, message_count, tool_call_count, input_tokens, output_tokens, estimated_cost_usd, title, cwd, git_branch)
     VALUES (?, 'cli', 'deepseek-v4', NULL, ?, ?, 3, 1, 1000, 250, 0.012, 'Fix API route', '/repo/app', 'main')`,
  ).run('sess-main-1', nowSec - 60, nowSec - 5);

  db.prepare(
    `INSERT INTO sessions (id, source, model, parent_session_id, started_at, last_activity_at, message_count, tool_call_count, title, cwd)
     VALUES (?, 'subagent', 'deepseek-v4', 'sess-main-1', ?, ?, 1, 0, 'Subagent: inspect', '/repo/app')`,
  ).run('sess-sub-1', nowSec - 30, nowSec - 2);

  db.prepare(
    `INSERT INTO session_turn_leases (conversation_id, holder, acquired_at, expires_at) VALUES (?, 'cli', ?, ?)`,
  ).run('sess-main-1', nowSec - 5, nowSec + 30);

  db.prepare(
    `INSERT INTO messages (session_id, role, content, timestamp) VALUES ('sess-main-1', 'user', 'Please run npm test', ?)`,
  ).run(nowSec - 50);

  db.prepare(
    `INSERT INTO messages (session_id, role, content, tool_calls, timestamp, finish_reason)
     VALUES ('sess-main-1', 'assistant', '', ?, ?, 'tool_calls')`,
  ).run(
    JSON.stringify([
      {
        id: 'call_1',
        type: 'function',
        function: { name: 'terminal', arguments: JSON.stringify({ command: 'npm test' }) },
      },
    ]),
    nowSec - 40,
  );

  db.prepare(
    `INSERT INTO messages (session_id, role, content, tool_call_id, tool_name, timestamp)
     VALUES ('sess-main-1', 'tool', ?, 'call_1', 'terminal', ?)`,
  ).run(JSON.stringify({ output: 'All 10 tests passed' }), nowSec - 35);

  db.close();
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('hermes discover & validation', () => {
  it('discovers default HERMES_HOME and named profiles', () => {
    const root = makeTempDir('hermes-home-');
    writeFileSync(join(root, 'config.yaml'), 'model: test\n');
    const prof = join(root, 'profiles', 'devops');
    mkdirSync(prof, { recursive: true });
    writeFileSync(join(prof, 'config.yaml'), 'model: devops\n');

    const homes = discoverHermesHomes({ HERMES_HOME: root }, root, 'linux');
    expect(homes.map((h) => h.id)).toEqual(['hermes', 'hermes:devops']);
    expect(homes[1].profile).toBe('devops');
  });

  it('validates Hermes session IDs safely', () => {
    expect(isValidHermesSessionId('local-abc123_def')).toBe(true);
    expect(isValidHermesSessionId('../etc/passwd')).toBe(false);
    expect(isValidHermesSessionId('bad/id')).toBe(false);
  });
});

describe('hermes db mapping', () => {
  it('maps tool calls to ActivityKind and TerminalEntry', () => {
    const calls = parseToolCalls(
      JSON.stringify([
        { id: 'c1', function: { name: 'read_file', arguments: '{"path":"/src/index.ts"}' } },
        { id: 'c2', function: { name: 'terminal', arguments: '{"command":"git status"}' } },
      ]),
    );
    expect(calls).toHaveLength(2);
    expect(describeHermesTool(calls[0].name, calls[0].args).kind).toBe('read');
    expect(describeHermesTool(calls[1].name, calls[1].args).kind).toBe('git');

    const rows = [
      {
        id: 1,
        session_id: 's1',
        role: 'user',
        content: 'Check status',
        tool_call_id: null,
        tool_calls: null,
        tool_name: null,
        timestamp: 1700000000,
        finish_reason: null,
        reasoning: null,
        reasoning_content: null,
      },
      {
        id: 2,
        session_id: 's1',
        role: 'assistant',
        content: '',
        tool_call_id: null,
        tool_calls: JSON.stringify([{ id: 'c2', function: { name: 'terminal', arguments: '{"command":"git status"}' } }]),
        tool_name: null,
        timestamp: 1700000001,
        finish_reason: 'tool_calls',
        reasoning: null,
        reasoning_content: 'Need git status',
      },
      {
        id: 3,
        session_id: 's1',
        role: 'tool',
        content: JSON.stringify({ output: 'On branch main' }),
        tool_call_id: 'c2',
        tool_calls: null,
        tool_name: 'terminal',
        timestamp: 1700000002,
        finish_reason: null,
        reasoning: null,
        reasoning_content: null,
      },
    ];

    const acts = hermesMessagesToActivities(rows, 1700000005000);
    expect(acts.map((a) => a.kind)).toEqual(['prompt', 'think', 'git']);

    const entries = hermesMessagesToTerminalEntries(rows, 1700000005000);
    expect(entries.map((e) => e.kind)).toEqual(['user', 'thinking', 'tool', 'result']);
  });

  it('infers specific child project folder when session cwd is a workspace parent', () => {
    const ws = makeTempDir('ws-');
    const proj = join(ws, 'my-app');
    mkdirSync(join(proj, 'src'), { recursive: true });
    writeFileSync(join(proj, 'package.json'), '{"name":"my-app"}');

    const resolved = resolveHermesProjectCwd(
      { cwd: ws, git_repo_root: null },
      [
        {
          id: 1,
          session_id: 's1',
          role: 'assistant',
          content: '',
          tool_call_id: null,
          tool_calls: JSON.stringify([{ id: 'c1', function: { name: 'read_file', arguments: JSON.stringify({ path: join(proj, 'src', 'index.ts') }) } }]),
          tool_name: null,
          timestamp: 1700000000,
          finish_reason: 'tool_calls',
          reasoning: null,
          reasoning_content: null,
        },
      ],
      [],
      ws,
    );
    expect(resolved).toBe(proj);
  });

  it('extracts tasks from todo tool calls and marks final assistant text without finish_reason as done', () => {
    const rows = [
      {
        id: 1,
        session_id: 's1',
        role: 'assistant',
        content: '',
        tool_call_id: null,
        tool_calls: JSON.stringify([
          {
            id: 't1',
            function: {
              name: 'todo',
              arguments: JSON.stringify({
                todos: [
                  { id: 'a', content: 'Implementar API', status: 'completed' },
                  { id: 'b', content: 'Escrever testes', status: 'in_progress' },
                ],
              }),
            },
          },
        ]),
        tool_name: null,
        timestamp: 1700000000,
        finish_reason: 'tool_calls',
        reasoning: null,
        reasoning_content: null,
      },
      {
        id: 2,
        session_id: 's1',
        role: 'assistant',
        content: 'Tudo pronto.',
        tool_call_id: null,
        tool_calls: null,
        tool_name: null,
        timestamp: 1700000001,
        finish_reason: null,
        reasoning: null,
        reasoning_content: null,
      },
    ];

    const tasks = extractHermesTasks(rows);
    expect(tasks).toEqual([
      { id: 'a', title: 'Implementar API', status: 'completed' },
      { id: 'b', title: 'Escrever testes', status: 'in_progress' },
    ]);

    const acts = hermesMessagesToActivities(rows, 1700000002000);
    expect(acts.at(-1)?.kind).toBe('done');
  });

  it('masks standalone Telegram bot tokens in activities', () => {
    const acts = hermesMessagesToActivities(
      [
        {
          id: 1,
          session_id: 's1',
          role: 'user',
          content: 'Bot token 123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawX failed',
          tool_call_id: null,
          tool_calls: null,
          tool_name: null,
          timestamp: 1700000000,
          finish_reason: null,
          reasoning: null,
          reasoning_content: null,
        },
      ],
      1700000001000,
    );
    expect(acts[0].text).not.toContain('AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawX');
    expect(acts[0].detail).not.toContain('AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawX');
  });
});

describe('HermesSource & HermesHistory', () => {
  it('ingests active sessions, subagents, stats, and terminal conversation from state.db', async () => {
    const root = makeTempDir('hermes-src-');
    const nowMs = Date.now();
    createTestStateDb(join(root, 'state.db'), nowMs / 1000);

    const names = new NameStore(join(root, 'names.json'));
    const accounts = new AccountsService({ dirs: [], home: root, env: {}, onChange: () => {} });
    const office = new Office({
      names,
      version: '1.0.0',
      startedAt: nowMs,
      accounts: (s) => accounts.list(s),
      sources: () => [],
      accountName: (id) => accounts.find(id)?.detected.name,
    });

    const source = new HermesSource({
      accounts,
      office,
      env: { HERMES_HOME: root },
      home: root,
      now: () => nowMs,
      pollMs: 60_000,
    });
    source.start();
    try {
      const list = office.list();
      const main = list.find((a) => a.sessionId === 'sess-main-1');
      const sub = list.find((a) => a.sessionId === 'sess-sub-1');
      expect(main).toBeDefined();
      expect(main?.provider).toBe('hermes');
      expect(main?.status).toBe('working');
      expect(main?.stats.tokensIn).toBe(1000);
      expect(sub).toBeDefined();
      expect(sub?.kind).toBe('sub');
      expect(sub?.parentId).toBe(main?.id);

      const conv = source.conversationSource(main!.id);
      expect(conv).toBeDefined();
      const init = conv!.load();
      expect(init.entries.length).toBeGreaterThanOrEqual(3);

      const history = new HermesHistory({
        accounts: () => source.getAccounts(),
        openAgentOf: (acc, sid) => source.openAgentOf(acc, sid),
        now: () => nowMs,
      });
      const recent = await history.list();
      expect(recent).toHaveLength(1);
      expect(recent[0].provider).toBe('hermes');
      expect(recent[0].open).toBe(true);
    } finally {
      source.stop();
    }
  }, 15_000);
});

describe('hermes messages helper', () => {
  it('strips delegated child env vars and builds resume args', () => {
    const clean = sanitizedHermesEnv({
      PATH: '/usr/bin',
      HERMES_DELEGATED_CHILD_CONTEXT: '1',
      HERMES_SUPERVISED_CHILD: '1',
      HERMES_SESSION_ID: 'abc',
      HERMES_KANBAN_TASK: '123',
    });
    expect(clean.PATH).toBe('/usr/bin');
    expect(clean.HERMES_DELEGATED_CHILD_CONTEXT).toBeUndefined();
    expect(clean.HERMES_SESSION_ID).toBeUndefined();

    expect(hermesChatArgs({ sessionId: 's1', text: 'hello', profile: 'devops' })).toEqual([
      '-p',
      'devops',
      'chat',
      '--resume',
      's1',
      '-q',
      'hello',
      '-Q',
    ]);
  });
});
