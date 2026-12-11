// Where the native chrome-bookmarks-gateway lives and how it is started. Pure:
// the filesystem check is an injected `exists` predicate, so tests never depend
// on what is built on the test machine. The gateway is a plain Node program
// (a built `dist/index.js` of the gateway repo); bootstrap.mjs spawns it.
import { existsSync } from 'node:fs';

/** Loopback port the gateway listens on. Not 3000: that is too often taken. */
export const GATEWAY_PORT = 3222;
export const GATEWAY_URL = `http://127.0.0.1:${GATEWAY_PORT}`;
export const CDP_URL = 'http://127.0.0.1:9222';

/**
 * Absolute path to the gateway's built entry file, or null when none is
 * configured or the file is missing. The CBG_GATEWAY_ENTRY env var wins over
 * the `gatewayEntry` config key.
 */
export function resolveGatewayEntry(cfg = {}, env = {}, exists = existsSync) {
  const entry = (env.CBG_GATEWAY_ENTRY || cfg.gatewayEntry || '').trim();
  return entry && exists(entry) ? entry : null;
}

/**
 * Profile directory of the dedicated Chrome: the `chromeProfileDir` config key,
 * else `chrome-profile` inside the skill's config dir.
 */
export function resolveProfileDir(cfg = {}, configDir, platform = process.platform) {
  const configured = (cfg.chromeProfileDir || '').trim();
  if (configured) return configured;
  const sep = platform === 'win32' ? '\\' : '/';
  return `${configDir}${sep}chrome-profile`;
}

/**
 * Environment for the gateway process: loopback only, no token (the gateway
 * refuses browser-origin requests itself), pointed at the dedicated Chrome.
 */
export function gatewayEnv(baseEnv = {}, { port = GATEWAY_PORT, cdpUrl = CDP_URL } = {}) {
  return {
    ...baseEnv,
    HOST: '127.0.0.1',
    PORT: String(port),
    AUTH_TOKEN: 'off',
    CHROME_CDP_URL: cdpUrl,
  };
}
