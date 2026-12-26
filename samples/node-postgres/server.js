const http = require('node:http');
const fs = require('node:fs');
const { Pool } = require('pg');

const pool = new Pool({
  password: process.env.PGPASSWORD_FILE
    ? fs.readFileSync(process.env.PGPASSWORD_FILE, 'utf8').trim()
    : process.env.PGPASSWORD
});

http.createServer(async (request, response) => {
  response.setHeader('content-type', 'application/json');
  if (request.method !== 'GET' || !['/', '/health'].includes(request.url)) {
    response.writeHead(404).end('{}');
    return;
  }
  try {
    await pool.query('SELECT 1');
    response.end(JSON.stringify(request.url === '/health' ? { status: 'UP' } : { database: 'connected' }));
  } catch {
    response.writeHead(503).end(JSON.stringify({ status: 'DOWN' }));
  }
}).listen(Number(process.env.PORT ?? 8080), '0.0.0.0');
