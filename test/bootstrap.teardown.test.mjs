import { describe, it, expect } from 'vitest';
import {
  classifyTeardown,
  listenerPidCommand,
  parseListenerPids,
  killPidCommand,
} from '../bookmarks-to-obsidian/scripts/src/bootstrap/teardown.mjs';

describe('classifyTeardown', () => {
  it('is "down" when every component succeeded', () => {
    expect(classifyTeardown({ gateway: 'killed', chrome: 'closed' })).toBe('down');
  });

  it('treats absent as success, not error', () => {
    expect(classifyTeardown({ gateway: 'absent', chrome: 'absent' })).toBe('down');
  });

  it('is "partial" when the gateway errored', () => {
    expect(classifyTeardown({ gateway: 'error', chrome: 'closed' })).toBe('partial');
  });

  it('is "partial" when chrome errored', () => {
    expect(classifyTeardown({ gateway: 'killed', chrome: 'error' })).toBe('partial');
  });
});

describe('listenerPidCommand', () => {
  it('uses netstat -ano on win32', () => {
    expect(listenerPidCommand('win32', 9223)).toEqual({
      cmd: 'netstat',
      args: ['-ano', '-p', 'tcp'],
    });
  });

  it('uses lsof scoped to the port + LISTEN state on posix', () => {
    const expected = { cmd: 'lsof', args: ['-nP', '-iTCP:9223', '-sTCP:LISTEN', '-t'] };
    expect(listenerPidCommand('linux', 9223)).toEqual(expected);
    expect(listenerPidCommand('darwin', 9223)).toEqual(expected);
  });
});

describe('parseListenerPids (win32 netstat -ano)', () => {
  const NETSTAT = [
    '',
    'Active Connections',
    '',
    '  Proto  Local Address          Foreign Address        State           PID',
    '  TCP    0.0.0.0:9223           0.0.0.0:0              LISTENING       12344',
    '  TCP    0.0.0.0:3000           0.0.0.0:0              LISTENING       9999',
    '  TCP    [::]:9223              [::]:0                 LISTENING       12344',
    '  TCP    127.0.0.1:52000        127.0.0.1:9223         ESTABLISHED     5555',
    '',
  ].join('\r\n');

  it('returns the LISTENING PID(s) for the port, deduped across IPv4/IPv6 rows', () => {
    expect(parseListenerPids('win32', NETSTAT, 9223)).toEqual([12344]);
  });

  it('does not match a port appearing only as a foreign address', () => {
    // :9223 appears as the ESTABLISHED row's foreign address (PID 5555) — excluded.
    expect(parseListenerPids('win32', NETSTAT, 9223)).not.toContain(5555);
  });

  it('scopes by the requested port', () => {
    expect(parseListenerPids('win32', NETSTAT, 3000)).toEqual([9999]);
  });

  it('returns [] when nothing listens on the port', () => {
    expect(parseListenerPids('win32', NETSTAT, 8080)).toEqual([]);
  });

  it('returns [] for empty output', () => {
    expect(parseListenerPids('win32', '', 9223)).toEqual([]);
  });

  it('does not confuse :9223 with :19223', () => {
    const line = '  TCP    0.0.0.0:19223          0.0.0.0:0              LISTENING       4242\r\n';
    expect(parseListenerPids('win32', line, 9223)).toEqual([]);
  });

  it('finds the listener when Windows prints the state in another language', () => {
    // German Windows: ABHÖREN / WARTEND / HERGESTELLT, and the Ö arrives as a
    // codepage-dependent byte. Captured from a real machine.
    const german = [
      '  Proto  Lokale Adresse         Remoteadresse          Status           PID',
      '  TCP    127.0.0.1:3222         0.0.0.0:0              ABH�REN         49176',
      '  TCP    127.0.0.1:3222         127.0.0.1:57103        WARTEND         0',
      '  TCP    127.0.0.1:3222         127.0.0.1:60809        HERGESTELLT     49176',
      '  TCP    127.0.0.1:60810        127.0.0.1:3222         HERGESTELLT     7777',
      '',
    ].join('\r\n');
    expect(parseListenerPids('win32', german, 3222)).toEqual([49176]);
  });

  it('ignores a connection row on the port, whatever its state', () => {
    const line = '  TCP    127.0.0.1:3222         127.0.0.1:57103        ESTABLISHED     4242\r\n';
    expect(parseListenerPids('win32', line, 3222)).toEqual([]);
  });
});

describe('parseListenerPids (posix lsof -t)', () => {
  it('parses one PID per line', () => {
    expect(parseListenerPids('linux', '12344\n', 9223)).toEqual([12344]);
  });

  it('dedupes repeated PIDs and keeps first-seen order', () => {
    expect(parseListenerPids('darwin', '12344\n12344\n12345\n', 9223)).toEqual([12344, 12345]);
  });

  it('returns [] for empty / whitespace-only output', () => {
    expect(parseListenerPids('linux', '\n', 9223)).toEqual([]);
  });
});

describe('killPidCommand', () => {
  it('uses taskkill /F /PID on win32 (pid stringified)', () => {
    expect(killPidCommand('win32', 12344)).toEqual({ cmd: 'taskkill', args: ['/F', '/PID', '12344'] });
  });

  it('uses kill on posix (pid stringified)', () => {
    expect(killPidCommand('linux', 12344)).toEqual({ cmd: 'kill', args: ['12344'] });
    expect(killPidCommand('darwin', 7)).toEqual({ cmd: 'kill', args: ['7'] });
  });
});
