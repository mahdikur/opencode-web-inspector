import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveOpenCodeServiceCommand } from './opencodeCli.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'inspector-cli-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('resolveOpenCodeServiceCommand', () => {
  it('finds the real executable behind the npm CLI or in PATH', () => {
    const bin = tempDir();
    const emptyLocal = tempDir();
    if (process.platform === 'win32') {
      const cliDir = join(bin, 'node_modules', '@opencode', 'cli', 'bin');
      const exe = join(cliDir, 'opencode.exe');
      mkdirSync(cliDir, { recursive: true });
      writeFileSync(exe, 'stub');
      writeFileSync(join(bin, 'opencode.cmd'), '@ECHO off\r\n"%dp0%\\node_modules\\@opencode\\cli\\bin\\opencode.exe" %*\r\n');

      const resolved = resolveOpenCodeServiceCommand({ Path: bin, LOCALAPPDATA: emptyLocal });
      expect(resolved?.command).toEqual([exe, 'serve', '--service']);
      expect(resolved?.source).toBe(exe);
    } else {
      const exe = join(bin, 'opencode');
      writeFileSync(exe, '#!/bin/sh\n', { mode: 0o755 });
      const resolved = resolveOpenCodeServiceCommand({ PATH: bin });
      expect(resolved?.command).toEqual([exe, 'serve', '--service']);
    }
  });

  it('ignores a Windows shim when no executable target exists', () => {
    if (process.platform !== 'win32') return;
    const bin = tempDir();
    writeFileSync(join(bin, 'opencode.cmd'), '@ECHO off\r\necho nothing\r\n');
    expect(resolveOpenCodeServiceCommand({ Path: bin, LOCALAPPDATA: tempDir() })).toBeNull();
  });

  it('prefers INSPECTOR_OPENCODE_BIN and rejects missing overrides', () => {
    const dir = tempDir();
    const target = join(dir, process.platform === 'win32' ? 'custom-opencode.exe' : 'custom-opencode');
    writeFileSync(target, 'stub', process.platform === 'win32' ? {} : { mode: 0o755 });
    const resolved = resolveOpenCodeServiceCommand({ INSPECTOR_OPENCODE_BIN: target, PATH: '' });
    expect(resolved?.command).toEqual([target, 'serve', '--service']);
    expect(resolveOpenCodeServiceCommand({ INSPECTOR_OPENCODE_BIN: join(dir, 'missing'), PATH: dir })).toBeNull();
  });

  it('returns null when PATH has no OpenCode CLI and no desktop CLI exists', () => {
    const empty = tempDir();
    expect(resolveOpenCodeServiceCommand({ PATH: empty, LOCALAPPDATA: empty })).toBeNull();
  });
});
