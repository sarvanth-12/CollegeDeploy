const stages = new Set(['source', 'secret_scan', 'build', 'image_scan', 'provision', 'deploy', 'health']);

export async function explainFailure(stage, env = process.env, request = fetch, template = 'Spring Boot + PostgreSQL') {
  if (!stages.has(stage)) throw new Error('Invalid deployment stage');
  if (!env.LLM_API_KEY || !env.LLM_API_URL || !env.LLM_MODEL) return null;
  const endpoint = new URL(env.LLM_API_URL);
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password) throw new Error('Invalid LLM endpoint');
  const response = await request(endpoint, {
    method: 'POST',
    headers: { authorization: `Bearer ${env.LLM_API_KEY}`, 'content-type': 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    body: JSON.stringify({
      model: env.LLM_MODEL,
      max_tokens: 350,
      messages: [
        { role: 'system', content: 'Explain deployment failures plainly. Give likely causes and up to three concrete checks. The exact error is unknown. Do not ask for credentials or recommend bypassing a security scan.' },
        { role: 'user', content: `A ${template} deployment failed at the ${stage} stage.` }
      ]
    })
  });
  if (!response.ok) throw new Error('Failure Doctor provider error');
  const result = (await response.json()).choices?.[0]?.message?.content;
  if (typeof result !== 'string' || !result.trim()) throw new Error('Failure Doctor provider returned no explanation');
  return result.trim().slice(0, 3000);
}
