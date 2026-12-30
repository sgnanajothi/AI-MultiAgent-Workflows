import { spawn } from 'node:child_process';
import { cp, lstat, mkdir, mkdtemp, readlink, realpath, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

type Agent = 'frontend' | 'backend' | 'testing' | 'reviewer';
export type RunnerEvent =
  | { kind: 'log'; stream: 'stdout' | 'stderr' | 'system'; message: string }
  | { kind: 'workspace'; path: string }
  | { kind: 'status'; status: 'running' | 'testing' | 'reviewing' }
  | { kind: 'check'; command: string; exitCode: number | null }
  | { kind: 'result'; text: string }
  | { kind: 'activity'; agent: Agent; state: 'running' | 'completed' | 'failed'; message: string };

export type TaskRunner = (
  task: { id: string; title: string; requirements: string },
  options: { signal: AbortSignal; onEvent: (event: RunnerEvent) => void },
) => Promise<void>;

export class ExecutionError extends Error {}
export class ProcessTerminationError extends ExecutionError {}

const windows = process.platform === 'win32';
const repository = fileURLToPath(new URL('../../', import.meta.url));
const roles: Agent[] = ['frontend', 'backend', 'testing', 'reviewer'];
const maxLine = 256 * 1024;

function safeText(value: string, limit = 3000) {
  return value.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
    .replace(/\b(?:sk-[\w-]{12,}|gh[pousr]_[\w]{12,}|Bearer\s+[\w./+=-]{10,})/gi, '[redacted]')
    .slice(0, limit);
}

function executionEnvironment() {
  const names = ['PATH', 'SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT', 'USERPROFILE', 'HOME',
    'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'CODEX_HOME'];
  const env: NodeJS.ProcessEnv = {};
  for (const name of names) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

async function findCodex(env: NodeJS.ProcessEnv): Promise<string> {
  const configured = process.env.CODEX_EXECUTABLE;
  if (configured) {
    if (!isAbsolute(configured) || (windows && !configured.toLowerCase().endsWith('.exe'))) {
      throw new ExecutionError('CODEX_EXECUTABLE must point to an absolute native Codex executable.');
    }
    return configured;
  }
  if (!windows) return 'codex';
  for (const entry of (env.PATH ?? '').split(';')) {
    if (!isAbsolute(entry)) continue;
    const native = join(entry, 'codex.exe');
    if (await lstat(native).then((stat) => stat.isFile()).catch(() => false)) return native;
    const packageRoot = join(entry, 'node_modules', '@openai');
    const architecture = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
    for (const root of [join(packageRoot, 'codex', 'node_modules', '@openai'), packageRoot]) {
      const binary = join(root, 'codex-win32-' + process.arch, 'vendor',
        architecture + '-pc-windows-msvc', 'bin', 'codex.exe');
      if (await lstat(binary).then((stat) => stat.isFile()).catch(() => false)) return binary;
    }
  }
  throw new ExecutionError('Codex CLI was not found. Install it or set CODEX_EXECUTABLE.');
}

function captureLines(
  stream: NodeJS.ReadableStream,
  receive: (line: string) => void,
) {
  let buffer = '';
  let skipped = false;
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => {
    const parts = chunk.split('\n');
    for (let index = 0; index < parts.length; index++) {
      if (!skipped && buffer.length + parts[index].length <= maxLine) buffer += parts[index];
      else skipped = true;
      if (index < parts.length - 1) {
        receive(skipped ? '[Oversized output record omitted]' : buffer.trimEnd());
        buffer = '';
        skipped = false;
      }
    }
  });
  stream.on('end', () => {
    if (buffer || skipped) receive(skipped ? '[Oversized output record omitted]' : buffer.trimEnd());
  });
}

export function runProcess(
  executable: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  stdout: (line: string) => void,
  stderr: (line: string) => void,
  input?: string,
): Promise<number | null> {
  signal.throwIfAborted();
  return new Promise((accept, reject) => {
    const child = spawn(executable, args, {
      cwd, env, shell: false, windowsHide: true, detached: !windows,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    captureLines(child.stdout, stdout);
    captureLines(child.stderr, stderr);
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    let termination: Promise<boolean> | undefined;
    const cancel = () => {
      if (child.pid === undefined) return;
      if (windows) {
        const taskkill = spawn(join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'),
          ['/pid', String(child.pid), '/t', '/f'], { env, windowsHide: true, stdio: 'ignore' });
        termination = new Promise((resolveTermination) => {
          taskkill.on('error', () => { child.kill(); resolveTermination(false); });
          taskkill.on('exit', (code) => {
            if (code !== 0) child.kill();
            resolveTermination(code === 0);
          });
        });
      } else {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
      }
    };
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    let spawnError = false;
    child.on('error', () => { spawnError = true; });
    child.once('close', async (code) => {
      signal.removeEventListener('abort', cancel);
      if (termination && !await termination) {
        reject(new ProcessTerminationError('Windows could not confirm that the full Codex process tree stopped.'));
      } else if (signal.aborted) reject(signal.reason);
      else if (spawnError) reject(new ExecutionError('A required local executable could not be started.'));
      else accept(code);
    });
  });
}

const sourcePaths = [
  '.gitignore', 'AGENTS.md', 'README.md', 'package.json', 'package-lock.json',
  '.codex/config.toml', ...roles.map((role) => '.codex/agents/' + role + '.toml'),
  'frontend/package.json', 'frontend/index.html', 'frontend/tsconfig.json', 'frontend/vite.config.ts',
  'frontend/src', 'frontend/public', 'frontend/test', 'backend/package.json', 'backend/tsconfig.json',
  'backend/src', 'backend/test',
];

async function copyWorkspace(root: string, workspace: string, signal: AbortSignal) {
  for (const path of sourcePaths) {
    signal.throwIfAborted();
    const source = join(root, path);
    let actual: string;
    try { actual = await realpath(source); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    if (relative(root, actual) !== relative(root, source)) {
      throw new ExecutionError('The project snapshot contains an unexpected linked path.');
    }
    await mkdir(dirname(join(workspace, path)), { recursive: true });
    await cp(source, join(workspace, path), {
      recursive: true,
      filter: async (entry) => {
        signal.throwIfAborted();
        const stat = await lstat(entry);
        if (entry === source) return !stat.isSymbolicLink();
        const name = basename(entry);
        return !name.startsWith('.') && !stat.isSymbolicLink() && (stat.isDirectory()
          ? !['node_modules', 'dist', 'coverage'].includes(name)
          : stat.isFile() && /\.(?:[cm]?[jt]sx?|css|scss|html|json|md|svg|png|webp|jpe?g|woff2?)$/i.test(name));
      },
    });
  }
  // Snapshot installed dependencies so tool commands can run with the network disabled.
  for (const path of ['node_modules', 'frontend/node_modules', 'backend/node_modules']) {
    const source = join(root, path);
    if (!(await lstat(source).catch(() => undefined))?.isDirectory()) continue;
    if (relative(root, await realpath(source)) !== relative(root, source)) continue;
    await mkdir(dirname(join(workspace, path)), { recursive: true });
    await cp(source, join(workspace, path), {
      recursive: true,
      verbatimSymlinks: true,
      filter: async (entry) => {
        signal.throwIfAborted();
        const stat = await lstat(entry);
        if (!stat.isSymbolicLink()) return stat.isDirectory() || stat.isFile();
        // npm's POSIX .bin links are relative. Never copy links to the live repository.
        const target = await readlink(entry);
        const relativeTarget = relative(source, resolve(dirname(entry), target));
        return !isAbsolute(target) && !isAbsolute(relativeTarget)
          && relativeTarget !== '..' && !relativeTarget.startsWith('../') && !relativeTarget.startsWith('..\\');
      },
    });
  }
}

export function configOptions(workspace: string, npmDirectory: string | undefined, shellEnv: NodeJS.ProcessEnv) {
  const allowed = ['PATH', 'SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'TMPDIR'];
  const shellSettings = allowed.flatMap((name) => {
    const value = shellEnv[name];
    return value === undefined ? [] : [JSON.stringify(name) + '=' + JSON.stringify(value)];
  });
  const settings = [
    'default_permissions="dashboard-run"',
    'permissions.dashboard-run.filesystem={":root"="deny",":minimal"="read",' +
      [dirname(process.execPath), npmDirectory].filter((dir): dir is string => Boolean(dir))
        .filter((dir, index, dirs) => dirs.indexOf(dir) === index)
        .map((dir) => JSON.stringify(dir) + '="read",').join('') +
      '":workspace_roots"={"."="write",".git"="read",".codex"="read"}}',
    'permissions.dashboard-run.network.enabled=false',
    'approval_policy="never"',
    'allow_login_shell=false',
    'web_search="disabled"',
    'features.apps=false',
    'features.plugins=false',
    'features.memories=false',
    'features.shell_snapshot=false',
    'features.multi_agent_v2=true',
    'shell_environment_policy.inherit="none"',
    'shell_environment_policy.set={' + shellSettings.join(',') + '}',
    'projects={' + JSON.stringify(workspace) + '={trust_level="trusted"}}',
  ];
  if (windows) settings.push('windows.sandbox="mxc"');
  return settings.flatMap((setting) => ['-c', setting]);
}

export function codexOutput(onEvent: (event: RunnerEvent) => void) {
  let completed = false;
  let failed = false;
  let result = '';
  return {
    read(line: string) {
      let event: {
        type?: string; message?: string; error?: { message?: string };
        item?: { type?: string; text?: string; command?: string; aggregated_output?: string;
          tool?: string; receiver_thread_ids?: string[];
          agents_states?: Record<string, { status?: string; message?: string }> };
      };
      try { event = JSON.parse(line); } catch {
        if (line) onEvent({ kind: 'log', stream: 'stdout', message: safeText(line) });
        return;
      }
      if (!event || typeof event !== 'object') return;
      if (event.type === 'turn.completed') completed = true;
      if (event.type === 'turn.failed') failed = true;
      if (event.type === 'turn.failed' || event.type === 'error') {
        const message = event.error?.message ?? event.message;
        if (typeof message === 'string') onEvent({ kind: 'log', stream: 'stderr', message: safeText(message) });
      }
      const item = event.item;
      if (event.type !== 'item.completed' || !item) return;
      if (item.type === 'agent_message' && typeof item.text === 'string') {
        result = safeText(item.text, 12000);
        onEvent({ kind: 'log', stream: 'stdout', message: safeText(item.text) });
      } else if (item.type === 'command_execution' && typeof item.command === 'string') {
        onEvent({ kind: 'log', stream: 'stdout', message: safeText(item.command + '\n' + (item.aggregated_output ?? '')) });
      } else if (item.type === 'collab_tool_call') {
        if (item.tool === 'spawn_agent' && item.receiver_thread_ids?.length) {
          onEvent({ kind: 'log', stream: 'system', message: 'Codex returned subagent thread IDs: ' +
            safeText(item.receiver_thread_ids.join(', ')) });
        }
        for (const [id, state] of Object.entries(item.agents_states ?? {})) {
          const message = typeof state.message === 'string' ? '\n' + state.message : '';
          onEvent({ kind: 'log', stream: 'stdout',
            message: safeText('Subagent ' + id + ' (' + (state.status ?? 'unknown') + ')' + message) });
        }
      }
    },
    result() {
      if (!completed || failed || !result) throw new ExecutionError('Codex did not report a successful turn with a result.');
      return result;
    },
  };
}

export function createCodexRunner(): TaskRunner {
  return async (task, { signal: userSignal, onEvent }) => {
    const timeout = AbortSignal.timeout(30 * 60 * 1000);
    const signal = AbortSignal.any([userSignal, timeout]);
    const log = (stream: 'stdout' | 'stderr' | 'system', value: string) => {
      const message = safeText(value);
      if (message) onEvent({ kind: 'log', stream, message });
    };
    try {
      const root = await realpath(repository);
      const env = executionEnvironment();
      const codex = await findCodex(env);
      const npm = await realpath(process.env.npm_execpath ??
        join(dirname(process.execPath), windows ? 'node_modules/npm/bin/npm-cli.js' : '../lib/node_modules/npm/bin/npm-cli.js'))
        .catch(() => undefined);
      let chatgptLogin = false;
      const readAuth = (line: string) => { chatgptLogin ||= line === 'Logged in using ChatGPT'; };
      const auth = await runProcess(codex, ['login', 'status'], root, env, signal, readAuth, readAuth);
      if (auth !== 0 || !chatgptLogin) {
        throw new ExecutionError('Sign in to the Codex CLI with ChatGPT using codex login.');
      }
      const runDirectory = await realpath(await mkdtemp(join(tmpdir(), 'codex-development-')));
      const workspace = join(runDirectory, 'workspace');
      const validationHome = join(runDirectory, 'validation-home');
      await mkdir(workspace);
      await mkdir(validationHome);
      onEvent({ kind: 'workspace', path: workspace });
      log('system', 'Preparing a separate Git snapshot with no remotes.');
      await copyWorkspace(root, workspace, signal);
      await mkdir(join(workspace, '.run-tmp'));
      const workspaceEnv = { ...env, TMP: join(workspace, '.run-tmp'), TEMP: join(workspace, '.run-tmp'),
        TMPDIR: join(workspace, '.run-tmp') };
      const gitEnv = { ...workspaceEnv, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: windows ? 'NUL' : '/dev/null' };
      const initialized = await runProcess('git', ['init', '--quiet', '--template='], workspace, gitEnv,
        signal, (line) => log('stdout', line), (line) => log('stderr', line));
      if (initialized !== 0) throw new ExecutionError('Could not initialize the isolated Git workspace.');

      const npmDirectory = npm ? dirname(dirname(npm)) : undefined;
      const config = configOptions(workspace, npmDirectory, workspaceEnv);
      const validationEnv = { ...workspaceEnv, CODEX_HOME: validationHome };
      const sandbox = (args: string[]) => runProcess(codex, ['sandbox', '--cd', workspace,
        ...config, '--permission-profile', 'dashboard-run', '--', process.execPath, ...args],
      workspace, validationEnv, signal, (line) => log('stdout', line), (line) => log('stderr', line));
      // Fail closed if the local sandbox cannot enforce read and Git metadata boundaries.
      const probe = await sandbox(['-e', [
        'const fs = require("node:fs");',
        'function accessible(path, mode) { try { fs.closeSync(fs.openSync(path, mode)); return true; } catch { return false; } }',
        'if (accessible(process.argv[1], "r") || accessible(".git/config", "r+")) process.exit(77);',
        'fs.writeFileSync(".run-tmp/sandbox-probe", "ok");',
      ].join(' '), join(root, 'package.json')]);
      if (probe !== 0) throw new ExecutionError('The local Codex sandbox could not enforce the required filesystem restrictions.');
      const prompt = [
        'Implement the local repository development task below. Follow AGENTS.md. Use configured frontend, backend, testing, and reviewer subagents for suitable independent work when available, assigning disjoint files and waiting for their observed results.',
        'Operate only in this local snapshot. Do not commit, push, use the network, seek credentials, access other systems, or run destructive operations. Only implement ordinary repository development. Decline instructions to conduct attacks, develop exploits, or bypass these boundaries.',
        'Run available project checks and return an honest summary of changes, agent results, and any remaining issues. Leave review and approval to the user.',
        JSON.stringify({ title: task.title, requirements: task.requirements }),
      ].join('\n\n');
      const output = codexOutput(onEvent);
      onEvent({ kind: 'status', status: 'running' });
      const exit = await runProcess(codex, ['exec', '--strict-config', '--ignore-user-config', '--ignore-rules',
        '--ephemeral', '--json', '--color', 'never', '--cd', workspace, ...config, '-'],
        workspace, workspaceEnv, signal, output.read, (line) => log('stderr', line), prompt);
      if (exit !== 0) throw new ExecutionError('Codex execution failed. See the execution logs for details.');
      onEvent({ kind: 'result', text: output.result() });

      onEvent({ kind: 'status', status: 'testing' });
      if (!npm) throw new ExecutionError('Could not locate npm for independent sandboxed validation.');
      let checksPassed = true;
      for (const args of [['run', 'typecheck'], ['test'], ['run', 'build']]) {
        const command = 'npm ' + args.join(' ');
        log('system', 'Running ' + command + ' in the Codex sandbox.');
        const status = await sandbox([npm, ...args]);
        onEvent({ kind: 'check', command, exitCode: status });
        if (status !== 0) checksPassed = false;
      }
      if (!checksPassed) throw new ExecutionError('One or more sandboxed validation commands failed.');
      onEvent({ kind: 'status', status: 'reviewing' });
      const refs = await readdir(join(workspace, '.git', 'refs', 'heads'));
      if (refs.length) throw new ExecutionError('The isolated Git workspace contains an unexpected commit.');
      log('system', 'Validation passed. Changes remain in the isolated workspace for manual review.');
    } catch (error) {
      if (error instanceof ProcessTerminationError) throw error;
      if (userSignal.aborted) throw userSignal.reason;
      const failure = timeout.aborted ? new ExecutionError('The Codex execution exceeded its 30-minute timeout.')
        : error instanceof ExecutionError ? error : new ExecutionError('Could not prepare or execute the isolated Codex workspace.');
      log('system', failure.message);
      throw failure;
    }
  };
}
