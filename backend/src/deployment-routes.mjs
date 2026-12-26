import { parseRepository } from './repositories.mjs';
import { Readable } from 'node:stream';
import { setTimeout as pause } from 'node:timers/promises';
import { explainFailure } from './failure-doctor.mjs';
import { templates } from './templates.mjs';
import { openRepairPr } from './repair-pr.mjs';

export const deploymentIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function addDeploymentRoutes(app, { db, config, viewer }) {
  app.post('/api/deployments', async (request, reply) => {
    if (request.headers.origin !== config.origin) return reply.code(403).send({ error: 'Invalid request origin.' });
    const user = await viewer(request);
    if (!user) return reply.code(401).send({ error: 'Sign in to deploy a repository.' });
    if (user.role !== 'student') return reply.code(403).send({ error: 'A student account is required to deploy.' });
    const repository = parseRepository(request.body?.repositoryUrl);
    const template = request.body?.template ?? 'spring-postgres';
    if (typeof template !== 'string' || !Object.hasOwn(templates, template)) {
      return reply.code(400).send({ error: 'Choose a supported deployment template.' });
    }
    if (!repository) return reply.code(400).send({ error: 'Enter a public repository URL in the form https://github.com/owner/repository.' });
    try {
      const { rows: [deployment] } = await db.query(
        `WITH project AS (
           INSERT INTO projects (owner_id, repository_url, template_key)
           VALUES ($1, $2, $3)
           ON CONFLICT (owner_id, repository_url, template_key)
           DO UPDATE SET repository_url = EXCLUDED.repository_url
           RETURNING id
         )
         INSERT INTO deployments (project_id, owner_id)
         SELECT id, $1 FROM project RETURNING id, status`,
        [user.id, repository.url, template]
      );
      return reply.code(202).send(deployment);
    } catch (error) {
      if (error.code !== '23505' || error.constraint !== 'one_active_deployment_per_user') throw error;
      return reply.code(409).send({ error: 'You already have a deployment queued or running.' });
    }
  });

  async function readDeployment(id, owner) {
    const { rows: [deployment] } = await db.query(
      `SELECT d.id, d.status, d.stage, d.commit_sha AS "commitSha", d.app_url AS "appUrl",
        d.failure, d.events, d.created_at AS "createdAt", p.repository_url AS "repositoryUrl", p.template_key AS template
       FROM deployments d JOIN projects p ON p.id = d.project_id
       WHERE d.id = $1 AND d.owner_id = $2 AND p.owner_id = $2`,
      [id, owner]
    );
    return deployment;
  }

  app.get('/api/deployments/:id', async (request, reply) => {
    const user = await viewer(request);
    if (!user) return reply.code(401).send({ error: 'Sign in to view deployments.' });
    if (!deploymentIdPattern.test(request.params.id)) return reply.code(404).send({ error: 'Deployment not found.' });
    const deployment = await readDeployment(request.params.id, user.id);
    if (!deployment) return reply.code(404).send({ error: 'Deployment not found.' });
    return { deployment };
  });

  app.get('/api/deployments/:id/events', async (request, reply) => {
    const user = await viewer(request);
    if (!user) return reply.code(401).send({ error: 'Sign in to view deployments.' });
    const { id } = request.params;
    const initial = deploymentIdPattern.test(id) && await readDeployment(id, user.id);
    if (!initial) return reply.code(404).send({ error: 'Deployment not found.' });
    const controller = new AbortController();
    reply.raw.once('close', () => controller.abort());
    async function* updates() {
      let current = initial;
      let last;
      try {
        while (current && !controller.signal.aborted) {
          const snapshot = JSON.stringify({ deployment: current });
          yield snapshot === last ? ': heartbeat\n\n' : `data: ${snapshot}\n\n`;
          if (!['queued', 'running'].includes(current.status)) return;
          last = snapshot;
          await pause(2000, undefined, { signal: controller.signal });
          if (!(await viewer(request))) return;
          current = await readDeployment(id, user.id);
        }
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      }
    }
    return reply.type('text/event-stream; charset=utf-8')
      .header('x-accel-buffering', 'no')
      .send(Readable.from(updates()));
  });

  app.post('/api/deployments/:id/diagnosis', async (request, reply) => {
    if (request.headers.origin !== config.origin) return reply.code(403).send({ error: 'Invalid request origin.' });
    const user = await viewer(request);
    if (!user) return reply.code(401).send({ error: 'Sign in to request a diagnosis.' });
    const { id } = request.params;
    const deployment = deploymentIdPattern.test(id) && await readDeployment(id, user.id);
    if (!deployment) return reply.code(404).send({ error: 'Deployment not found.' });
    if (deployment.status !== 'failed') return reply.code(409).send({ error: 'A diagnosis requires a failed deployment.' });
    try {
      const explanation = await explainFailure(deployment.stage, process.env, fetch, templates[deployment.template].label);
      return explanation ? { explanation } : reply.code(503).send({ error: 'Failure Doctor has not been configured.' });
    } catch {
      return reply.code(502).send({ error: 'Failure Doctor is temporarily unavailable.' });
    }
  });

  app.post('/api/deployments/:id/repair-pr', async (request, reply) => {
    if (request.headers.origin !== config.origin) return reply.code(403).send({ error: 'Invalid request origin.' });
    const user = await viewer(request);
    if (!user) return reply.code(401).send({ error: 'Sign in to request a repair.' });
    const { id } = request.params;
    const deployment = deploymentIdPattern.test(id) && await readDeployment(id, user.id);
    if (!deployment) return reply.code(404).send({ error: 'Deployment not found.' });
    if (deployment.status !== 'failed') return reply.code(409).send({ error: 'A repair requires a failed deployment.' });
    try {
      const url = await openRepairPr(deployment, user);
      return url ? { url } : reply.code(409).send({ error: 'No configured automatic repair applies to this deployment.' });
    } catch {
      return reply.code(502).send({ error: 'GitHub could not create the draft pull request.' });
    }
  });
}
