import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { buildApp } from '../src/app.mjs';
import { readConfig } from '../src/config.mjs';

test('Phase 1 session, role and project boundaries', async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(await readFile(new URL('../../database/schema.sql', import.meta.url), 'utf8'));
  const config = readConfig({
    GITHUB_CLIENT_ID: 'test-client',
    GITHUB_CLIENT_SECRET: 'test-secret',
    FACULTY_GITHUB_IDS: '44'
  });
  let exchanges = 0;
  const app = await buildApp({ db, config, getIdentity: async (_, code) => {
    exchanges++;
    const id = code === 'faculty-code' ? '44' : '21';
    return { id, login: `account-${id}`, name: `Account ${id}` };
  } });
  t.after(() => app.close());

  async function start() {
    const response = await app.inject('/api/auth/github');
    assert.equal(response.statusCode, 303);
    const url = new URL(response.headers.location);
    assert.equal(url.origin, 'https://github.com');
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(url.searchParams.has('scope'), false);
    assert.equal(response.cookies[0].httpOnly, true);
    return { state: url.searchParams.get('state'), verifier: response.cookies[0].value };
  }

  async function callback({ state, verifier }, code) {
    return app.inject({
      url: `/api/auth/github/callback?state=${state}&code=${code}`,
      cookies: { cd_oauth: verifier }
    });
  }

  assert.equal((await app.inject('/api/health')).json().status, 'ok');
  assert.equal((await app.inject('/api/session')).json().viewer, null);
  assert.equal((await app.inject('/api/projects')).statusCode, 401);
  assert.equal((await app.inject('/api/faculty')).statusCode, 401);

  const attempt = await start();
  const otherAttempt = await start();
  const mismatch = await callback({ ...attempt, verifier: otherAttempt.verifier }, 'student-code');
  assert.equal(mismatch.headers.location, '/?auth=expired');
  assert.equal(exchanges, 0);

  const student = await callback(attempt, 'student-code');
  assert.equal(student.headers.location, '/projects');
  const studentCookie = student.cookies.find(entry => entry.name === 'cd_session');
  assert.equal(studentCookie.httpOnly, true);
  assert.equal(studentCookie.sameSite, 'Lax');
  assert.equal((await callback(attempt, 'student-code')).headers.location, '/?auth=expired');
  assert.equal(exchanges, 1);

  const faculty = await callback(await start(), 'faculty-code');
  assert.equal(faculty.headers.location, '/faculty');
  const facultyCookie = faculty.cookies.find(entry => entry.name === 'cd_session');
  const studentSession = { cd_session: studentCookie.value };
  const facultySession = { cd_session: facultyCookie.value };
  const session = (await app.inject({ url: '/api/session', cookies: studentSession })).json();
  assert.deepEqual(session.viewer, { id: '21', login: 'account-21', name: 'Account 21', role: 'student' });
  assert.equal((await app.inject({ url: '/api/faculty', cookies: studentSession })).statusCode, 403);
  assert.equal((await app.inject({ url: '/api/faculty', cookies: facultySession })).statusCode, 200);

  await db.query(`INSERT INTO projects (owner_id, repository_url, template_key)
    VALUES (21, 'https://github.com/owner/one', 'spring-postgres'),
           (44, 'https://github.com/owner/two', 'spring-postgres')`);
  const projects = (await app.inject({ url: '/api/projects', cookies: studentSession })).json().projects;
  assert.deepEqual(projects.map(project => project.repositoryUrl), ['https://github.com/owner/one']);
  const stored = (await db.query('SELECT token_hash FROM sessions')).rows;
  assert.equal(stored.length, 2);
  assert.ok(stored.every(row => row.token_hash !== studentCookie.value && row.token_hash !== facultyCookie.value));

  const logout = { method: 'POST', url: '/api/auth/logout', cookies: studentSession };
  assert.equal((await app.inject({ ...logout, headers: { origin: 'https://example.org' } })).statusCode, 403);
  assert.equal((await app.inject({ ...logout, headers: { origin: config.origin } })).statusCode, 204);
  assert.equal((await app.inject({ url: '/api/projects', cookies: studentSession })).statusCode, 401);
});

test('sign-in can be disabled and HTTPS configuration requires secure cookies', async (t) => {
  const app = await buildApp({ db: {}, config: readConfig({}) });
  t.after(() => app.close());
  assert.deepEqual((await app.inject('/api/session')).json(), { viewer: null, githubEnabled: false, deploymentsEnabled: false });
  assert.equal((await app.inject('/api/auth/github')).headers.location, '/?auth=unavailable');
  assert.equal(readConfig({ APP_ORIGIN: 'https://deploy.example.edu' }).secureCookies, true);
  assert.throws(() => readConfig({ APP_ORIGIN: 'http://deploy.example.edu' }));
});

test('serves the frontend and its fingerprinted assets', async (t) => {
  const webRoot = await mkdtemp(join(tmpdir(), 'collegedeploy-web-'));
  await mkdir(join(webRoot, 'assets'));
  await writeFile(join(webRoot, 'index.html'), '<title>CollegeDeploy</title>');
  await writeFile(join(webRoot, 'assets', 'app-MOCK.js'), 'export {};');
  const app = await buildApp({ db: {}, config: readConfig({}), webRoot });
  t.after(async () => {
    await app.close();
    await rm(webRoot, { recursive: true });
  });
  for (const url of ['/', '/faculty', '/projects']) {
    const response = await app.inject(url);
    assert.equal(response.statusCode, 200);
    assert.match(response.body, /CollegeDeploy/);
    assert.doesNotMatch(response.headers['cache-control'], /immutable/);
  }
  const asset = await app.inject('/assets/app-MOCK.js');
  assert.equal(asset.statusCode, 200);
  assert.match(asset.headers['cache-control'], /immutable/);
  assert.equal((await app.inject('/assets/missing.js')).statusCode, 404);
});
