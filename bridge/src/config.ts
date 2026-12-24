import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { DEFAULT_BRIDGE_HOST, DEFAULT_BRIDGE_PORT } from '@inspector/protocol';

export interface BridgeConfig {
  host: string;
  port: number;
  token: string;
  configPath: string;
  created: boolean;
}

interface StoredConfig {
  port?: number;
  token?: string;
}

export function defaultConfigPath(): string {
  return process.env.INSPECTOR_BRIDGE_CONFIG || join(homedir(), '.opencode-inspector', 'bridge.json');
}

export function generateToken(): string {
  return randomBytes(24).toString('base64url');
}

export function loadBridgeConfig(configPath = defaultConfigPath()): BridgeConfig {
  let stored: StoredConfig = {};
  let created = false;

  if (existsSync(configPath)) {
    try {
      stored = JSON.parse(readFileSync(configPath, 'utf8')) as StoredConfig;
    } catch {
      stored = {};
    }
  }

  if (!stored.token || stored.token.length < 16) {
    stored.token = generateToken();
    created = true;
  }
  if (typeof stored.port !== 'number' || !Number.isInteger(stored.port) || stored.port <= 0) {
    stored.port = DEFAULT_BRIDGE_PORT;
    created = true;
  }
  if (created) {
    mkdirSync(dirname(configPath), { recursive: true });
    writeFileSync(configPath, JSON.stringify(stored, null, 2), { encoding: 'utf8', mode: 0o600 });
  }

  const envPort = Number(process.env.INSPECTOR_BRIDGE_PORT);
  const port = Number.isInteger(envPort) && envPort > 0 ? envPort : stored.port!;

  return {
    host: process.env.INSPECTOR_BRIDGE_HOST || DEFAULT_BRIDGE_HOST,
    port,
    token: process.env.INSPECTOR_BRIDGE_TOKEN || stored.token,
    configPath,
    created,
  };
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
