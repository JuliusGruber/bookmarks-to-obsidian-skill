// Pure decision logic for teardown.mjs (the thin imperative shell). No process
// spawning, no network here — every function maps inputs to an argv or
// a verdict, so it is unit-testable in isolation. Mirrors the bootstrap/* split
// (chrome.mjs, gateway-process.mjs, syncz.mjs).

/**
 * Map the two component outcomes to the overall teardown status.
 *   'down'    -> nothing from the stack is running (the goal): no component is in
 *               'error' (killed / closed / absent all count as success).
 *   'partial' -> at least one component resisted teardown ('error').
 */
export function classifyTeardown({ gateway, chrome }) {
  const errored = [gateway, chrome].includes('error');
  return errored ? 'partial' : 'down';
}

/**
 * The command to find the process holding a listening TCP socket on `port`.
 *   win32 -> `netstat -ano` dumps every connection; parseListenerPids filters it.
 *   posix -> `lsof` is scoped to the port + LISTEN state, so it prints just PIDs.
 * Returns { cmd, args } ready for spawnSync.
 */
export function listenerPidCommand(platform, port) {
  if (platform === 'win32') {
    return { cmd: 'netstat', args: ['-ano', '-p', 'tcp'] };
  }
  return { cmd: 'lsof', args: ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'] };
}

/** Foreign-address column of a listening socket in `netstat -ano`. */
const LISTENER_FOREIGN = new Set(['0.0.0.0:0', '[::]:0', '*:*']);

/**
 * Parse listener PIDs from the command's stdout.
 *   win32 -> scan `netstat -ano` rows; keep TCP rows whose LOCAL address
 *            (column 2) ends in `:port` and whose FOREIGN address (column 3) is
 *            the wildcard a listening socket has, take the trailing PID column.
 *            The state column is not read: Windows prints it in the display
 *            language (LISTENING, ABHÖREN, ...).
 *   posix -> `lsof -t` already prints one PID per line, pre-filtered by port.
 * Returns numbers, deduped, in first-seen order. `port` (default 3222, the gateway
 * port) is only consulted for the win32 netstat scan.
 */
export function parseListenerPids(platform, output, port = 3222) {
  const text = String(output || '');
  const pids = [];
  const push = (value) => {
    const n = Number(value);
    if (Number.isInteger(n) && n > 0 && !pids.includes(n)) pids.push(n);
  };

  if (platform === 'win32') {
    for (const raw of text.split(/\r?\n/)) {
      const cols = raw.trim().split(/\s+/);
      if (cols.length < 5) continue;
      const [proto, local, foreign, , pid] = cols;
      if (proto !== 'TCP' || !LISTENER_FOREIGN.has(foreign)) continue;
      if (!local.endsWith(`:${port}`)) continue;
      push(pid);
    }
    return pids;
  }

  for (const tok of text.split(/\s+/)) {
    if (tok) push(tok);
  }
  return pids;
}

/** The command to kill process `pid`. win32 -> `taskkill /F`; posix -> `kill`. */
export function killPidCommand(platform, pid) {
  if (platform === 'win32') {
    return { cmd: 'taskkill', args: ['/F', '/PID', String(pid)] };
  }
  return { cmd: 'kill', args: [String(pid)] };
}
