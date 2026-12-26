export const templates = {
  'spring-postgres': { label: 'Spring Boot + PostgreSQL', database: true, health: '/actuator/health' },
  'node-postgres': { label: 'Node.js + PostgreSQL', database: true, health: '/health', entry: 'server.js',
    base: 'node:24-alpine',
    setup: 'RUN apk upgrade --no-cache && npm install --prefix /workspace --no-audit --no-fund --ignore-scripts pg@8.23.1' +
      ' && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack' +
      ' && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack',
    command: 'node server.js' },
  fastapi: { label: 'Python FastAPI', database: false, health: '/health', entry: 'main.py',
    base: 'python:3.13-alpine',
    setup: 'RUN apk upgrade --no-cache && pip install --no-cache-dir fastapi==0.168.5 uvicorn==0.58.0\n' +
      'RUN python -m pip uninstall -y setuptools pip && rm -rf /usr/local/lib/python3.13/ensurepip',
    command: 'python -m uvicorn main:app --host 0.0.0.0 --port 8080' }
};
