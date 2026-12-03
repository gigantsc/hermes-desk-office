// Spawns a new Hermes Agent session in a chosen project folder from the UI "+ New Agent" panel.
import { spawn } from 'node:child_process';
import { sanitizedHermesEnv } from '../messages/hermes';
import type { CliRunner } from './spawn';
import { tr } from '../../shared/i18n';

/**
 * Launches a detached `hermes chat -q <prompt> -Q` process in `req.folder`.
 * Once Hermes starts the turn, HermesSource picks up the new session from state.db automatically.
 */
export function createHermesSpawnRunner(bin: string, env: NodeJS.ProcessEnv = process.env): CliRunner {
  return (req) =>
    new Promise((ok) => {
      const prompt = req.prompt.trim() || 'Inicie uma nova sessão neste projeto e aguarde minhas próximas instruções.';
      const args = ['chat', '-q', prompt, '-Q'];
      try {
        const child = spawn(bin, args, {
          cwd: req.folder,
          env: sanitizedHermesEnv(env),
          detached: true,
          windowsHide: true,
          stdio: 'ignore',
        });
        let settled = false;
        child.once('error', (err) => {
          if (settled) return;
          settled = true;
          ok({ ok: false, error: err.message || tr('não foi possível iniciar o Hermes') });
        });
        child.once('spawn', () => {
          if (settled) return;
          settled = true;
          child.unref();
          ok({ ok: true, id: String(child.pid ?? 'hermes') });
        });
      } catch (err) {
        ok({ ok: false, error: err instanceof Error ? err.message : tr('não foi possível iniciar o Hermes') });
      }
    });
}
