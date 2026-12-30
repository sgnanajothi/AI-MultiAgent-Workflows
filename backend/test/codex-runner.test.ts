import { describe, expect, it } from 'vitest';
import { codexOutput, runProcess, type RunnerEvent } from '../src/codex-runner.js';

describe('Codex subprocess adapter', () => {
  it('sends requirements on stdin and reads JSONL and stderr from an actual child', async () => {
    const events: RunnerEvent[] = [];
    const stderr: string[] = [];
    const output = codexOutput((event) => events.push(event));
    const requirements = 'literal input && $env:WRONG';
    const code = await runProcess(process.execPath, ['-e', [
      'process.stdin.setEncoding("utf8");',
      'let input=""; process.stdin.on("data", chunk => input+=chunk);',
      'process.stdin.on("end", () => {',
      'console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:input}}));',
      'console.log(JSON.stringify({type:"item.completed",item:{type:"collab_tool_call",tool:"wait",agents_states:{"worker-1":{status:"completed",message:"Reviewed."}}}}));',
      'console.log(JSON.stringify({type:"turn.completed"}));',
      'process.stderr.write("diagnostic without a newline");',
      '});',
    ].join(' ')], process.cwd(), process.env, new AbortController().signal, output.read,
    (line) => stderr.push(line), requirements);

    expect(code).toBe(0);
    expect(output.result()).toBe(requirements);
    expect(events).toContainEqual({
      kind: 'log', stream: 'stdout', message: 'Subagent worker-1 (completed)\nReviewed.',
    });
    expect(stderr).toEqual(['diagnostic without a newline']);
  });

  it('rejects a partial or failed Codex turn', () => {
    const output = codexOutput(() => {});
    output.read('{"type":"item.completed","item":{"type":"agent_message","text":"Partial result"}}');
    output.read('{"type":"turn.failed"}');
    expect(() => output.result()).toThrow('successful turn');
  });

  it('redacts common credentials from displayed messages', () => {
    const events: RunnerEvent[] = [];
    const output = codexOutput((event) => events.push(event));
    output.read('{"type":"item.completed","item":{"type":"agent_message","text":"Bearer synthetic.credentials.123"}}');
    output.read('{"type":"turn.completed"}');
    expect(output.result()).toBe('[redacted]');
    expect(events).toEqual([{ kind: 'log', stream: 'stdout', message: '[redacted]' }]);
  });

  it('does not start a subprocess when the run is already cancelled', async () => {
    const reason = new Error('Cancelled');
    const signal = AbortSignal.abort(reason);
    expect(() => runProcess('missing-executable', [], process.cwd(), process.env, signal,
      () => {}, () => {})).toThrow(reason);
  });
});
