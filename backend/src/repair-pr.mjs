import { parseRepository } from './repositories.mjs';

const file = 'src/main/resources/application.properties';
const property = /^management\.endpoints\.web\.exposure\.include\s*=\s*([a-z]+(?:\s*,\s*[a-z]+)*)\s*$/gm;

export function enableHealth(source) {
  const entries = [...source.matchAll(property)];
  if (entries.length !== 1) return null;
  const entry = entries[0];
  if (entry[1].split(',').some(value => value.trim() === 'health')) return null;
  const replacement = entry[0].replace(entry[1], entry[1] + ',health');
  return source.slice(0, entry.index) + replacement + source.slice(entry.index + entry[0].length);
}

export async function openRepairPr(deployment, viewer, env = process.env) {
  const repo = parseRepository(deployment.repositoryUrl);
  const allowed = parseRepository(env.GITHUB_REPAIR_REPOSITORY);
  if (!env.GITHUB_REPAIR_TOKEN || !repo || allowed?.url !== repo.url || repo.owner !== viewer.login.toLowerCase() ||
      deployment.template !== 'spring-postgres' || deployment.stage !== 'health' ||
      !/^[0-9a-f]{40}$/.test(deployment.commitSha ?? '')) return null;
  const base = `https://api.github.com/repos/${repo.owner}/${repo.repo}`;
  async function api(path, method = 'GET', body) {
    const response = await fetch(base + path, {
      method, redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { authorization: `Bearer ${env.GITHUB_REPAIR_TOKEN}`, 'user-agent': 'CollegeDeploy',
        'content-type': 'application/json', accept: 'application/vnd.github+json' },
      body: body ? JSON.stringify(body) : undefined
    });
    if (!response.ok) throw new Error('GitHub repair request failed');
    return response.status === 204 ? null : response.json();
  }
  const metadata = await api('');
  if (metadata.private !== false || typeof metadata.default_branch !== 'string') return null;
  const branch = metadata.default_branch;
  if ((await api('/commits/' + encodeURIComponent(branch))).sha !== deployment.commitSha) return null;
  const contents = await api(`/contents/${file}?ref=${deployment.commitSha}`);
  if (contents.type !== 'file' || contents.encoding !== 'base64' || contents.size > 16384 ||
      !/^[0-9a-f]{40}$/.test(contents.sha)) return null;
  const update = enableHealth(Buffer.from(contents.content, 'base64').toString('utf8'));
  if (!update) return null;
  const head = `collegedeploy/enable-health-${deployment.id}`;
  const existing = await api('/pulls?state=open&head=' + encodeURIComponent(`${repo.owner}:${head}`));
  if (existing.length) return existing[0].html_url;
  await api('/git/refs', 'POST', { ref: `refs/heads/${head}`, sha: deployment.commitSha });
  try {
    await api('/contents/' + file, 'PUT', {
      sha: contents.sha, branch: head, message: 'Expose the Spring Boot health endpoint',
      content: Buffer.from(update).toString('base64')
    });
    const pull = await api('/pulls', 'POST', {
      title: 'Expose the Spring Boot health endpoint', head, base: branch, draft: true,
      body: 'CollegeDeploy found an explicit Actuator exposure list that omitted health. This adds health to that list. Review and test this change before merging.'
    });
    return pull.html_url;
  } catch (error) {
    await api(`/git/refs/heads/${head}`, 'DELETE').catch(() => {});
    throw error;
  }
}
