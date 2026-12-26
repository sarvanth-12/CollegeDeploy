import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const central = 'https://repo.maven.apache.org';
const artifactPath = /^\/maven2\/(?:[a-zA-Z0-9_+.~()-]+\/)*[a-zA-Z0-9_+.~()-]+$/;
const maxSize = 192 * 1024 * 1024;
const server = createServer(async (request, reply) => {
  let target;
  try {
    const decoded = decodeURIComponent(request.url);
    if (!['GET', 'HEAD'].includes(request.method) || !artifactPath.test(decoded) ||
        decoded.split('/').some(segment => segment === '.' || segment === '..')) {
      reply.writeHead(400).end();
      return;
    }
    target = new URL(decoded, central);
  } catch {
    reply.writeHead(400).end();
    return;
  }
  const controller = new AbortController();
  reply.once('close', () => controller.abort());
  try {
    const response = await fetch(target, {
      method: request.method, redirect: 'error', headers: { 'accept-encoding': 'identity' },
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(90000)])
    });
    const size = response.headers.get('content-length');
    if (!response.ok || !size || Number(size) > maxSize) {
      await response.body?.cancel();
      reply.writeHead(response.status === 404 ? 404 : 502).end();
      return;
    }
    reply.writeHead(200, { 'content-length': size, 'content-type': 'application/octet-stream' });
    if (response.body) await pipeline(Readable.fromWeb(response.body), reply);
    else reply.end();
  } catch {
    if (!reply.headersSent) reply.writeHead(502).end();
    else reply.destroy();
  }
});
server.maxConnections = 30;
server.listen(8081, '0.0.0.0');
