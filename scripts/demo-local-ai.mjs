// RI-DEMO-001 local AI demo launcher: `npm run demo:local-ai`.
// Starts a disposable loopback PostgreSQL, the backend in Development with the Ollama knowledge
// provider, synthetic demo records and the frontend in connected Development mode. Everything is
// stopped and deleted on exit (Ctrl+C or q). Synthetic data only; the developer's own databases
// and PostgreSQL services are never touched. Not part of CI.
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { access, mkdir, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const frontend = fileURLToPath(new URL('../', import.meta.url));
const backend = resolve(
  process.env.RADINTEL_BACKEND_ROOT ||
    fileURLToPath(new URL('../../RadIntel-AI/', import.meta.url)),
);
const model = process.env.RADINTEL_DEMO_OLLAMA_MODEL || 'qwen3:1.7b';
const ollama = 'http://127.0.0.1:11434';
const appPort = 5173;
const artifacts = join(backend, '.artifacts', 'demo', randomUUID());
const pgData = join(artifacts, 'postgres');
const database = 'radintel_test_' + randomUUID().replaceAll('-', '');
const windows = process.platform === 'win32';
const pgBin =
  process.env.RADINTEL_PG_BIN || (windows ? 'C:\\Program Files\\PostgreSQL\\17\\bin' : '');
const exe = (name) => join(pgBin, name + (windows ? '.exe' : ''));
const databaseTool = join(
  backend,
  'tools',
  'RadIntel.TestDatabase',
  'bin',
  'Release',
  'net9.0',
  'RadIntel.TestDatabase.dll',
);
const delay = (ms) => new Promise((done) => setTimeout(done, ms));

// Every process this launcher starts, from spawn until it exits (R1: nothing is left untracked).
const children = new Set();
// Generated secrets, masked in any diagnostic text that reaches the terminal.
const secrets = [];
let api, app;
let artifactsCreated = false;
// Start-up file operations in flight (R6): shutdown waits for them, and none starts afterwards.
const pendingFs = new Set();
let clusterMayRun = false;
let shutdown = null;

const redact = (text) =>
  secrets.reduce((value, secret) => value.split(secret).join('***'), String(text));

function launch(command, args, cwd, env, shell = false) {
  if (shutdown) throw new Error('The demo is stopping; no new process is started.');
  const child = spawn(command, args, {
    cwd,
    env,
    windowsHide: true,
    shell,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const keep = (data) => (output = (output + data).slice(-18000));
  child.stdout.on('data', keep);
  child.stderr.on('data', keep);
  children.add(child);
  child.done = new Promise((done) => {
    child.once('error', (error) => {
      output += error.message;
      children.delete(child);
      done(-1);
    });
    child.once('exit', (code) => {
      children.delete(child);
      done(code ?? -1);
    });
  });
  child.output = () => redact(output);
  return child;
}
// Runs a start-up file operation that shutdown must wait for; refused once shutdown has begun so
// start-up can never recreate the temporary folder after cleanup.
function fsStep(action) {
  if (shutdown) return Promise.reject(new Error('The demo is stopping.'));
  const pending = action();
  pendingFs.add(pending);
  pending.then(
    () => pendingFs.delete(pending),
    () => pendingFs.delete(pending),
  );
  return pending;
}
async function run(command, args, cwd, env = process.env) {
  const child = launch(command, args, cwd, env);
  const code = await child.done;
  if (code !== 0) throw new Error(`${command} failed (${code}).\n${child.output()}`);
}
// Exit code of a short helper command that is not tracked as a demo process (cleanup only).
function helper(command, args) {
  return new Promise((done) => {
    const child = spawn(command, args, { windowsHide: true, stdio: 'ignore' });
    child.once('error', () => done(-1));
    child.once('exit', (code) => done(code ?? -1));
  });
}
async function freePort() {
  const server = createServer();
  await new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', done);
  });
  const value = server.address().port;
  await new Promise((done) => server.close(done));
  return value;
}
async function portFree(value) {
  const server = createServer();
  const ok = await new Promise((done) => {
    server.once('error', () => done(false));
    server.listen(value, '127.0.0.1', () => done(true));
  });
  if (ok) await new Promise((done) => server.close(done));
  return ok;
}
// Stops a child and its process tree; true once it has exited.
async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return true;
  if (windows && child.pid) await helper('taskkill', ['/pid', String(child.pid), '/t', '/f']);
  else child.kill();
  const exited = await Promise.race([child.done.then(() => true), delay(15000).then(() => false)]);
  return exited;
}
async function waitFor(url, child, what) {
  for (let attempt = 0; attempt < 240; attempt++) {
    if (shutdown) throw new Error('The demo is stopping.');
    if (child.exitCode !== null) throw new Error(`${what} exited.\n${child.output()}`);
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* Starting. */
    }
    await delay(250);
  }
  throw new Error(`${what} did not become ready.\n${child.output()}`);
}

// Fails before anything starts when the local model is not available.
async function checkOllama() {
  let tags;
  try {
    tags = await (await fetch(ollama + '/api/tags')).json();
  } catch {
    throw new Error(
      `Ollama is not reachable at ${ollama}. Start the Ollama app (or run "ollama serve") and retry.`,
    );
  }
  const names = (tags.models || []).map((item) => item.name);
  if (!names.includes(model))
    throw new Error(
      `Ollama model "${model}" is not installed. Run "ollama pull ${model}", or set RADINTEL_DEMO_OLLAMA_MODEL to one of: ${names.join(', ') || 'none'}.`,
    );
}

// The whole cluster lives in the temporary folder, so stopping it and deleting the folder
// removes the demo database too. Returns the admin connection string.
async function startDatabase() {
  if (!pgBin) throw new Error('Set RADINTEL_PG_BIN to the PostgreSQL server binaries folder.');
  await access(exe('initdb')).catch(() => {
    throw new Error(`PostgreSQL binaries not found in ${pgBin}. Set RADINTEL_PG_BIN.`);
  });
  artifactsCreated = true;
  await fsStep(() => mkdir(artifacts, { recursive: true }));
  const password = randomBytes(24).toString('hex');
  secrets.push(password);
  const passwordFile = join(artifacts, 'initdb-password');
  await fsStep(() => writeFile(passwordFile, password + '\n', { mode: 0o600 }));
  try {
    await run(
      exe('initdb'),
      [
        '-D',
        pgData,
        '-U',
        'radintel_demo_admin',
        '--auth-host=scram-sha-256',
        '--auth-local=scram-sha-256',
        '--pwfile',
        passwordFile,
        '--encoding=UTF8',
        '--locale=C',
      ],
      backend,
    );
  } finally {
    // During shutdown this is refused; deleting the folder removes the file instead.
    await fsStep(() => unlink(passwordFile)).catch(() => undefined);
  }
  const pgPort = await freePort();
  // Set before pg_ctl starts: an interrupt during start-up must still stop the cluster.
  clusterMayRun = true;
  await run(
    exe('pg_ctl'),
    [
      'start',
      '-D',
      pgData,
      '-l',
      join(artifacts, 'postgres.log'),
      '-w',
      '-o',
      `-h 127.0.0.1 -p ${pgPort}`,
    ],
    backend,
  );
  const admin = `Host=127.0.0.1;Port=${pgPort};Database=postgres;Username=radintel_demo_admin;Password=${password};Pooling=false`;
  const env = { ...process.env, RADINTEL_TEST_POSTGRES_ADMIN: admin };
  await run(
    'dotnet',
    ['build', 'tools/RadIntel.TestDatabase/RadIntel.TestDatabase.csproj', '-c', 'Release'],
    backend,
    env,
  );
  await run('dotnet', [databaseTool, 'create', database], backend, env);
  return admin;
}

// Synthetic records through the API: two acquired studies and two published templates whose text
// gives the Q&A something to cite. Returns the facility.
async function seed(apiUrl, token, tenant, user) {
  const headers = {
    Authorization: 'Bearer ' + token,
    'X-RadIntel-User': user,
    'X-RadIntel-Tenant': tenant,
    'X-RadIntel-Mfa': 'true',
    'Content-Type': 'application/json',
  };
  const post = async (path, body) => {
    if (shutdown) throw new Error('The demo is stopping.');
    const response = await fetch(apiUrl + path, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`Synthetic setup call failed (${response.status}).`);
    return response.json();
  };
  const { facilityId } = await post('/api/v1/organizations/onboard', {
    organizationName: 'Synthetic Demo Organization',
    facilityName: 'Synthetic Demo Imaging Center',
    timeZone: 'Europe/Belgrade',
  });
  const root = `/api/v1/facilities/${facilityId}`;
  const templates = [
    {
      name: 'Synthetic CT chest report guide',
      modality: 'CT',
      bodyRegion: 'Chest',
      structure:
        'Examination\nClinical indication\nTechnique: state contrast use and slice thickness\nFindings: lungs, pleura, mediastinum, heart size, bones\nImpression: numbered, most important finding first\nSynthetic demonstration template. Not clinical guidance.',
    },
    {
      name: 'Synthetic MR brain report guide',
      modality: 'MR',
      bodyRegion: 'Brain',
      structure:
        'Examination\nClinical indication\nTechnique: list sequences and contrast\nFindings: parenchyma, ventricles, extra-axial spaces, vessels\nImpression: concise summary\nSynthetic demonstration template. Not clinical guidance.',
    },
  ];
  for (const template of templates) {
    const created = await post(`${root}/templates`, { ...template, language: 'en', version: 1 });
    await post(`${root}/templates/${created.id}/publish`, {
      expectedToken: created.concurrencyToken,
    });
  }
  const cases = [
    { name: 'Synthetic Demo Patient A', modality: 'CT', bodyRegion: 'Chest' },
    { name: 'Synthetic Demo Patient B', modality: 'MR', bodyRegion: 'Brain' },
  ];
  for (const item of cases) {
    const patient = await post(`${root}/patients`, {
      identifier: 'SYN-DEMO-' + randomUUID().slice(0, 8),
      identifierIssuer: 'SYNTHETIC',
      displayName: item.name,
      birthDate: null,
    });
    let order = await post(`${root}/imaging-orders`, {
      patientId: patient.id,
      modality: item.modality,
      bodyRegion: item.bodyRegion,
      referral: 'Synthetic demonstration case. No clinical information.',
      priority: 'Routine',
    });
    for (const status of ['CheckedIn', 'Acquired'])
      order = await post(`${root}/imaging-orders/${order.id}/transition`, {
        expectedToken: order.concurrencyToken,
        status,
        reason: 'Synthetic acquisition',
      });
  }
  return facilityId;
}

// R2: only confirmed states count. pg_ctl status: 0 running, 3 not running, 4 no valid data
// directory (never created or already deleted); anything else (including -1 when pg_ctl cannot
// run) means the state is unknown.
async function clusterState() {
  const code = await helper(exe('pg_ctl'), ['status', '-D', pgData]);
  if (code === 0) return 'running';
  if (code === 3 || code === 4) return 'stopped';
  return `unknown (pg_ctl status exit ${code})`;
}
// R2: only ENOENT confirms that the folder is gone; any other error is a failed check.
async function folderState() {
  try {
    await stat(artifacts);
    return 'present';
  } catch (error) {
    return error?.code === 'ENOENT' ? 'absent' : `unknown (${error?.code || 'error'})`;
  }
}
async function settleFileOperations() {
  while (pendingFs.size > 0) await Promise.allSettled([...pendingFs]);
}

// One shutdown for every path (Ctrl+C, q, start-up failure, a crashed child); later calls and
// repeated signals share it. Resolves to the process exit code. R2: success is reported only when
// every owned process has exited, the cluster is confirmed stopped and the folder is gone.
function stopDemo(failed) {
  if (shutdown) return shutdown;
  shutdown = (async () => {
    const problems = [];
    const started = artifactsCreated || children.size > 0;
    if (started) console.log('\nStopping the local AI demo and deleting its temporary database...');
    // R6: let start-up file operations already in flight finish (no new ones can start).
    await settleFileOperations();
    // Stop every owned process (start-up commands, backend, frontend) and wait for each to exit.
    for (let round = 0; round < 3 && children.size > 0; round++)
      await Promise.all([...children].map((child) => stop(child)));
    if (children.size > 0) problems.push(`${children.size} demo process(es) did not exit`);
    if (clusterMayRun) {
      let state = await clusterState();
      if (state === 'running') {
        await helper(exe('pg_ctl'), ['stop', '-D', pgData, '-m', 'fast', '-w']);
        state = await clusterState();
      }
      if (state === 'running') problems.push('the temporary PostgreSQL instance is still running');
      else if (state !== 'stopped')
        problems.push(`the temporary PostgreSQL state could not be confirmed: ${state}`);
    }
    if (artifactsCreated && !problems.length) {
      await settleFileOperations();
      // Windows may hold file handles briefly after a process exits.
      let state = await folderState();
      for (let attempt = 0; attempt < 20 && state !== 'absent'; attempt++) {
        await rm(artifacts, { recursive: true, force: true }).catch(() => undefined);
        state = await folderState();
        if (state !== 'absent') await delay(500);
      }
      if (state === 'present') problems.push('the temporary folder could not be deleted');
      else if (state !== 'absent')
        problems.push(`the temporary folder's removal could not be confirmed: ${state}`);
    }
    if (problems.length) {
      console.error(
        `Cleanup is incomplete: ${problems.join('; ')}.\n` +
          `Temporary demo folder (synthetic data and a sign-in file): ${artifacts}\n` +
          `Stop its PostgreSQL with: "${exe('pg_ctl')}" stop -D "${pgData}" -m fast\n` +
          'then close any leftover dotnet or node demo processes and delete that folder.',
      );
      return 1;
    }
    if (started) console.log('Done. Nothing from this demo remains.');
    return failed ? 1 : 0;
  })();
  return shutdown;
}
function interrupt() {
  if (shutdown) console.log('Already stopping; please wait.');
  void stopDemo(false).then((code) => process.exit(code));
}
process.on('SIGINT', interrupt);
process.on('SIGTERM', interrupt);
process.on('SIGBREAK', interrupt);

try {
  await access(join(backend, 'RadIntel-AI.sln')).catch(() => {
    throw new Error(`Backend repository not found at ${backend}. Set RADINTEL_BACKEND_ROOT.`);
  });
  await checkOllama();
  if (!(await portFree(appPort)))
    throw new Error(`Port ${appPort} is in use. Close the other app and retry.`);
  console.log(`Ollama model ${model} found. Starting a temporary database (about a minute)...`);
  const admin = await startDatabase();
  console.log('Building and starting the backend in Development with the Ollama provider...');
  await run('dotnet', ['build', 'src/RadIntel.Api/RadIntel.Api.csproj', '-c', 'Release'], backend);
  const apiUrl = `http://127.0.0.1:${await freePort()}`;
  const token = randomBytes(32).toString('hex');
  secrets.push(token);
  const connection = admin.replace(/(^|;)Database=postgres(?=;|$)/i, `$1Database=${database}`);
  if (connection === admin) throw new Error('Refusing to start the API on the admin database.');
  api = launch(
    'dotnet',
    [join(backend, 'src', 'RadIntel.Api', 'bin', 'Release', 'net9.0', 'RadIntel.Api.dll')],
    join(backend, 'src', 'RadIntel.Api'),
    {
      ...process.env,
      ASPNETCORE_ENVIRONMENT: 'Development',
      ASPNETCORE_URLS: apiUrl,
      ConnectionStrings__DefaultConnection: connection,
      Authentication__Mode: 'Development',
      Authentication__DevelopmentToken: token,
      Authentication__AllowDevelopmentProvisioning: 'true',
      Authentication__AllowSimulatedMfa: 'true',
      AI__DraftProvider: 'Verbatim',
      AI__KnowledgeProvider: 'Ollama',
      AI__Ollama__Model: model,
    },
  );
  await waitFor(apiUrl + '/health/ready', api, 'The backend');
  const tenant = randomUUID();
  const user = 'demo-radiologist';
  await seed(apiUrl, token, tenant, user);
  console.log('Starting the frontend...');
  // One fixed command string: Windows needs a shell for npm, and Node deprecates shell + args.
  app = launch(
    `npm run dev -- --port ${appPort} --strictPort`,
    [],
    frontend,
    {
      ...process.env,
      VITE_DEMO_MODE: 'false',
      VITE_ENABLE_DEVELOPMENT_AUTH: 'true',
      RADINTEL_API_TARGET: apiUrl,
    },
    windows,
  );
  await waitFor(`http://127.0.0.1:${appPort}/`, app, 'The frontend');
  // Sign-in values stay in the temporary folder (deleted on exit), not in the terminal history.
  const connect = join(artifacts, 'sign-in.txt');
  await fsStep(() =>
    writeFile(
      connect,
      [
        'RadIntel local AI demo sign-in (synthetic, deleted when the demo stops)',
        `Access token: ${token}`,
        `Development user ID: ${user}`,
        `Organization UUID: ${tenant}`,
        'Tick "Simulate recent MFA for local workflow tests", then Connect to institution.',
        '',
      ].join('\n'),
      { mode: 0o600 },
    ),
  );
  // Supervise the running demo: if the backend or frontend stops on its own, stop everything.
  for (const [child, what] of [
    [api, 'The backend'],
    [app, 'The frontend'],
  ])
    void child.done.then(() => {
      if (shutdown) return;
      console.error(
        `\n${what} stopped unexpectedly.\n${child.output().split('\n').slice(-6).join('\n')}`,
      );
      void stopDemo(true).then((code) => process.exit(code));
    });
  console.log(`
Local AI demo is running (synthetic data, model ${model}).
  1. Open http://127.0.0.1:${appPort}/
  2. Sign in with the values in:
     ${connect}
  3. Open a study and use "Ask about approved templates". Answers take a few seconds on CPU.
To stop, press Ctrl+C or type q and press Enter; the temporary database and all demo data are deleted.`);
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (text) => {
    if (text.trim().toLowerCase() === 'q') interrupt();
  });
} catch (error) {
  // An interrupt during start-up makes the pending step fail; that is not a start-up error.
  if (!shutdown)
    console.error(
      '\nLocal AI demo could not start: ' +
        redact(error.message).split('\n').slice(0, 6).join('\n'),
    );
  process.exitCode = await stopDemo(true);
}
