// Auto-discovery of Hermes Agent home directories and named profiles.
// Supports HERMES_HOME / HABBLAUD_HERMES_DIRS overrides, Windows (%LOCALAPPDATA%\hermes),
// and POSIX (~/.hermes), plus any profiles/<name> subdirectories.
import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { ACCOUNT_COLORS, type DetectedAccount } from '../../accounts/detect';

export interface HermesHomeInfo {
  /** Desired account id (e.g. 'hermes' or 'hermes:devops'). */
  id: string;
  /** Profile name if this is a named profile under profiles/<name>, undefined for default home. */
  profile?: string;
  /** Absolute path to this Hermes home/profile directory. */
  dir: string;
  /** Display name for the UI. */
  name: string;
  /** Single-character chip label. */
  short: string;
  /** Path to state.db if present. */
  stateDbPath: string;
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function hasHermesMarkers(dir: string): boolean {
  return (
    existsSync(join(dir, 'state.db')) ||
    existsSync(join(dir, 'config.yaml')) ||
    isDir(join(dir, 'sessions'))
  );
}

/**
 * Returns candidate root HERMES_HOME directories for the current OS and environment.
 * Order: explicit HABBLAUD_HERMES_DIRS (comma-separated) -> HERMES_HOME -> OS defaults.
 */
export function candidateHermesRoots(
  env: NodeJS.ProcessEnv = process.env,
  home: string = env.HOME || env.USERPROFILE || homedir(),
  platform: NodeJS.Platform = process.platform,
): string[] {
  const override = env.HABBLAUD_HERMES_DIRS?.trim();
  if (override) {
    return override
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => resolve(s));
  }

  const out: string[] = [];
  const seen = new Set<string>();
  const add = (p: string | undefined) => {
    if (!p?.trim()) return;
    const abs = resolve(p.trim());
    const key = platform === 'win32' ? abs.toLowerCase() : abs;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(abs);
  };

  add(env.HERMES_HOME);
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA?.trim() || join(home, 'AppData', 'Local');
    add(join(localAppData, 'hermes'));
  }
  add(join(home, '.hermes'));
  return out;
}

/**
 * Discovers all valid Hermes homes and their named profiles.
 */
export function discoverHermesHomes(
  env: NodeJS.ProcessEnv = process.env,
  home: string = env.HOME || env.USERPROFILE || homedir(),
  platform: NodeJS.Platform = process.platform,
): HermesHomeInfo[] {
  const roots = candidateHermesRoots(env, home, platform);
  const found: HermesHomeInfo[] = [];
  const seenDirs = new Set<string>();

  const pushHome = (dir: string, profile?: string) => {
    const abs = resolve(dir);
    const key = platform === 'win32' ? abs.toLowerCase() : abs;
    if (seenDirs.has(key) || !isDir(abs) || !hasHermesMarkers(abs)) return;
    seenDirs.add(key);
    const label = profile ? `Hermes (${profile})` : 'Hermes';
    const short = profile ? (profile[0]?.toUpperCase() || 'H') : 'H';
    found.push({
      id: profile ? `hermes:${profile}` : 'hermes',
      profile,
      dir: abs,
      name: label,
      short,
      stateDbPath: join(abs, 'state.db'),
    });
  };

  for (const root of roots) {
    if (!isDir(root) || !hasHermesMarkers(root)) continue;
    pushHome(root);

    const profilesDir = join(root, 'profiles');
    if (isDir(profilesDir)) {
      let entries: string[] = [];
      try {
        entries = readdirSync(profilesDir);
      } catch {
        entries = [];
      }
      for (const name of entries.sort()) {
        if (name.startsWith('.')) continue;
        const pDir = join(profilesDir, name);
        if (isDir(pDir) && hasHermesMarkers(pDir)) {
          pushHome(pDir, basename(pDir));
        }
      }
    }
  }

  return found;
}

/** Converts a HermesHomeInfo into AccountsService DetectedAccount metadata. */
export function toDetectedHermesAccount(info: HermesHomeInfo, index = 0): DetectedAccount {
  return {
    id: info.id,
    provider: 'hermes',
    name: info.name,
    short: info.short,
    color: ACCOUNT_COLORS[index % ACCOUNT_COLORS.length],
    configDir: info.dir,
  };
}
