// Pure decision logic for teardown.mjs (the thin imperative shell). No process
// spawning, no docker, no network here — every function maps inputs to an argv or
// a verdict, so it is unit-testable in isolation. Mirrors the bootstrap/* split
// (chrome.mjs, docker.mjs, syncz.mjs).

/** Args (after the literal `docker`) to force-remove the gateway container. */
export function dockerRmArgs(name = 'cbg') {
  return ['rm', '-f', name];
}

/**
 * Map the three component outcomes to the overall teardown status.
 *   'down'    -> nothing from the stack is running (the goal): no component is in
 *               'error' (removed / killed / closed / absent / docker-unavailable
 *               all count as success).
 *   'partial' -> at least one component resisted teardown ('error').
 */
export function classifyTeardown({ container, proxy, chrome }) {
  const errored = [container, proxy, chrome].includes('error');
  return errored ? 'partial' : 'down';
}
