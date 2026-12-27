/**
 * Resolve the current user's Downloads folder without Electron's app APIs.
 * Windows reads the per-user known-folder registry value so relocated and
 * OneDrive Downloads folders are honored, then falls back to
 * %USERPROFILE%\Downloads. macOS uses ~/Downloads. Linux follows
 * XDG_DOWNLOAD_DIR from user-dirs.dirs and falls back to ~/Downloads.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const WINDOWS_DOWNLOADS_FOLDER_ID = '{374DE290-123F-4565-9164-39C4925E467B}';

/** Expand %NAME% references in a Windows registry value. */
export function expandWindowsEnvironment(value, env = process.env) {
  return String(value).replace(/%([^%]+)%/g, (match, name) => {
    const resolved = env[name];
    return typeof resolved === 'string' && resolved !== '' ? resolved : match;
  });
}

/**
 * Parse the `reg query` output for the Downloads known folder.
 * @param {string | undefined} output
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string | undefined}
 */
export function parseWindowsDownloadsFolder(output, env = process.env) {
  if (typeof output !== 'string' || output === '') return undefined;
  const match = output.match(/\{374DE290-123F-4565-9164-39C4925E467B\}[ \t]+REG_(?:EXPAND_)?SZ[ \t]+([^\r\n]+)/i);
  if (!match) return undefined;
  const expanded = expandWindowsEnvironment(match[1].trim(), env).trim().replace(/^"(.*)"$/, '$1');
  return path.win32.isAbsolute(expanded) ? expanded : undefined;
}

function readWindowsDownloadsRegistry() {
  if (process.platform !== 'win32') return undefined;
  try {
    return execFileSync(
      'reg.exe',
      [
        'query',
        'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders',
        '/v',
        WINDOWS_DOWNLOADS_FOLDER_ID,
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] },
    );
  } catch {
    return undefined;
  }
}

function readXdgDownloadDirectory(env, home) {
  const configHome = env.XDG_CONFIG_HOME || path.posix.join(home, '.config');
  let content;
  try {
    content = readFileSync(path.join(configHome, 'user-dirs.dirs'), 'utf8');
  } catch {
    return undefined;
  }
  for (const line of content.split(/\r?\n/)) {
    if (line.trim().startsWith('#')) continue;
    const match = line.match(/^\s*XDG_DOWNLOAD_DIR\s*=\s*"([^"]*)"/);
    if (!match) continue;
    const expanded = match[1].replace(/^\$HOME(?=\/|$)/, home).replace(/^~(?=\/|$)/, home);
    if (expanded && path.posix.isAbsolute(expanded)) return expanded;
  }
  return undefined;
}

/**
 * Resolve the screenshots' default parent directory: the user's Downloads
 * folder. Options are injectable for tests.
 * @param {{
 *   platform?: NodeJS.Platform,
 *   env?: NodeJS.ProcessEnv,
 *   home?: string,
 *   registryOutput?: string,
 *   xdgDownloadDir?: string,
 * }} [options]
 * @returns {string}
 */
export function resolveDownloadsDirectory(options = {}) {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = options.home ?? os.homedir();

  if (platform === 'win32') {
    const output = options.registryOutput !== undefined ? options.registryOutput : readWindowsDownloadsRegistry();
    const fromRegistry = parseWindowsDownloadsFolder(output, env);
    if (fromRegistry) return fromRegistry;
    const profile = env.USERPROFILE || home;
    return path.win32.join(profile, 'Downloads');
  }

  if (platform === 'darwin') return path.posix.join(home, 'Downloads');

  const xdg = options.xdgDownloadDir !== undefined ? options.xdgDownloadDir : readXdgDownloadDirectory(env, home);
  if (typeof xdg === 'string' && path.posix.isAbsolute(xdg)) return xdg;
  return path.posix.join(home, 'Downloads');
}
