export function readConfig(env = process.env) {
  const origin = new URL(env.APP_ORIGIN ?? 'http://localhost:3000');
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname);
  if (origin.href !== origin.origin + '/' ||
      (origin.protocol !== 'https:' && !(loopback && origin.protocol === 'http:'))) {
    throw new Error('APP_ORIGIN must be an HTTPS origin or a local HTTP origin');
  }

  const clientId = env.GITHUB_CLIENT_ID?.trim();
  const clientSecret = env.GITHUB_CLIENT_SECRET?.trim();
  if (Boolean(clientId) !== Boolean(clientSecret)) {
    throw new Error('Set both GitHub OAuth credentials or leave both unset');
  }

  const ids = (env.FACULTY_GITHUB_IDS ?? '').split(',').map(id => id.trim()).filter(Boolean);
  if (ids.some(id => !/^[1-9]\d*$/.test(id))) {
    throw new Error('FACULTY_GITHUB_IDS must contain numeric GitHub account IDs');
  }

  return {
    origin: origin.origin,
    callback: new URL('/api/auth/github/callback', origin).href,
    secureCookies: origin.protocol === 'https:',
    deploymentsEnabled: env.DEPLOYMENTS_ENABLED === 'true',
    github: clientId ? { clientId, clientSecret } : null,
    facultyIds: new Set(ids)
  };
}
