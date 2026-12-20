import { describe, expect, it } from 'vitest';
import { readHook } from '../../src/extension/claude/payload';
import { decide } from '../../src/extension/filter';
import { DEFAULT_PREFS } from '../../src/extension/prefs';
import { Turns } from '../../src/extension/turns';

/** Claude Code's clock and hooks, in seconds. */
function claudeTurns() {
  let now = 0;
  const turns = new Turns(() => now * 1000);
  const at = (seconds: number, hook: Parameters<Turns['event']>[1]) => {
    now = seconds;
    return turns.event('claude', hook);
  };
  return {
    user: (seconds: number, session = 'a') => at(seconds, { kind: 'prompt', session }),
    goesOn: (seconds: number, session = 'a') =>
      at(seconds, { kind: 'prompt', session, continues: true }),
    stop: (seconds: number, session = 'a') =>
      at(seconds, { kind: 'stop', session, cwd: undefined, reply: undefined })?.durationMs,
  };
}

describe('Turns', () => {
  it('times a turn from its prompt, per session, and names the folder', () => {
    let now = 1_000;
    const turns = new Turns(() => now);
    expect(turns.event('codex', { kind: 'prompt', session: 'a' })).toBeUndefined();
    now = 61_000;
    expect(
      turns.event('codex', { kind: 'stop', session: 'a', cwd: '/home/me/shop', reply: 'Done.' }),
    ).toEqual({
      kind: 'codex',
      state: 'finished',
      durationMs: 60_000,
      folder: 'shop',
      reply: 'Done.',
      detail: undefined,
    });
    // The turn is over: another stop has no start to measure from.
    expect(
      turns.event('codex', { kind: 'stop', session: 'a', cwd: undefined, reply: undefined }),
    ).toMatchObject({ durationMs: undefined, folder: undefined });
  });

  it('keeps timing from the message of the user when a subagent reports in the turn', () => {
    const { user, goesOn, stop } = claudeTurns();
    user(0);
    expect(goesOn(400)).toBeUndefined();
    goesOn(500);
    expect(stop(510)).toBe(510_000);
  });

  it('starts again at a message of the user, also when the last turn never ended', () => {
    const { user, goesOn, stop } = claudeTurns();
    user(0);
    goesOn(30);
    // Stopped with Esc: no Stop came.
    user(1000);
    expect(stop(1090)).toBe(90_000);
  });

  it('times a turn that a subagent starts after the last one ended', () => {
    const { user, goesOn, stop } = claudeTurns();
    user(0);
    expect(stop(100)).toBe(100_000);
    goesOn(200);
    goesOn(250);
    expect(stop(270)).toBe(70_000);
  });

  it('keeps sessions apart', () => {
    const { user, goesOn, stop } = claudeTurns();
    user(0, 'a');
    user(100, 'b');
    goesOn(150, 'a');
    goesOn(160, 'c');
    expect(stop(200, 'b')).toBe(100_000);
    expect(stop(300, 'a')).toBe(300_000);
    expect(stop(310, 'c')).toBe(150_000);
  });

  it('passes on what the agent waits for', () => {
    const turns = new Turns(() => 0);
    expect(
      turns.event('claude', {
        kind: 'needs',
        session: 'a',
        cwd: '/work/app',
        need: 'approval',
        message: 'Run the tests',
      }),
    ).toMatchObject({ kind: 'claude', state: 'approval', folder: 'app', detail: 'Run the tests' });
  });
});

// The hooks of an open Claude Code session in which a subagent wrote back and then finished, in
// the order and shape Claude Code 2.1.353 sent them, stretched to minutes.
describe('a Claude Code turn with a subagent, from hook to decision', () => {
  it('stays quiet while the subagent runs, then notifies with the time of the whole turn', () => {
    let now = 0;
    const turns = new Turns(() => now);
    const prefs = { ...DEFAULT_PREFS, minimumSeconds: 60 };
    const post = (minutes: number, hook_event_name: string, fields: object) => {
      now = minutes * 60_000;
      const hook = readHook({ session_id: 's1', cwd: '/work/app', hook_event_name, ...fields });
      const event = hook && turns.event('claude', hook);
      return (
        event && {
          minutes: (event.durationMs as number) / 60_000,
          decision: decide(event, prefs, { focused: false, active: false }, false),
        }
      );
    };
    const prompt = (minutes: number, text: string) =>
      post(minutes, 'UserPromptSubmit', { prompt: text });
    const stop = (minutes: number, background_tasks: object[]) =>
      post(minutes, 'Stop', { background_tasks });

    expect(prompt(1, 'Review the module')).toBeUndefined();
    expect(stop(4.6, [{ id: 'a1', type: 'subagent', status: 'running' }])).toBeUndefined();
    expect(prompt(6.7, '<agent-message from="a1">\nDone.\n</agent-message>')).toBeUndefined();
    expect(stop(7, [])).toEqual({ minutes: 6, decision: 'send' });
    // The result of the subagent comes after that turn ended: a short turn of its own.
    expect(
      prompt(7, '<task-notification>\n<task-id>a1</task-id>\n</task-notification>'),
    ).toBeUndefined();
    expect(stop(7.5, [])).toEqual({ minutes: 0.5, decision: 'short' });
  });
});
