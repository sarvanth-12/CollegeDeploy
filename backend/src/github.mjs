export async function getGitHubIdentity(config, code, verifier) {
  const tokenResponse = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { accept: 'application/json' },
    body: new URLSearchParams({
      client_id: config.github.clientId,
      client_secret: config.github.clientSecret,
      redirect_uri: config.callback,
      code,
      code_verifier: verifier
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(8000)
  });
  if (!tokenResponse.ok) throw new Error('GitHub token exchange failed');
  const token = await tokenResponse.json();
  if (typeof token.access_token !== 'string' || !token.access_token) {
    throw new Error('GitHub declined the token exchange');
  }

  const profileResponse = await fetch('https://api.github.com/user', {
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token.access_token}`,
      'x-github-api-version': '2022-11-28',
      'user-agent': 'CollegeDeploy'
    },
    redirect: 'error',
    signal: AbortSignal.timeout(8000)
  });
  if (!profileResponse.ok) throw new Error('GitHub profile lookup failed');
  const { id, login, name } = await profileResponse.json();
  if (!Number.isSafeInteger(id) || id < 1 || typeof login !== 'string' || !login.trim()) {
    throw new Error('GitHub returned an invalid profile');
  }
  return {
    id: String(id),
    login,
    name: typeof name === 'string' && name.trim() ? name.trim() : login
  };
}
