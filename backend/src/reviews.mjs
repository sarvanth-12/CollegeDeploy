import { deploymentIdPattern } from './deployment-routes.mjs';
import { parseRepository } from './repositories.mjs';

const criteria = ['functionality', 'reliability', 'documentation'];
const selectReviews = `SELECT d.id, p.repository_url AS "repositoryUrl", d.commit_sha AS "commitSha",
  d.app_url AS "appUrl", u.github_login AS student, r.submitted_at AS "submittedAt",
  r.functionality, r.reliability, r.documentation
  FROM deployments d LEFT JOIN reviews r ON d.id = r.deployment_id
  JOIN projects p ON p.id = d.project_id JOIN users u ON u.github_id = d.owner_id
  WHERE d.status = 'ready' AND d.commit_sha IS NOT NULL
  ORDER BY r.submitted_at DESC NULLS LAST, d.created_at DESC, d.id`;

function exportCell(value) {
  const cell = String(value ?? '');
  return '"' + (/^[=+@\-\t\r\n]/.test(cell) ? "'" : '') + cell.replaceAll('"', '""') + '"';
}

export function addReviewRoutes(app, { db, config, viewer }) {
  const deadline = process.env.REVIEW_DEADLINE || null;
  if (deadline && !Number.isFinite(Date.parse(deadline))) throw new Error('Invalid REVIEW_DEADLINE');
  async function faculty(request, reply) {
    const user = await viewer(request);
    if (!user) reply.code(401).send({ error: 'Sign in to view submissions.' });
    else if (user.role !== 'faculty') reply.code(403).send({ error: 'Faculty access is required.' });
    else return user;
  }
  function sameOrigin(request, reply) {
    if (request.headers.origin === config.origin) return true;
    reply.code(403).send({ error: 'Invalid request origin.' });
    return false;
  }

  app.post('/api/reviews/:id/submit', async (request, reply) => {
    if (!sameOrigin(request, reply)) return;
    const user = await viewer(request);
    if (user?.role !== 'student') return reply.code(403).send({ error: 'A student account is required.' });
    if (!deploymentIdPattern.test(request.params.id)) return reply.code(404).send({ error: 'Deployment not found.' });
    if (deadline && Date.now() >= Date.parse(deadline)) return reply.code(409).send({ error: 'The submission deadline has passed.' });
    const { rows } = await db.query(
      `INSERT INTO reviews(deployment_id)
       SELECT id FROM deployments WHERE id=$1 AND owner_id=$2 AND status='ready' AND commit_sha IS NOT NULL
       AND ($3::timestamptz IS NULL OR now() < $3::timestamptz)
       FOR UPDATE
       ON CONFLICT DO NOTHING RETURNING deployment_id`, [request.params.id, user.id, deadline]
    );
    if (!rows.length) return reply.code(409).send({ error: 'This deployment is already submitted or is ineligible.' });
    return reply.code(201).send({ submitted: true });
  });

  app.get('/api/reviews', async (request, reply) => {
    if (!(await faculty(request, reply))) return;
    return { submissions: (await db.query(selectReviews)).rows, deadline };
  });

  app.get('/api/reviews.csv', async (request, reply) => {
    if (!(await faculty(request, reply))) return;
    const fields = ['student', 'repositoryUrl', 'commitSha', 'appUrl', 'submittedAt', ...criteria];
    const { rows } = await db.query(selectReviews);
    return reply.type('text/csv; charset=utf-8')
      .header('content-disposition', 'attachment; filename="collegedeploy-reviews.csv"')
      .send([fields, ...rows.map(row => fields.map(key => row[key]))].map(row => row.map(exportCell).join(',')).join('\r\n'));
  });

  app.get('/api/reviews/:id/contributions', async (request, reply) => {
    if (!(await faculty(request, reply))) return;
    const { id } = request.params;
    if (!deploymentIdPattern.test(id)) return reply.code(404).send({ error: 'Submission not found.' });
    const { rows: [submission] } = await db.query(
      `SELECT p.repository_url, d.commit_sha FROM deployments d JOIN projects p ON p.id=d.project_id
       WHERE d.id=$1 AND d.status='ready'`, [id]
    );
    const repo = parseRepository(submission?.repository_url);
    if (!repo || !/^[0-9a-f]{40}$/.test(submission?.commit_sha)) return reply.code(404).send({ error: 'Submission not found.' });
    try {
      const response = await fetch(
        `https://api.github.com/repos/${repo.owner}/${repo.repo}/commits?per_page=30&sha=${submission.commit_sha}`,
        { headers: { 'user-agent': 'CollegeDeploy', accept: 'application/vnd.github+json' },
          redirect: 'error', signal: AbortSignal.timeout(8000) }
      );
      if (!response.ok) throw new Error('GitHub history unavailable');
      const commits = await response.json();
      return { commits: commits.slice(0, 30).map(entry => ({
        sha: entry.sha, author: entry.author?.login ?? entry.commit?.author?.name ?? 'Unknown',
        date: entry.commit?.author?.date ?? null,
        subject: String(entry.commit?.message ?? '').split('\n')[0].slice(0, 180)
      })) };
    } catch {
      return reply.code(502).send({ error: 'GitHub contribution history could not be loaded.' });
    }
  });

  app.patch('/api/reviews/:id', async (request, reply) => {
    if (!sameOrigin(request, reply)) return;
    const user = await faculty(request, reply);
    if (!user) return;
    const { id } = request.params;
    if (!deploymentIdPattern.test(id)) return reply.code(404).send({ error: 'Submission not found.' });
    const scores = criteria.map(key => request.body?.[key]);
    if (scores.some(score => !Number.isInteger(score) || score < 0 || score > 10)) {
      return reply.code(400).send({ error: 'Each score must be an integer from 0 to 10.' });
    }
    const { rows } = await db.query(
      'UPDATE reviews SET functionality=$2, reliability=$3, documentation=$4, reviewer_id=$5 WHERE deployment_id=$1 RETURNING deployment_id',
      [id, ...scores, user.id]
    );
    return rows.length ? { saved: true } : reply.code(404).send({ error: 'Submission not found.' });
  });
}
