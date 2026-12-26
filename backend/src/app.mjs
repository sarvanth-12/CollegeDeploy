import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import Fastify, { LogController } from 'fastify';
import cookie from '@fastify/cookie';
import staticFiles from '@fastify/static';
import { getGitHubIdentity } from './github.mjs';
import { addDeploymentRoutes } from './deployment-routes.mjs';
import { addReviewRoutes } from './reviews.mjs';

const oauthCookie = 'cd_oauth';
const sessionCookie = 'cd_session';
const oauthPath = '/api/auth/github/callback';
const randomToken = () => randomBytes(32).toString('base64url');
const digest = (value) => createHash('sha256').update(value).digest('base64url');
const validToken = (value) => typeof value === 'string' && /^[\w-]{43}$/.test(value);

export async function buildApp({ db, config, webRoot, logger = false, getIdentity = getGitHubIdentity }) {
  const app = Fastify({ logger, logController: new LogController({ disableRequestLogging: true }) });
  await app.register(cookie);
  const cookieOptions = { httpOnly: true, sameSite: 'lax', secure: config.secureCookies, path: '/' };
  const oauthOptions = { ...cookieOptions, path: oauthPath };

  app.addHook('onRequest', async (request, reply) => {
    reply.headers({
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
    });
    if (config.secureCookies) reply.header('strict-transport-security', 'max-age=31536000');
    if (request.url.startsWith('/api/')) reply.header('cache-control', 'no-store');
  });

  app.setErrorHandler((error, request, reply) => {
    if (error.statusCode >= 400 && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ error: 'The request could not be processed.' });
    }
    request.log.error({ requestId: request.id }, 'Request failed');
    return reply.code(500).send({ error: 'CollegeDeploy could not complete the request.' });
  });

  app.get('/api/health', async (request, reply) => {
    try {
      await db.query('SELECT 1 FROM users LIMIT 1');
      return { status: 'ok' };
    } catch {
      return reply.code(503).send({ status: 'unavailable' });
    }
  });

  async function viewer(request) {
    const token = request.cookies[sessionCookie];
    if (!validToken(token)) return null;
    const { rows: [user] } = await db.query(
      `SELECT users.github_id::text AS id, github_login AS login, display_name AS name
       FROM sessions JOIN users USING (github_id)
       WHERE token_hash = $1 AND expires_at > now()`,
      [digest(token)]
    );
    return user ? { ...user, role: config.facultyIds.has(user.id) ? 'faculty' : 'student' } : null;
  }

  app.get('/api/session', async (request) => ({
    viewer: await viewer(request),
    githubEnabled: Boolean(config.github),
    deploymentsEnabled: config.deploymentsEnabled
  }));

  app.get('/api/auth/github', async (request, reply) => {
    if (!config.github) return reply.redirect('/?auth=unavailable', 303);
    const state = randomToken();
    const verifier = randomToken();
    const challenge = digest(verifier);
    await db.query(
      `INSERT INTO oauth_attempts (state_hash, verifier_hash, expires_at)
       VALUES ($1, $2, now() + interval '10 minutes')`,
      [digest(state), challenge]
    );
    const url = new URL('https://github.com/login/oauth/authorize');
    url.search = new URLSearchParams({
      client_id: config.github.clientId,
      redirect_uri: config.callback,
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256'
    }).toString();
    return reply.setCookie(oauthCookie, verifier, { ...oauthOptions, maxAge: 600 }).redirect(url.href, 303);
  });

  app.get(oauthPath, async (request, reply) => {
    if (!config.github) return reply.redirect('/?auth=unavailable', 303);
    const { state, code, error } = request.query;
    const verifier = request.cookies[oauthCookie];
    if (!validToken(verifier) || !validToken(state)) return reply.redirect('/?auth=expired', 303);
    const { rows } = await db.query(
      `DELETE FROM oauth_attempts WHERE state_hash = $1 AND verifier_hash = $2 AND expires_at > now()
       RETURNING state_hash`,
      [digest(state), digest(verifier)]
    );
    if (!rows.length) return reply.redirect('/?auth=expired', 303);
    reply.clearCookie(oauthCookie, oauthOptions);
    if (error === 'access_denied') return reply.redirect('/?auth=cancelled', 303);
    if (typeof code !== 'string' || !code || code.length > 512) return reply.redirect('/?auth=failed', 303);

    let identity;
    try {
      identity = await getIdentity(config, code, verifier);
    } catch {
      request.log.warn({ requestId: request.id }, 'GitHub sign-in failed');
      return reply.redirect('/?auth=failed', 303);
    }

    const token = randomToken();
    await db.query(
      `WITH signed_in AS (
         INSERT INTO users (github_id, github_login, display_name) VALUES ($1, $2, $3)
         ON CONFLICT (github_id) DO UPDATE SET github_login = EXCLUDED.github_login,
           display_name = EXCLUDED.display_name, updated_at = now()
         RETURNING github_id
       ), retired AS (
         DELETE FROM sessions WHERE token_hash = $4
       )
       INSERT INTO sessions (token_hash, github_id, expires_at)
       SELECT $5, github_id, now() + interval '7 days' FROM signed_in`,
      [identity.id, identity.login, identity.name,
        validToken(request.cookies[sessionCookie]) ? digest(request.cookies[sessionCookie]) : null, digest(token)]
    );
    return reply.setCookie(sessionCookie, token, { ...cookieOptions, maxAge: 604800 })
      .redirect(config.facultyIds.has(identity.id) ? '/faculty' : '/projects', 303);
  });

  app.post('/api/auth/logout', async (request, reply) => {
    if (request.headers.origin !== config.origin) return reply.code(403).send({ error: 'Invalid origin.' });
    const token = request.cookies[sessionCookie];
    if (validToken(token)) await db.query('DELETE FROM sessions WHERE token_hash = $1', [digest(token)]);
    return reply.clearCookie(sessionCookie, cookieOptions).code(204).send();
  });

  app.get('/api/projects', async (request, reply) => {
    const user = await viewer(request);
    if (!user) return reply.code(401).send({ error: 'Sign in to view your projects.' });
    const deploymentColumns = config.deploymentsEnabled
      ? `, latest.id AS "deploymentId", latest.status`
      : '';
    const deploymentJoin = config.deploymentsEnabled
      ? `LEFT JOIN LATERAL (
           SELECT id, status FROM deployments WHERE project_id = p.id AND owner_id = p.owner_id
           ORDER BY created_at DESC, id DESC LIMIT 1
         ) latest ON true`
      : '';
    const { rows } = await db.query(
      `SELECT p.id, p.repository_url AS "repositoryUrl", p.template_key AS template,
        p.created_at AS "createdAt" ${deploymentColumns}
       FROM projects p ${deploymentJoin} WHERE p.owner_id = $1 ORDER BY p.created_at DESC, p.id DESC`,
      [user.id]
    );
    return { projects: rows };
  });

  if (config.deploymentsEnabled) {
    addDeploymentRoutes(app, { db, config, viewer });
    addReviewRoutes(app, { db, config, viewer });
  }

  app.get('/api/faculty', async (request, reply) => {
    const user = await viewer(request);
    if (!user) return reply.code(401).send({ error: 'Sign in to access Faculty Review.' });
    if (user.role !== 'faculty') return reply.code(403).send({ error: 'Faculty access is required.' });
    return { available: false };
  });

  if (webRoot) {
    await app.register(staticFiles, { root: join(webRoot, 'assets'), prefix: '/assets/',
      maxAge: '1y', immutable: true });
    for (const page of ['/', '/projects', '/faculty', '/deployments/new', '/deployments/:id']) {
      app.get(page, (request, reply) =>
        reply.header('cache-control', 'no-cache').sendFile('index.html', webRoot, { maxAge: 0, immutable: false }));
    }
  }

  return app;
}
