import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { buildApp } from '../src/app.mjs';
import { readConfig } from '../src/config.mjs';
import { deploySpring } from '../src/deploy-spring.mjs';
import { parseRepository, resolvePublicSource } from '../src/repositories.mjs';
import { explainFailure } from '../src/failure-doctor.mjs';
import { enableHealth } from '../src/repair-pr.mjs';

test('repository input is canonicalized and fetched only from fixed GitHub hosts', async () => {
  assert.deepEqual(parseRepository(' https://github.com/College/Example.git/ '),
    { owner: 'college', repo: 'example', url: 'https://github.com/college/example' });
  for (const input of ['http://github.com/a/b', 'https://github.com.evil.test/a/b', 'https://github.com/a/..',
    'https://github.com/a/b?ref=main', 'https://github.com/a/b#main', 'https://github.com/a/%20b',
    'https://github.com/a/b.git/extra', 'https://github.com@evil.test/a/b']) {
    assert.equal(parseRepository(input), null, input);
  }
  const sha = 'a'.repeat(40);
  const responses = [
    Response.json({ private: false, visibility: 'public', full_name: 'college/example', default_branch: 'feature/main' }),
    Response.json({ sha }),
    new Response('archive')
  ];
  const visited = [];
  const result = await resolvePublicSource('https://github.com/college/example', async (url, options) => {
    visited.push(url);
    assert.equal(options.redirect, 'error');
    return responses.shift();
  });
  assert.deepEqual(visited, [
    'https://api.github.com/repos/college/example',
    'https://api.github.com/repos/college/example/commits/feature%2Fmain',
    `https://codeload.github.com/college/example/tar.gz/${sha}`
  ]);
  assert.equal(result.sha, sha);
  assert.equal(result.archive.toString(), 'archive');
  await assert.rejects(resolvePublicSource('https://github.com/college/example', async () =>
    Response.json({ private: true, visibility: 'private' })), /Only public/);
});

test('deployment routes enforce student ownership and one active submission', async (t) => {
  const db = new PGlite();
  await db.exec('CREATE ROLE collegedeploy; CREATE ROLE collegedeploy_worker');
  for (const file of ['schema.sql', 'phase2.sql', 'reviews.sql']) {
    await db.exec(await readFile(new URL(`../../database/${file}`, import.meta.url), 'utf8'));
  }
  const config = readConfig({
    DEPLOYMENTS_ENABLED: 'true', GITHUB_CLIENT_ID: 'test', GITHUB_CLIENT_SECRET: 'test', FACULTY_GITHUB_IDS: '22'
  });
  const app = await buildApp({ db, config, getIdentity: async (_, id) => ({ id, login: `user-${id}`, name: `User ${id}` }) });
  t.after(async () => { await app.close(); await db.close(); });
  async function session(id) {
    const authorize = await app.inject('/api/auth/github');
    const state = new URL(authorize.headers.location).searchParams.get('state');
    const result = await app.inject({
      url: `/api/auth/github/callback?state=${state}&code=${id}`,
      cookies: { cd_oauth: authorize.cookies[0].value }
    });
    return { cd_session: result.cookies.find(cookie => cookie.name === 'cd_session').value };
  }
  const student = await session('21');
  const faculty = await session('22');
  const otherStudent = await session('23');
  const submit = (cookies, repositoryUrl, origin = config.origin) => app.inject({
    method: 'POST', url: '/api/deployments', cookies, headers: { origin }, payload: { repositoryUrl }
  });
  assert.equal((await submit(faculty, 'https://github.com/owner/repo')).statusCode, 403);
  assert.equal((await submit(student, 'https://github.com/owner/repo', 'https://example.org')).statusCode, 403);
  assert.equal((await submit(student, 'https://example.org/repo')).statusCode, 400);
  const created = await submit(student, 'https://github.com/owner/repo');
  assert.equal(created.statusCode, 202);
  const { id } = created.json();
  assert.equal((await submit(student, 'https://github.com/owner/another')).statusCode, 409);
  const url = `/api/deployments/${id}`;
  assert.equal((await app.inject({ url, cookies: otherStudent })).statusCode, 404);
  assert.equal((await app.inject({ url: url + '/events', cookies: otherStudent })).statusCode, 404);
  const read = await app.inject({ url, cookies: student });
  assert.equal(read.json().deployment.appUrl, null);
  const projects = (await app.inject({ url: '/api/projects', cookies: student })).json().projects;
  assert.equal(projects.length, 1);
  assert.equal(projects[0].deploymentId, id);
  await assert.rejects(db.query('UPDATE deployments SET app_url = $1 WHERE id = $2', ['http://localhost', id]),
    { code: '23514' });
  await db.query("UPDATE deployments SET status = 'failed', stage = 'source' WHERE id = $1", [id]);
  const stream = await app.inject({ url: url + '/events', cookies: student });
  assert.match(stream.headers['content-type'], /^text\/event-stream/);
  assert.equal(JSON.parse(stream.body.slice(6).trim()).deployment.status, 'failed');
  await db.query("UPDATE deployments SET status='ready', commit_sha=$2, app_url='http://sample.localhost/' WHERE id=$1",
    [id, 'a'.repeat(40)]);
  const submission = { method: 'POST', url: `/api/reviews/${id}/submit`, headers: { origin: config.origin } };
  assert.equal((await app.inject({ ...submission, cookies: otherStudent })).statusCode, 409);
  assert.equal((await app.inject({ ...submission, cookies: student })).statusCode, 201);
  assert.equal((await app.inject({ url: '/api/reviews', cookies: student })).statusCode, 403);
  const reviews = (await app.inject({ url: '/api/reviews', cookies: faculty })).json().submissions;
  assert.equal(reviews[0].commitSha, 'a'.repeat(40));
  const grade = { method: 'PATCH', url: `/api/reviews/${id}`, headers: { origin: config.origin },
    cookies: faculty, payload: { functionality: 9, reliability: 8, documentation: 7 } };
  assert.equal((await app.inject(grade)).statusCode, 200);
  assert.match((await app.inject({ url: '/api/reviews.csv', cookies: faculty })).body, /"9","8","7"/);
  const newSubmission = (template) => app.inject({
    method: 'POST', url: '/api/deployments', cookies: otherStudent,
    headers: { origin: config.origin }, payload: { repositoryUrl: 'https://github.com/owner/repo', template }
  });
  assert.equal((await newSubmission('unrecognized')).statusCode, 400);
  for (const template of ['node-postgres', 'fastapi']) {
    const queued = await newSubmission(template);
    assert.equal(queued.statusCode, 202);
    const id = queued.json().id;
    const details = await app.inject({ url: `/api/deployments/${id}`, cookies: otherStudent });
    assert.equal(details.json().deployment.template, template);
    await db.query("UPDATE deployments SET status='failed', stage='source' WHERE id=$1", [id]);
  }
});

test('Failure Doctor sends only stage context and uses the key as an authorization header', async () => {
  const answer = await explainFailure('build', {
    LLM_API_URL: 'https://model.example/v1/chat/completions', LLM_MODEL: 'test', LLM_API_KEY: 'test-key'
  }, async (url, options) => {
    assert.equal(url.host, 'model.example');
    assert.equal(options.headers.authorization, 'Bearer test-key');
    assert.doesNotMatch(options.body, /test-key/);
    assert.match(options.body, /build stage/);
    return Response.json({ choices: [{ message: { content: 'Check Maven packaging.' } }] });
  });
  assert.equal(answer, 'Check Maven packaging.');
});

test('automatic repairs only extend an explicit Actuator exposure list', () => {
  assert.equal(enableHealth('server.port=8080\nmanagement.endpoints.web.exposure.include=info\n'),
    'server.port=8080\nmanagement.endpoints.web.exposure.include=info,health\n');
  assert.equal(enableHealth('management.endpoints.web.exposure.include=health,info'), null);
  assert.equal(enableHealth('management.endpoints.web.exposure.include=*'), null);
  assert.equal(enableHealth('server.port=8080'), null);
});

test('failed source and image scans stop the pipeline and keep the URL private', async () => {
  for (const failure of ['scanSource', 'scanImage', 'publishHealthy', null]) {
    const actions = [];
    const methods = ['extract', 'scanSource', 'build', 'scanImage', 'provision', 'deploy', 'publishHealthy', 'cleanFailure'];
    const runtime = Object.fromEntries(methods.map(method => [method, async () => {
      actions.push(method);
      if (method === failure) throw new Error('Sensitive command output');
      if (method === 'publishHealthy') return 'http://sample.localhost:8080/';
    }]));
    const completions = [];
    await deploySpring({
      repositoryUrl: 'https://github.com/owner/repo',
      runtime, report: async () => {},
      resolveSource: async () => ({ sha: 'b'.repeat(40), archive: Buffer.from('archive') }),
      complete: async (...args) => { completions.push(args); }
    });
    assert.equal(completions.length, 1);
    if (failure) {
      assert.deepEqual(actions, [...methods.slice(0, methods.indexOf(failure) + 1), 'cleanFailure']);
      assert.equal(completions[0][0], 'failed');
      assert.equal(completions[0][3], null);
      assert.doesNotMatch(completions[0][2], /Sensitive command output/);
    } else {
      assert.deepEqual(actions, methods.slice(0, -1));
      assert.equal(completions[0][0], 'ready');
      assert.equal(completions[0][3], 'http://sample.localhost:8080/');
    }
  }
});
