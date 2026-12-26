import { setTimeout as pause } from 'node:timers/promises';
import pg from 'pg';
import { Queue, Worker } from 'bullmq';
import Redis from 'ioredis';
import { deploySpring } from './deploy-spring.mjs';
import { docker } from './docker.mjs';
import { readRuntimeConfig, springRuntime } from './spring-runtime.mjs';

const config = readRuntimeConfig();
const db = new pg.Pool({ max: 3, connectionTimeoutMillis: 4000, statement_timeout: 15000 });
db.on('error', () => console.error('A deployment database connection dropped.'));
let stopping = false;
let queue;
let runner;
let dispatcherConnection;
let consumerConnection;
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { stopping = true; });

async function claim(id) {
  const { rows: [job] } = await db.query(
    `WITH next AS (
       SELECT id FROM deployments WHERE id = $1 AND status = 'queued'
       ORDER BY created_at, id FOR UPDATE SKIP LOCKED LIMIT 1
     )
     UPDATE deployments d SET status = 'running', stage = 'source', updated_at = now()
     FROM next, projects p
     WHERE d.id = next.id AND d.project_id = p.id AND d.owner_id = p.owner_id
     RETURNING d.id, p.repository_url AS "repositoryUrl", p.template_key AS template`,
    [id]
  );
  return job;
}

async function report(id, stage, message, commit = null, readiness = null) {
  await db.query(
    `UPDATE deployments SET stage = $2, commit_sha = coalesce($4, commit_sha), updated_at = now(),
       events = events || jsonb_build_array(jsonb_build_object('stage', $2::text, 'message', $3::text, 'at', now(), 'readiness', $5::jsonb))
     WHERE id = $1 AND status = 'running'`,
    [id, stage, message, commit, readiness === null ? null : JSON.stringify(readiness)]
  );
}

async function complete(id, status, stage, message, url, commit = null) {
  await db.query(
    `UPDATE deployments SET status = $2, stage = $3, app_url = $5, commit_sha = coalesce($6, commit_sha),
       failure = CASE WHEN $2 = 'failed' THEN $4::text ELSE NULL END, updated_at = now(),
       events = events || jsonb_build_array(jsonb_build_object('stage', $3::text, 'message', $4::text, 'at', now()))
     WHERE id = $1 AND status = 'running'`,
    [id, status, stage, message, url, commit]
  );
}

async function expireDeployments() {
  const days = Number(process.env.DEPLOY_RETENTION_DAYS ?? 7);
  if (!Number.isInteger(days) || days < 1 || days > 365) throw new Error('Invalid deployment retention period');
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT d.id FROM deployments d WHERE status='ready' AND updated_at < now() - $1 * interval '1 day'
       AND NOT EXISTS (SELECT 1 FROM reviews WHERE deployment_id=d.id)
       ORDER BY updated_at LIMIT 20 FOR UPDATE SKIP LOCKED`, [days]
    );
    for (const { id } of rows) {
      await client.query(`UPDATE deployments d SET status='expired', app_url=NULL, cleanup_at=now(), updated_at=now()
        WHERE d.id=$1 AND NOT EXISTS (SELECT 1 FROM reviews WHERE deployment_id=d.id)`, [id]);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  const { rows } = await db.query('SELECT id FROM deployments WHERE cleanup_at IS NOT NULL AND cleaned_at IS NULL LIMIT 20');
  for (const { id } of rows) {
    await springRuntime(id, config).cleanFailure();
    const labels = ['--filter', `label=collegedeploy.deployment=${id}`, '-q'];
    const remaining = await Promise.all([
      docker(['ps', '-a', ...labels]), docker(['volume', 'ls', ...labels]),
      docker(['network', 'ls', ...labels]), docker(['image', 'ls', ...labels])
    ]);
    if (remaining.every(result => !result)) await db.query('UPDATE deployments SET cleaned_at=now() WHERE id=$1', [id]);
  }
}

try {
  await docker(['info', '--format', '{{.ServerVersion}}'], { timeout: 15000 });
  const { rows: interrupted } = await db.query("SELECT id, stage FROM deployments WHERE status = 'running'");
  for (const job of interrupted) {
    await springRuntime(job.id, config).cleanFailure();
    await complete(job.id, 'failed', job.stage, 'The deployment worker restarted. Start a new deployment to retry.', null);
  }
  const redisHost = process.env.REDIS_HOST ?? '127.0.0.1';
  dispatcherConnection = new Redis({ host: redisHost, maxRetriesPerRequest: 2 });
  consumerConnection = new Redis({ host: redisHost, maxRetriesPerRequest: null });
  queue = new Queue('deployments', { connection: dispatcherConnection });
  queue.on('error', () => console.error('The deployment dispatcher could not reach Redis.'));
  runner = new Worker('deployments', async ({ data }) => {
    const job = await claim(data.id);
    if (!job) return;
    try {
      await deploySpring({
        repositoryUrl: job.repositoryUrl,
        template: job.template,
        runtime: springRuntime(job.id, config, docker, job.template),
        report: (...args) => report(job.id, ...args),
        complete: (...args) => complete(job.id, ...args)
      });
    } catch (error) {
      stopping = true;
      process.exitCode = 1;
      throw error;
    }
  }, { connection: consumerConnection, concurrency: 1 });
  runner.on('error', () => console.error('The deployment queue connection reported an error.'));
  console.log('Spring Boot deployment worker ready.');
  let nextExpirySweep = 0;
  while (!stopping) {
    // PostgreSQL holds submissions until Redis accepts them, including after a restart.
    const { rows } = await db.query("SELECT id FROM deployments WHERE status = 'queued' ORDER BY created_at, id LIMIT 100");
    if (rows.length) await queue.addBulk(rows.map(({ id }) => ({
      name: 'deploy', data: { id }, opts: { jobId: id, removeOnComplete: true, removeOnFail: true }
    })));
    if (Date.now() >= nextExpirySweep) {
      await expireDeployments();
      nextExpirySweep = Date.now() + 300000;
    }
    await pause(1500);
  }
} catch {
  console.error('The deployment worker stopped after an infrastructure error.');
  process.exitCode = 1;
} finally {
  await runner?.close();
  await queue?.close();
  consumerConnection?.disconnect();
  dispatcherConnection?.disconnect();
  await db.end();
}
