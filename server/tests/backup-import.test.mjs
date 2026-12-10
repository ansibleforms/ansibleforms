// POST /api/v2/backup/import : a .tar.gz a backup's download gave, kept as a new backup. The same
// permission as every backup route (allowBackupOps) ; the archive refused as a whole at its first
// unsafe entry (an absolute path, '..', a link, a device), over the size limits (413), or when it
// is not a backup this application made (400) ; a new folder name, never an existing one.
//
// The real routes, middleware, controller and model run here, as in backup-download.test.mjs :
// pointing the mocked app.config's backupPath at a temporary folder is all it takes.
import { test, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import http from 'http';
import { promises as fs } from 'fs';
import path from 'path';
import os from 'os';
import zlib from 'zlib';
import jwt from 'jsonwebtoken';

// the audit entries the route writes, recorded instead of stored
const audits = [];
vi.mock('../src/models/audit.model.js', () => ({ default: { log: (entry) => audits.push(entry) } }));
// the model's database : never reached by an import, never a real connection
vi.mock('../src/models/db.model.js', () => ({ default: { do: async () => ({}) } }));
vi.mock('../src/lib/logger.js', () => ({
  default: { debug: vi.fn(), info: vi.fn(), notice: vi.fn(), warning: vi.fn(), error: vi.fn(), warn: vi.fn() }
}));

// db.config.js throws at import time unless these are present
process.env.DB_HOST ||= '127.0.0.1';
process.env.DB_PORT ||= '3306';
process.env.DB_USER ||= 'test';
process.env.DB_PASSWORD ||= 'test';

const FOLDER = '20261019212310';
let server;
let baseUrl;
let secret;
let tmpRoot;
let appConfig;
let BackupModel;
let defaultLimits;

beforeAll(async () => {
  process.env.ACCESS_TOKEN_SECRET = 'backup-import-test-secret';
  tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'af-backup-import-'));
  process.env.MANAGED_ENV_PATH = path.join(tmpRoot, '.env');
  appConfig = (await import('./__mocks__/app.config.js')).default;
  appConfig.configPath = path.join(tmpRoot, 'config.yaml');
  const express = (await import('express')).default;
  const passport = (await import('passport')).default;
  await import('../src/auth/auth_jwt.js');
  secret = (await import('../config/auth.config.js')).default.secret;
  BackupModel = (await import('../src/models/backup.model.js')).default;
  defaultLimits = { ...BackupModel.importLimits };
  const backupRoutes = (await import('../src/routes/v2/backup.routes.js')).default;

  const app = express();
  app.use(passport.initialize());
  app.use('/api/v2/backup', passport.authenticate('jwt', { session: false }), backupRoutes);
  server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}/api/v2/backup`;
});

afterAll(async () => {
  if (server) await new Promise((r) => server.close(r));
  await fs.rm(tmpRoot, { recursive: true, force: true });
});

// one backup folder, as doBackup leaves one
beforeEach(async () => {
  audits.length = 0;
  appConfig.backupPath = path.join(tmpRoot, 'backups');
  await fs.rm(appConfig.backupPath, { recursive: true, force: true });
  const dir = path.join(appConfig.backupPath, FOLDER);
  await fs.mkdir(path.join(dir, 'forms', 'sub'), { recursive: true });
  await fs.writeFile(path.join(dir, 'ansibleforms.sql'), '-- MySQL dump 10.13\nCREATE TABLE x();\n');
  await fs.writeFile(path.join(dir, 'config.yaml'), 'categories: []\n');
  await fs.writeFile(path.join(dir, 'meta.yaml'), 'description: before the upgrade\n');
  await fs.writeFile(path.join(dir, 'managed.env'), 'LOG_LEVEL=info\n', { mode: 0o600 });
  await fs.writeFile(path.join(dir, 'forms', 'sub', 'demo.yaml'), 'name: demo\n');
});

afterEach(() => {
  Object.assign(BackupModel.importLimits, defaultLimits);
});

const token = (options) =>
  jwt.sign({ access: true, user: { username: 'x', type: 'local', roles: ['default'], options } }, secret);
const operator = () => ({ Authorization: `Bearer ${token({ allowBackupOps: true })}` });

// ---------------------------------------------------------------------------
// a hand-made tar, so an archive can hold what a download never does
// ---------------------------------------------------------------------------
/**
 * One ustar entry : its 512-byte header and its content padded to 512 bytes.
 *
 * Args:
 *   name (string): The entry's path, as written.
 *   options (object): { type ('0' file, '1' hard link, '2' symlink, '3' char device, '5' dir),
 *     body (string|Buffer), linkname (string) }.
 *
 * Returns:
 *   Buffer: The entry.
 */
function tarEntry(name, { type = '0', body = '', linkname = '' } = {}) {
  const data = Buffer.from(body);
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, 'utf8');
  header.write(type === '5' ? '0000755\0' : '0000644\0', 100, 'ascii');
  header.write('0000000\0', 108, 'ascii');
  header.write('0000000\0', 116, 'ascii');
  header.write(data.length.toString(8).padStart(11, '0') + '\0', 124, 'ascii');
  header.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, '0') + '\0', 136, 'ascii');
  header.write('        ', 148, 'ascii');
  header.write(type, 156, 'ascii');
  header.write(linkname, 157, 100, 'utf8');
  header.write('ustar\0', 257, 'ascii');
  header.write('00', 263, 'ascii');
  let sum = 0;
  for (const b of header) sum += b;
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii');
  const pad = Buffer.alloc((512 - (data.length % 512)) % 512);
  return Buffer.concat([header, data, pad]);
}

// a gzipped tar of the entries, with its two end blocks
const tarGz = (...entries) => zlib.gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]));

// the files of a valid backup, under a folder name
const backupEntries = (top = FOLDER) => [
  tarEntry(`${top}/`, { type: '5' }),
  tarEntry(`${top}/ansibleforms.sql`, { body: '-- MariaDB dump 10.19\nCREATE TABLE y();\n' }),
  tarEntry(`${top}/meta.yaml`, { body: 'description: from elsewhere\n' }),
];

/**
 * Posts an archive to the import route.
 *
 * Args:
 *   bytes (Buffer): The archive.
 *   options (object): { description, headers }.
 *
 * Returns:
 *   Promise<Response>
 */
async function importArchive(bytes, { description, headers = operator() } = {}) {
  const form = new FormData();
  if (description !== undefined) form.append('description', description);
  form.append('file', new Blob([bytes], { type: 'application/gzip' }), 'backup.tar.gz');
  return fetch(`${baseUrl}/import`, { method: 'POST', headers, body: form });
}

// the backup folders, and nothing left of the imports' working folders
async function backupFolders() {
  return (await fs.readdir(appConfig.backupPath)).sort();
}

test('a downloaded backup imports as a new backup with the same files (a round trip)', async () => {
  const download = await fetch(`${baseUrl}/${FOLDER}/download`, { headers: operator() });
  expect(download.status).toBe(200);
  const bytes = Buffer.from(await download.arrayBuffer());

  const res = await importArchive(bytes, { description: 'from the other host' });
  expect(res.status).toBe(200);
  const body = await res.json();
  const folder = body.folder;
  expect(folder).toMatch(/^\d{14}$/);
  expect(folder).not.toBe(FOLDER);
  expect(body).toMatchObject({ valid: true, description: 'from the other host', source: FOLDER });

  // the new folder holds the same files ; the old one is untouched ; no working folder is left
  expect(await backupFolders()).toEqual([FOLDER, folder].sort());
  const dir = path.join(appConfig.backupPath, folder);
  expect((await fs.readdir(dir)).sort()).toEqual(['ansibleforms.sql', 'config.yaml', 'forms', 'managed.env', 'meta.yaml']);
  expect(await fs.readFile(path.join(dir, 'ansibleforms.sql'), 'utf8')).toMatch(/CREATE TABLE x/);
  expect(await fs.readFile(path.join(dir, 'forms', 'sub', 'demo.yaml'), 'utf8')).toBe('name: demo\n');
  expect((await fs.stat(path.join(dir, 'managed.env'))).mode & 0o777).toBe(0o600);
  expect(await fs.readFile(path.join(appConfig.backupPath, FOLDER, 'meta.yaml'), 'utf8')).toBe('description: before the upgrade\n');

  // the list shows it, and who brought it is in the audit log
  const list = await (await fetch(baseUrl, { headers: operator() })).json();
  expect(list.records.map((b) => b.folder)).toContain(folder);
  expect(audits).toEqual([
    expect.objectContaining({ action: 'backup.download' }),
    expect.objectContaining({ action: 'backup.import', targetType: 'backup', target: folder, detail: expect.objectContaining({ source: FOLDER }) }),
  ]);
});

test('without a description the archive keeps its own', async () => {
  const res = await importArchive(tarGz(...backupEntries()));
  expect(res.status).toBe(200);
  const { folder, description } = (await res.json());
  expect(description).toBe('from elsewhere');
  expect(await fs.readFile(path.join(appConfig.backupPath, folder, 'ansibleforms.sql'), 'utf8')).toMatch(/CREATE TABLE y/);
});

test('an import never overwrites a backup : the next free second is taken', async () => {
  const first = (await (await importArchive(tarGz(...backupEntries()))).json()).folder;
  const second = (await (await importArchive(tarGz(...backupEntries()))).json()).folder;
  expect(second).not.toBe(first);
  expect(await backupFolders()).toEqual([FOLDER, first, second].sort());
});

test('an archive with a path leaving the folder, or an absolute one, is refused as a whole', async () => {
  for (const bad of [`${FOLDER}/../escaped.txt`, `../${FOLDER}/x.txt`, `/${FOLDER}/abs.txt`, `${FOLDER}\\..\\win.txt`]) {
    const res = await importArchive(tarGz(...backupEntries(), tarEntry(bad, { body: 'x' })));
    expect(res.status, bad).toBe(400);
    expect((await res.json()).error).toMatch(/Not a backup archive/);
  }
  // nothing was written anywhere : not beside the backups, not in them
  expect(await backupFolders()).toEqual([FOLDER]);
  await expect(fs.stat(path.join(tmpRoot, 'escaped.txt'))).rejects.toThrow();
  expect(audits).toEqual([]);
});

test('an archive holding a link or a device is refused', async () => {
  const cases = [
    tarEntry(`${FOLDER}/forms/passwd`, { type: '2', linkname: '/etc/passwd' }),
    tarEntry(`${FOLDER}/forms/hard`, { type: '1', linkname: '/etc/passwd' }),
    tarEntry(`${FOLDER}/forms/tty`, { type: '3' }),
  ];
  for (const entry of cases) {
    const res = await importArchive(tarGz(...backupEntries(), entry));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/only files and folders are allowed/);
  }
  expect(await backupFolders()).toEqual([FOLDER]);
});

test('a file that is not a backup is refused with a 400', async () => {
  const cases = {
    'not gzip': Buffer.from('just some text'),
    'empty archive': tarGz(),
    'no backup folder name': tarGz(tarEntry('backup/'), tarEntry('backup/ansibleforms.sql', { body: '-- MySQL dump' })),
    'two folders': tarGz(...backupEntries(), ...backupEntries('20200101000000')),
    'no dump': tarGz(tarEntry(`${FOLDER}/`, { type: '5' }), tarEntry(`${FOLDER}/meta.yaml`, { body: 'description: x\n' })),
    'not a dump': tarGz(tarEntry(`${FOLDER}/ansibleforms.sql`, { body: 'hello' }), tarEntry(`${FOLDER}/meta.yaml`, { body: 'description: x\n' })),
    'no meta': tarGz(tarEntry(`${FOLDER}/ansibleforms.sql`, { body: '-- MySQL dump\n' })),
    'a stranger file': tarGz(...backupEntries(), tarEntry(`${FOLDER}/run.sh`, { body: 'echo' })),
    'a master secret': tarGz(...backupEntries(), tarEntry(`${FOLDER}/managed.env`, { body: 'ENCRYPTION_SECRET=abc\n' })),
  };
  for (const [name, bytes] of Object.entries(cases)) {
    const res = await importArchive(bytes);
    expect(res.status, name).toBe(400);
  }
  // without a file at all
  const form = new FormData();
  form.append('description', 'nothing');
  const res = await fetch(`${baseUrl}/import`, { method: 'POST', headers: operator(), body: form });
  expect(res.status).toBe(400);
  expect(await backupFolders()).toEqual([FOLDER]);
  expect(audits).toEqual([]);
});

test('a link of the manifest pointing outside the forms folder is dropped, the others kept', async () => {
  const manifest = JSON.stringify({ links: [
    { path: 'inside', target: 'sub' },
    { path: 'abs', target: '/etc' },
    { path: 'up', target: '../../..' },
  ] });
  const res = await importArchive(tarGz(...backupEntries(), tarEntry(`${FOLDER}/forms-links.json`, { body: manifest })));
  expect(res.status).toBe(200);
  const { folder } = (await res.json());
  const kept = JSON.parse(await fs.readFile(path.join(appConfig.backupPath, folder, 'forms-links.json'), 'utf8'));
  expect(kept.links).toEqual([{ path: 'inside', target: 'sub' }]);
});

test("each of the Designer's folders and its links manifest is part of a backup, a stranger folder is not", async () => {
  const folders = ['roles', 'categories', 'constants', 'workflows', 'vars', 'inventories', 'staging'].flatMap((name) => [
    tarEntry(`${FOLDER}/${name}/`, { type: '5' }),
    tarEntry(`${FOLDER}/${name}/${name}.yaml`, { body: `${name}: []\n` }),
  ]);
  const manifest = JSON.stringify({ links: [{ path: 'inside', target: 'sub' }, { path: 'up', target: '../..' }] });
  const res = await importArchive(tarGz(...backupEntries(), ...folders, tarEntry(`${FOLDER}/roles-links.json`, { body: manifest })));
  expect(res.status).toBe(200);
  const { folder } = await res.json();
  expect(await fs.readFile(path.join(appConfig.backupPath, folder, 'roles', 'roles.yaml'), 'utf8')).toBe('roles: []\n');
  // the link leaving the roles folder dropped, as the forms' are
  const kept = JSON.parse(await fs.readFile(path.join(appConfig.backupPath, folder, 'roles-links.json'), 'utf8'));
  expect(kept.links).toEqual([{ path: 'inside', target: 'sub' }]);
  const stranger = await importArchive(tarGz(...backupEntries('20200101000001'), tarEntry('20200101000001/playbooks/', { type: '5' })));
  expect(stranger.status).toBe(400);
});

test('an archive over the upload limit is refused with a 413', async () => {
  BackupModel.importLimits.maxArchiveBytes = 200;
  // a valid archive, with bytes enough to pass the limit
  const res = await importArchive(Buffer.concat([tarGz(...backupEntries()), Buffer.alloc(400)]));
  expect(res.status).toBe(413);
  expect(await backupFolders()).toEqual([FOLDER]);
});

test('an archive unpacking to more than the size or entry limit is refused with a 413', async () => {
  BackupModel.importLimits.maxUnpackedBytes = 10000;
  let res = await importArchive(tarGz(...backupEntries(), tarEntry(`${FOLDER}/forms/big.yaml`, { body: 'x'.repeat(20000) })));
  expect(res.status).toBe(413);
  expect((await res.json()).error).toMatch(/unpacks to more than/);

  Object.assign(BackupModel.importLimits, defaultLimits, { maxEntries: 5 });
  const many = Array.from({ length: 10 }, (_, i) => tarEntry(`${FOLDER}/forms/f${i}.yaml`, { body: 'a' }));
  res = await importArchive(tarGz(...backupEntries(), ...many));
  expect(res.status).toBe(413);
  expect(await backupFolders()).toEqual([FOLDER]);
});

test('an import without the backup permission is refused, before anything is read', async () => {
  const res = await importArchive(tarGz(...backupEntries()), {
    headers: { Authorization: `Bearer ${token({ allowBackupOps: false, showSettings: true })}` },
  });
  expect(res.status).toBe(403);
  expect((await fetch(`${baseUrl}/import`, { method: 'POST' })).status).toBe(401);
  expect(await backupFolders()).toEqual([FOLDER]);
  expect(audits).toEqual([]);
});
