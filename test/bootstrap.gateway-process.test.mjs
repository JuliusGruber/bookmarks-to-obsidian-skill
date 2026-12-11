import { describe, it, expect } from 'vitest';
import {
  GATEWAY_PORT,
  GATEWAY_URL,
  gatewayEnv,
  resolveGatewayEntry,
  resolveProfileDir,
} from '../bookmarks-to-obsidian/scripts/src/bootstrap/gateway-process.mjs';

describe('gateway address', () => {
  it('is loopback port 3222', () => {
    expect(GATEWAY_PORT).toBe(3222);
    expect(GATEWAY_URL).toBe('http://127.0.0.1:3222');
  });
});

describe('resolveGatewayEntry', () => {
  const yes = () => true;

  it('returns the configured gatewayEntry when the file exists', () => {
    expect(resolveGatewayEntry({ gatewayEntry: '/opt/cbg/dist/index.js' }, {}, yes)).toBe('/opt/cbg/dist/index.js');
  });

  it('lets CBG_GATEWAY_ENTRY override the config key', () => {
    const cfg = { gatewayEntry: '/from/config.js' };
    expect(resolveGatewayEntry(cfg, { CBG_GATEWAY_ENTRY: '/from/env.js' }, yes)).toBe('/from/env.js');
  });

  it('returns null when nothing is configured', () => {
    expect(resolveGatewayEntry({}, {}, yes)).toBeNull();
    expect(resolveGatewayEntry(undefined, undefined, yes)).toBeNull();
  });

  it('returns null when the configured file is missing', () => {
    expect(resolveGatewayEntry({ gatewayEntry: '/gone.js' }, {}, () => false)).toBeNull();
  });
});

describe('resolveProfileDir', () => {
  it('prefers the chromeProfileDir config key', () => {
    expect(resolveProfileDir({ chromeProfileDir: 'D:\\profile' }, 'C:\\cfg', 'win32')).toBe('D:\\profile');
  });

  it('defaults to chrome-profile inside the config dir, with the platform separator', () => {
    expect(resolveProfileDir({}, 'C:\\cfg', 'win32')).toBe('C:\\cfg\\chrome-profile');
    expect(resolveProfileDir({}, '/home/u/.config/app', 'linux')).toBe('/home/u/.config/app/chrome-profile');
  });
});

describe('gatewayEnv', () => {
  it('binds loopback on 3222 with auth off, pointed at the dedicated Chrome', () => {
    expect(gatewayEnv({ PATH: '/bin' })).toEqual({
      PATH: '/bin',
      HOST: '127.0.0.1',
      PORT: '3222',
      AUTH_TOKEN: 'off',
      CHROME_CDP_URL: 'http://127.0.0.1:9222',
    });
  });

  it('overrides a HOST or PORT inherited from the caller', () => {
    const env = gatewayEnv({ HOST: '0.0.0.0', PORT: '3000' });
    expect(env.HOST).toBe('127.0.0.1');
    expect(env.PORT).toBe('3222');
  });
});
