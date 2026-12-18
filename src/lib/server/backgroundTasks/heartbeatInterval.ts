/**
 * How often a run says it is alive. It must stay well under the stale window, or a task that is
 * merely busy (a long model call) is swept as lost: with the e2e window of 3 s a 10 s heartbeat let
 * a task whose model call took 3 s be marked interrupted by the sweep, a race that flaked
 * background-tasks.spec.ts. Production windows (2 min) keep the 10 s beat.
 */
export function heartbeatIntervalMs(staleMs: number): number {
	return Math.max(250, Math.min(10_000, Math.floor(staleMs / 4)));
}
