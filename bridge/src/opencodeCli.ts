import { existsSync, readFileSync, statSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';

export interface OpenCodeServiceCommand {
  /** Full argv passed to Service.ensure({ command }). */
  command: string[];
  /** Executable that will be spawned (for logs/diagnostics). */
  source: string;
}

function isExecutableFile(file: string): boolean {
  try {
    const stat = statSync(file);
    if (!stat.isFile()) return false;
    if (process.platform === 'win32') return true;
    return (stat.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

function windowsShimTarget(dir: string, shimPath: string): string | null {
  try {
    const text = readFileSync(shimPath, 'utf8');
    // npm's cmd-shim: "%dp0%\node_modules\@opencode\cli\bin\opencode.exe" %*
    const relative = /%(?:~)?dp0%?[\\/]([^"\r\n]+?\.exe)/i.exec(text)?.[1];
    if (relative) {
      const target = resolve(dir, relative);
      if (isExecutableFile(target)) return target;
    }
  } catch {
    /* unreadable shim */
  }
  const local = join(dir, 'node_modules', '@opencode', 'cli', 'bin', 'opencode.exe');
  return isExecutableFile(local) ? local : null;
}

/**
 * Finds an OpenCode CLI we can spawn headlessly.
 *
 * On Windows `spawn("opencode", ...)` fails with ENOENT because npm installs only
 * `opencode.cmd` (a batch shim). The shim points at the real `opencode.exe`, so we
 * resolve that executable ourselves and pass the explicit argv to Service.ensure().
 */
export function resolveOpenCodeServiceCommand(env: NodeJS.ProcessEnv = process.env): OpenCodeServiceCommand | null {
  const override = env.INSPECTOR_OPENCODE_BIN?.trim();
  if (override) {
    const target = resolve(override.replace(/^"|"$/g, ''));
    if (isExecutableFile(target)) return { command: [target, 'serve', '--service'], source: target };
    return null;
  }

  const pathValue = env.PATH ?? env.Path ?? '';
  const dirs = pathValue
    .split(delimiter)
    .map((entry) => entry.trim().replace(/^"|"$/g, ''))
    .filter(Boolean);

  for (const dir of dirs) {
    if (process.platform === 'win32') {
      const exe = join(dir, 'opencode.exe');
      if (isExecutableFile(exe)) return { command: [exe, 'serve', '--service'], source: exe };
      for (const shimName of ['opencode.cmd', 'opencode.bat']) {
        const shim = join(dir, shimName);
        if (!existsSync(shim)) continue;
        const target = windowsShimTarget(dir, shim);
        if (target) return { command: [target, 'serve', '--service'], source: target };
      }
    } else {
      const bin = join(dir, 'opencode');
      if (isExecutableFile(bin)) return { command: [bin, 'serve', '--service'], source: bin };
    }
  }

  // Desktop install as a last resort (bundled CLI, works without the app being open).
  if (process.platform === 'win32' && env.LOCALAPPDATA) {
    const desktopCli = join(env.LOCALAPPDATA, 'Programs', 'ai.opencode.desktop', 'opencode-cli.exe');
    if (isExecutableFile(desktopCli)) {
      return { command: [desktopCli, 'serve', '--service'], source: desktopCli };
    }
  }
  return null;
}
