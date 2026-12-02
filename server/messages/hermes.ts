// Sends UI composer messages to Hermes Agent sessions via `hermes chat --resume <id> -q <text> -Q`.
// Runs via execFile (no shell) with sanitized HERMES_* child-context env vars.
import { execFile } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { isValidHermesSessionId } from '../sources/hermes/db';
import { tr } from '../../shared/i18n';

export const HERMES_CHAT_TIMEOUT_MS = 120_000;
export const HERMES_BIN_NAME = process.platform === 'win32' ? 'hermes.exe' : 'hermes';
const ERROR_MAX = 300;

export interface HermesMessageJob {
  sessionId: string;
  text: string;
  profile?: string;
}

export type HermesMessageResult = { ok: true } | { ok: false; error: string };
export type HermesMessageRunner = (job: HermesMessageJob) => Promise<HermesMessageResult>;

function canExecute(p: string): boolean {
  try {
    accessSync(p, constants.X_OK);
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/** Finds the hermes executable from env override, PATH, or standard install paths. */
export function findHermesBin(
  env: NodeJS.ProcessEnv = process.env,
  isExecutable: (p: string) => boolean = canExecute,
): string | undefined {
  const explicit = env.HABBLAUD_HERMES_BIN?.trim() || env.HERMES_BIN?.trim();
  if (explicit) return isExecutable(explicit) ? explicit : undefined;

  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (!dir || !isAbsolute(dir)) continue;
    const candidate = join(dir, HERMES_BIN_NAME);
    if (isExecutable(candidate)) return candidate;
  }

  const home = env.HOME || env.USERPROFILE || homedir();
  const fallbacks =
    process.platform === 'win32'
      ? [join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'hermes', 'bin', 'hermes.exe')]
      : [join(home, '.local', 'bin', 'hermes'), '/usr/local/bin/hermes'];

  for (const p of fallbacks) {
    if (isExecutable(p)) return p;
  }
  return undefined;
}

/** Strips delegated/session env vars that cause the Hermes CLI to refuse execution. */
export function sanitizedHermesEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) {
    if (
      k === 'HERMES_DELEGATED_CHILD_CONTEXT' ||
      k === 'HERMES_SUPERVISED_CHILD' ||
      k.startsWith('HERMES_SESSION_') ||
      k.startsWith('HERMES_KANBAN_')
    ) {
      continue;
    }
    clean[k] = v;
  }
  return clean;
}

function firstLine(s: string | undefined): string | undefined {
  const line = (s ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  if (!line) return undefined;
  return line.length > ERROR_MAX ? `${line.slice(0, ERROR_MAX - 1)}…` : line;
}

/** Builds CLI arguments for sending a single message to a resumed Hermes session. */
export function hermesChatArgs(job: HermesMessageJob): string[] {
  const args: string[] = [];
  if (job.profile) args.push('-p', job.profile);
  args.push('chat', '--resume', job.sessionId, '-q', job.text, '-Q');
  return args;
}

/** Creates a runner that executes `hermes chat --resume` without a shell. */
export function createHermesMessageRunner(
  bin: string,
  opts: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {},
): HermesMessageRunner {
  const timeoutMs = opts.timeoutMs ?? HERMES_CHAT_TIMEOUT_MS;
  return (job) =>
    new Promise((resolve) => {
      if (!isValidHermesSessionId(job.sessionId)) {
        resolve({ ok: false, error: tr('id de sessão inválido') });
        return;
      }
      execFile(
        bin,
        hermesChatArgs(job),
        { env: sanitizedHermesEnv(opts.env ?? process.env), timeout: timeoutMs },
        (err, stdout, stderr) => {
          if (!err) {
            resolve({ ok: true });
            return;
          }
          const detail = firstLine(stderr) || firstLine(stdout) || err.message;
          resolve({ ok: false, error: detail });
        },
      );
    });
}
