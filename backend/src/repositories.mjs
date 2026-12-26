const repoPattern = /^https:\/\/github\.com\/([a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?)\/([a-z0-9_.-]{1,100})\/?$/i;
const maxArchiveBytes = 24 * 1024 * 1024;

export function parseRepository(value) {
  if (typeof value !== 'string') return null;
  const match = repoPattern.exec(value.trim());
  if (!match) return null;
  const owner = match[1].toLowerCase();
  const repo = match[2].toLowerCase().replace(/\.git$/, '');
  if (!repo || repo === '.' || repo === '..') return null;
  return { owner, repo, url: `https://github.com/${owner}/${repo}` };
}

export async function resolvePublicSource(repository, request = fetch) {
  const parsed = parseRepository(repository);
  if (!parsed) throw new Error('Invalid repository URL');
  const { owner, repo } = parsed;
  const base = `https://api.github.com/repos/${owner}/${repo}`;
  const options = {
    redirect: 'error',
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'CollegeDeploy' }
  };
  async function githubJson(url) {
    const response = await request(url, { ...options, signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw new Error('GitHub repository lookup failed');
    return response.json();
  }
  const metadata = await githubJson(base);
  if (metadata.private !== false || metadata.visibility !== 'public' ||
      metadata.full_name?.toLowerCase() !== `${owner}/${repo}` ||
      typeof metadata.default_branch !== 'string' || !metadata.default_branch) {
    throw new Error('Only public GitHub repositories can be built');
  }
  const { sha } = await githubJson(`${base}/commits/${encodeURIComponent(metadata.default_branch)}`);
  if (typeof sha !== 'string' || !/^[a-f0-9]{40}$/.test(sha)) throw new Error('GitHub returned an invalid commit');
  const download = await request(`https://codeload.github.com/${owner}/${repo}/tar.gz/${sha}`,
    { redirect: 'error', signal: AbortSignal.timeout(45000) });
  if (!download.ok || !download.body) throw new Error('GitHub archive download failed');
  const chunks = [];
  let total = 0;
  for await (const chunk of download.body) {
    total += chunk.byteLength;
    if (total > maxArchiveBytes) throw new Error('Repository archive exceeds 24 MiB');
    chunks.push(chunk);
  }
  if (!total) throw new Error('GitHub returned an empty archive');
  return { sha, archive: Buffer.concat(chunks, total) };
}
