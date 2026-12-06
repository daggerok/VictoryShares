#!/usr/bin/env bun
/// <reference types="bun" />
/// <reference types="node" />
/**
 * =============================================================================
 * slot-guard - one successful data run per slot, one retry on a fresh runner (shared etf-std block, scripts/slot-guard.ts)
 * =============================================================================
 *
 * Byte-identical in every repo with a computed data schedule: installed by
 * `.claude/tools/etfs/etf-std/apply-slot-guard.ts`, checked by `check-scripts.ts`, never edited in one repo.
 * Plan: `.claude/docs/plans/data-update-schedule.md` sections 4.2 and 4.3.
 *
 * SLOTS (New York time, workdays): morning = 9:30 to 19:59, evening = 20:00 to 9:29 of the next workday (Friday evening
 * runs until Monday 9:29). The cron lines of a repo start inside its slots; GitHub may start them hours late.
 *
 * guard   first job of update-data.yml. An AUTOMATIC start (event `schedule`, or a dispatch whose `advanced` input
 *         carries `"starter"`, e.g. the Mac's `{"starter":"mac"}`) asks the API for the newest successful run of this
 *         workflow; when that run started inside the current slot it prints `slot already served by run <id>` and
 *         writes `run=false` (the update job is skipped, the run ends green in seconds). A manual run (no starter) and a
 *         retry (`"attempt": 2`) always run. A failed run never serves a slot. An API error answers "not served": a
 *         doubled run is cheaper than a missed slot.
 * retry   last step of the update job of a spec with `retryWhenAllFailed` (the jina brands). It reads the updater log;
 *         when the shared `[ done ] N funds: ... F failed` line has F == N > 0, it dispatches this workflow ONCE more
 *         (`"attempt": 2` in `advanced`, the other inputs as given) with the run's own GITHUB_TOKEN: a new run gets a
 *         new runner, so normally a new IP. A run with attempt 2 never dispatches again. Both print the runner IP.
 *         `"retry_test": 1` in `advanced` acts as if every fund failed (gate B2: proves the dispatch without breaking
 *         a source); it is kept in the retry, which still stops at attempt 2.
 *
 * USAGE (in the workflow; env GITHUB_* of the runner, GH_TOKEN = github.token, DISPATCH_INPUTS = toJSON(inputs))
 *   bun ./scripts/slot-guard.ts guard
 *   bun ./scripts/slot-guard.ts retry <updater log file>
 *   bun ./scripts/slot-guard.ts slot [ISO time]          # prints the slot of now (or of the time), for a local look
 * =============================================================================
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';

export const SLOT_TIMEZONE = 'America/New_York';
/** Slot starts in minutes after New York midnight, latest first. */
const SLOT_STARTS = [{ name: 'evening', minutes: 20 * 60 }, { name: 'morning', minutes: 9 * 60 + 30 }];
const WORKDAY = [false, true, true, true, true, true, false]; // getUTCDay of the wall-clock date: Sunday 0
const MINUTE = 60_000;

/** Wall-clock minutes of `at` in New York, as a sortable number (minutes of Date.UTC of the local parts). */
export function wallMinutes(at: Date): number {
  const parts: Record<string, string> = {};
  new Intl.DateTimeFormat('en-US', { timeZone: SLOT_TIMEZONE, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(at).forEach((p) => { parts[p.type] = p.value; });
  return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute)) / MINUTE;
}

export type Slot = { name: string; start: number; label: string };

/** The slot `now` belongs to: the latest workday slot start at or before it (New York wall clock). */
export function slotOf(now: Date): Slot {
  const wall = wallMinutes(now);
  const day = Math.floor(wall / 1440);
  for (let back = 0; back <= 7; back++) {
    const d = day - back;
    if (!WORKDAY[new Date(d * 1440 * MINUTE).getUTCDay()]) continue;
    for (const s of SLOT_STARTS) {
      const start = d * 1440 + s.minutes;
      if (start <= wall) return { name: s.name, start, label: `${new Date(d * 1440 * MINUTE).toISOString().slice(0, 10)} ${s.name}` };
    }
  }
  throw new Error(`no workday slot within 7 days before ${now.toISOString()}`);
}

/** True when a successful run that started at `lastSuccess` lies inside the slot of `now`. */
export function served(lastSuccess: Date | null, now: Date): boolean {
  return lastSuccess !== null && !Number.isNaN(lastSuccess.getTime()) && wallMinutes(lastSuccess) >= slotOf(now).start;
}

export type RunOptions = { starter: string; attempt: number; retryTest: boolean; inputs: Record<string, string>; advanced: Record<string, unknown> };

/** Run options out of `toJSON(inputs)`: `starter`, `attempt` and `retry_test` live in the `advanced` JSON (every brand
 *  already has 24 individual inputs + advanced, GitHub's limit of 25). Bad JSON counts as no options. */
export function runOptions(dispatchInputs: string | undefined): RunOptions {
  let inputs: Record<string, string> = {};
  try { inputs = JSON.parse(dispatchInputs || '{}') || {}; } catch { inputs = {}; }
  let advanced: Record<string, unknown> = {};
  try { const a = JSON.parse(inputs.advanced || '{}'); if (a && typeof a === 'object' && !Array.isArray(a)) advanced = a; } catch { advanced = {}; }
  const attempt = Number(advanced.attempt ?? 1);
  return {
    starter: typeof advanced.starter === 'string' ? advanced.starter.trim() : '',
    attempt: Number.isInteger(attempt) && attempt > 1 ? attempt : 1,
    retryTest: ['1', 'true', 'yes'].includes(String(advanced.retry_test ?? '').toLowerCase()),
    inputs,
    advanced,
  };
}

export type GuardDecision = { check: boolean; why: string };

/** Whether a start is automatic (the slot is asked) or always runs. */
export function guardDecision(event: string, options: RunOptions): GuardDecision {
  if (options.attempt > 1) return { check: false, why: `retry attempt ${options.attempt}: always runs` };
  if (event === 'schedule') return { check: true, why: 'scheduled start' };
  if (event === 'workflow_dispatch' && options.starter) return { check: true, why: `automatic start by ${options.starter}` };
  return { check: false, why: `manual ${event || 'start'}: always runs` };
}

/** Counts of the shared `[ done ] N funds: a updated, ..., f failed in Ts` line (etf-std output-block); null without it. */
export function doneCounts(log: string): { funds: number; failed: number } | null {
  const lines = log.split('\n').filter((l) => /\[ done\s+\] \d+ funds?: /.test(l));
  if (!lines.length) return null;
  const m = lines[lines.length - 1].match(/\[ done\s+\] (\d+) funds?: (.*) in [\d.]+s/);
  if (!m) return null;
  const failed = m[2].match(/(\d+) failed/);
  return { funds: Number(m[1]), failed: failed ? Number(failed[1]) : 0 };
}

export function allFailed(log: string): boolean {
  const c = doneCounts(log);
  return c !== null && c.funds > 0 && c.failed === c.funds;
}

/** `gh workflow run` arguments of the one retry: the given inputs, advanced with attempt 2. */
export function retryArgs(workflow: string, ref: string, options: RunOptions): string[] {
  const args = ['workflow', 'run', workflow, '--ref', ref];
  Object.keys(options.inputs).sort().forEach((k) => {
    const v = options.inputs[k];
    if (k !== 'advanced' && v !== null && v !== undefined && String(v) !== '') args.push('-f', `${k}=${v}`);
  });
  args.push('-f', `advanced=${JSON.stringify({ ...options.advanced, attempt: 2 })}`);
  return args;
}

function workflowFile(env: NodeJS.ProcessEnv): string {
  const m = (env.GITHUB_WORKFLOW_REF ?? '').match(/\/([^/@]+\.ya?ml)@/);
  return m ? m[1] : 'update-data.yml';
}

async function runnerIp(): Promise<string> {
  try {
    const r = await fetch('https://checkip.amazonaws.com', { signal: AbortSignal.timeout(5000) });
    return r.ok ? (await r.text()).trim() : `unknown (HTTP ${r.status})`;
  } catch (e) { return `unknown (${e instanceof Error ? e.message : String(e)})`; }
}

type LastRun = { id: number; startedAt: Date } | null;

async function lastSuccessfulRun(env: NodeJS.ProcessEnv): Promise<LastRun> {
  const api = env.GITHUB_API_URL || 'https://api.github.com';
  const branch = env.GITHUB_REF_NAME ? `&branch=${encodeURIComponent(env.GITHUB_REF_NAME)}` : '';
  const url = `${api}/repos/${env.GITHUB_REPOSITORY}/actions/workflows/${workflowFile(env)}/runs?status=success&per_page=1&exclude_pull_requests=true${branch}`;
  const r = await fetch(url, { headers: { Authorization: `Bearer ${env.GH_TOKEN || env.GITHUB_TOKEN || ''}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status} from the runs API`);
  const run = (await r.json()).workflow_runs?.[0];
  return run ? { id: run.id, startedAt: new Date(run.run_started_at || run.created_at) } : null;
}

function output(env: NodeJS.ProcessEnv, line: string): void {
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `${line}\n`);
}

export async function guard(env: NodeJS.ProcessEnv = process.env, now = new Date(), last: (env: NodeJS.ProcessEnv) => Promise<LastRun> = lastSuccessfulRun): Promise<boolean> {
  const slot = slotOf(now);
  const decision = guardDecision(env.GITHUB_EVENT_NAME ?? '', runOptions(env.DISPATCH_INPUTS));
  let run = true;
  if (!decision.check) console.log(`slot ${slot.label}: ${decision.why}`);
  else {
    try {
      const prev = await last(env);
      if (prev && served(prev.startedAt, now)) { run = false; console.log(`slot ${slot.label}: slot already served by run ${prev.id} (started ${prev.startedAt.toISOString()}), ${decision.why} ends here`); }
      else console.log(`slot ${slot.label}: not served yet${prev ? ` (last successful run ${prev.id} started ${prev.startedAt.toISOString()})` : ''}, ${decision.why} runs`);
    } catch (e) {
      console.log(`slot ${slot.label}: cannot read the last successful run (${e instanceof Error ? e.message : String(e)}), ${decision.why} runs`);
    }
  }
  output(env, `run=${run}`);
  return run;
}

export async function retry(logFile: string, env: NodeJS.ProcessEnv = process.env, dispatch: (args: string[]) => number = ghRun): Promise<boolean> {
  const options = runOptions(env.DISPATCH_INPUTS);
  const log = logFile && existsSync(logFile) ? readFileSync(logFile, 'utf8') : '';
  const counts = doneCounts(log);
  const seen = counts ? `${counts.failed} of ${counts.funds} funds failed` : 'no [ done ] line in the updater log';
  if (options.attempt > 1) { console.log(`retry: attempt ${options.attempt} on runner ip ${await runnerIp()} (${seen}), never retried again`); return false; }
  const why = allFailed(log) ? `every fund failed (${seen})` : options.retryTest ? `retry_test set (${seen})` : '';
  if (!why) { console.log(`retry: not needed, ${seen}`); return false; }
  const args = retryArgs(workflowFile(env), env.GITHUB_REF_NAME || 'main', options);
  console.log(`retry: ${why} on runner ip ${await runnerIp()}: dispatching attempt 2 on a fresh runner`);
  const status = dispatch(args);
  if (status !== 0) { console.error(`retry: gh workflow run failed (exit ${status})`); process.exitCode = 1; return false; }
  console.log('retry: attempt 2 dispatched');
  return true;
}

function ghRun(args: string[]): number {
  const r = spawnSync('gh', args, { stdio: 'inherit' });
  return r.status ?? 1;
}

async function main(): Promise<void> {
  const [cmd, arg] = process.argv.slice(2);
  if (cmd === 'guard') await guard();
  else if (cmd === 'retry') await retry(arg ?? '');
  else if (cmd === 'slot') { const s = slotOf(arg ? new Date(arg) : new Date()); console.log(`${s.label} (since ${Math.floor((s.start % 1440) / 60)}:${String(s.start % 60).padStart(2, '0')} New York)`); }
  else { console.error('usage: bun ./scripts/slot-guard.ts guard | retry <log> | slot [ISO time]'); process.exitCode = 2; }
}

if (require.main === module) main().catch((err: unknown) => { console.error(`slot-guard: ${err instanceof Error ? err.message : String(err)}`); process.exitCode = 1; });
