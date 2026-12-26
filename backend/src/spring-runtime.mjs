import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { docker } from './docker.mjs';
import { deploymentIdPattern } from './deployment-routes.mjs';
import { templates } from './templates.mjs';

const maven = 'maven:3.9-eclipse-temurin-21';
const helper = 'alpine:3.22';
const postgres = 'postgres:17-alpine';
const secretsScanner = 'ghcr.io/gitleaks/gitleaks:v8.24.3';
const imageScanner = 'aquasec/trivy:0.65.0';
const curl = 'curlimages/curl:8.14.1';
const javaBase = 'eclipse-temurin:21-jre-jammy';
const mirrorName = 'collegedeploy-maven';
const routerName = 'collegedeploy-router';
const restricted = ['--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
  '--pids-limit', '256', '--log-driver', 'none'];
const runtimeFile = `FROM ${javaBase}
WORKDIR /app
COPY --chown=10001:10001 app.jar /app/app.jar
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["java", "-XX:MaxRAMPercentage=65", "-jar", "/app/app.jar"]
`;
const mavenSettings = '<settings><mirrors><mirror><id>college-central</id><mirrorOf>*</mirrorOf>' +
  '<url>http://maven-mirror:8081/maven2</url></mirror></mirrors></settings>';
const scanScript = 'mkdir /scan/tmp && cat >/scan/image.tar && ' +
  'trivy --cache-dir /trivy-cache/cache image --input /scan/image.tar --scanners vuln --severity HIGH,CRITICAL ' +
  '--db-repository ghcr.io/aquasecurity/trivy-db:2 --db-repository mirror.gcr.io/aquasec/trivy-db:2 ' +
  '--java-db-repository ghcr.io/aquasecurity/trivy-java-db:1 --java-db-repository mirror.gcr.io/aquasec/trivy-java-db:1 ' +
  '--timeout 12m --no-progress --exit-code 1';
const packageScript = `set -eu
  [ -f pom.xml ] && [ ! -L pom.xml ]
  printf '%s' "$COLLEGE_MAVEN_SETTINGS" > /tmp/settings.xml
  /usr/share/maven/bin/mvn --batch-mode --no-transfer-progress -s /tmp/settings.xml \
    -Dmaven.repo.local=/tmp/m2 -DskipTests package
  candidate=
  for jar in target/*.jar; do
    [ -f "$jar" ] && [ ! -L "$jar" ] || continue
    if jar tf "$jar" | grep -q '^BOOT-INF/classes/'; then
      [ -z "$candidate" ] || exit 2
      candidate="$jar"
    fi
  done
  [ -n "$candidate" ]
  [ "$(wc -c < "$candidate")" -le 157286400 ]
  rm -f /workspace/.collegedeploy.jar
  cp -- "$candidate" /workspace/.collegedeploy.jar`;

async function checkRoutedHealth(hostname, healthPath) {
  const response = await new Promise((resolve, reject) => {
    get(`http://${routerName}:8080${healthPath}`, {
      headers: { host: hostname },
      signal: AbortSignal.timeout(3000)
    }, resolve).once('error', reject);
  });
  if (response.statusCode !== 200 || Number(response.headers['content-length']) > 32768) {
    response.destroy();
    return false;
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of response) {
    total += chunk.length;
    if (total > 32768) return false;
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks, total)).status === 'UP';
}

export function readRuntimeConfig(env = process.env) {
  const domain = (env.DEPLOY_BASE_DOMAIN ?? 'localhost').toLowerCase();
  if (domain.length > 200 || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/.test(domain)) {
    throw new Error('DEPLOY_BASE_DOMAIN must be a DNS hostname');
  }
  const port = Number(env.DEPLOY_PUBLIC_PORT ?? 9080);
  const scheme = env.DEPLOY_PUBLIC_SCHEME ?? 'http';
  const trivyCache = env.DEPLOY_TRIVY_CACHE_VOLUME ?? 'collegedeploy-trivy-cache';
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !['http', 'https'].includes(scheme)) {
    throw new Error('Invalid deployment URL settings');
  }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(trivyCache)) {
    throw new Error('DEPLOY_TRIVY_CACHE_VOLUME must be a Docker volume name');
  }
  return { domain, port, scheme, trivyCache, routes: env.DEPLOY_ROUTES_DIR ?? '/routes' };
}

export function springRuntime(id, config, run = docker, template = 'spring-postgres') {
  if (!deploymentIdPattern.test(id)) throw new Error('Invalid deployment ID');
  const definition = templates[template];
  const isSpring = template === 'spring-postgres';
  const key = `cd-${id.toLowerCase()}`;
  const image = `${key}:spring`;
  const source = `${key}-source`;
  const scanData = `${key}-scandata`;
  const buildNetwork = `${key}-build`;
  const network = `${key}-appnet`;
  const java = `${key}-java`;
  const db = `${key}-pg`;
  const dbData = `${key}-pgdata`;
  const dbAuth = `${key}-pgauth`;
  const javaAuth = `${key}-javaauth`;
  const secretAnchor = `${key}-credentials`;
  const hostname = `${key}.${config.domain}`;
  const filename = join(config.routes, `${key}.yaml`);
  const tempRoute = join(config.routes, `${key}.tmp`);
  const label = ['--label', `collegedeploy.deployment=${id}`];
  const mount = (volume, directory, writable = false) =>
    ['--mount', `type=volume,source=${volume},target=${directory}${writable ? '' : ',readonly'}`];
  const container = (name, memory, cpu, net) =>
    ['run', '--name', name, ...label, ...restricted, '--memory', memory, '--memory-swap', memory,
      '--cpus', cpu, '--network', net];
  const isolated = (name) => run(['network', 'create', '--internal', ...label,
    '--opt', 'com.docker.network.bridge.gateway_mode_ipv4=isolated', name]);
  const scratch = (name, options) => run(['volume', 'create', ...label, '--opt', 'type=tmpfs',
    '--opt', 'device=tmpfs', '--opt', `o=${options}`, name]);
  const ignore = (...args) => run(args, { timeout: 15000 }).catch(() => {});
  const temp = join(tmpdir(), `cd-build-${id.toLowerCase()}`);

  async function waitUntil(check) {
    for (let attempt = 0; attempt < 24; attempt++) {
      if (await check().catch(() => false)) return;
      await pause(2000);
    }
    throw new Error('Health check timed out');
  }

  async function clearBuild() {
    for (const name of [`${key}-trivy`, `${key}-scan-init`, `${key}-gitleaks`, `${key}-maven`, `${key}-unpack`, source]) {
      await ignore('rm', '-f', name);
    }
    await ignore('network', 'disconnect', '-f', buildNetwork, mirrorName);
    await ignore('network', 'rm', buildNetwork);
    await ignore('volume', 'rm', source, scanData);
    await rm(temp, { recursive: true, force: true });
  }

  return {
    async extract(archive) {
      await mkdir(temp, { mode: 0o700 });
      if (!isSpring) await writeFile(join(temp, 'source.tar.gz'), archive);
      await scratch(source, 'size=384m,uid=1000,gid=1000,mode=0700');
      await run([...container(source, '48m', '0.15', 'none'), '-d', '--read-only', '--user', '1000:1000',
        ...mount(source, '/workspace', true), helper, 'sleep', '1800']);
      await run([...container(`${key}-unpack`, '112m', '0.5', 'none'), '--rm', '-i', '--read-only',
        '--user', '1000:1000', ...mount(source, '/workspace', true), '--entrypoint', '/usr/bin/tar', maven,
        '-xz', '-C', '/workspace', '--strip-components=1', '--no-same-owner', '--no-same-permissions'], { input: archive });
    },
    async inspectSource() {
      if (!isSpring) {
        const entry = definition.entry;
        const found = await run(['exec', source, 'sh', '-ec',
          `if test -f /workspace/${entry} && test ! -L /workspace/${entry}; then echo yes; fi`]);
        return [{ label: `Root ${entry} entry point`, passed: found === 'yes', weight: 100,
          fix: `Add ${entry} at the repository root.` }];
      }
      const manifest = await run(['exec', source, 'sh', '-ec',
        'if test -f /workspace/pom.xml && test ! -L /workspace/pom.xml; then head -c 24576 /workspace/pom.xml; fi']);
      return [
        { label: 'Root Maven manifest', passed: Boolean(manifest), weight: 40,
          fix: 'Add a readable pom.xml at the repository root.' },
        { label: 'Spring Boot packaging plugin', passed: manifest.includes('spring-boot-maven-plugin'), weight: 25,
          fix: 'Configure spring-boot-maven-plugin to package an executable JAR.' },
        { label: 'Actuator dependency', passed: manifest.includes('spring-boot-starter-actuator'), weight: 20,
          fix: 'Add spring-boot-starter-actuator and expose the health endpoint.' },
        { label: 'PostgreSQL driver', passed: manifest.includes('<artifactId>postgresql</artifactId>'), weight: 15,
          fix: 'Include the PostgreSQL JDBC driver if the application connects to PostgreSQL.' }
      ];
    },
    async scanSource() {
      await run([...container(`${key}-gitleaks`, '192m', '0.75', 'none'), '--rm', '--read-only',
        '--user', '1000:1000', '--tmpfs', '/tmp:size=32m',
        '--env', 'GITLEAKS_CONFIG_TOML=[extend]\nuseDefault = true', ...mount(source, '/workspace'), secretsScanner,
        'dir', '/workspace', '--no-banner', '--redact=100', '--exit-code=1', '--gitleaks-ignore-path=/dev/null',
        '--ignore-gitleaks-allow'], { timeout: 120000 });
    },
    async build() {
      if (!isSpring) {
        const start = ['sh', '-ec', `cd /workspace/source/* && exec ${definition.command}`];
        await writeFile(join(temp, 'Dockerfile'), [
          `FROM ${definition.base}`, definition.setup,
          'ADD --chown=10001:10001 source.tar.gz /workspace/source/',
          'ENV PORT=8080 PYTHONDONTWRITEBYTECODE=1',
          'USER 10001:10001', 'EXPOSE 8080', `ENTRYPOINT ${JSON.stringify(start)}`, ''
        ].join('\n'));
        await run(['pull', definition.base], { timeout: 240000 });
        await run(['build', '-t', image, ...label, temp], { timeout: 240000 });
        return;
      }
      await isolated(buildNetwork);
      await run(['network', 'connect', '--alias', 'maven-mirror', buildNetwork, mirrorName]);
      await run([...container(`${key}-maven`, '1200m', '1.5', buildNetwork), '--rm', '--read-only',
        '--user', '1000:1000', '--workdir', '/workspace', '--tmpfs', '/tmp:size=512m,mode=1777',
        '--env', 'MAVEN_CONFIG=/tmp/.m2', '--env', 'MAVEN_OPTS=-Duser.home=/tmp -XX:MaxRAMPercentage=55',
        '--env', `COLLEGE_MAVEN_SETTINGS=${mavenSettings}`, ...mount(source, '/workspace', true),
        '--entrypoint', '/bin/sh', maven, '-c', packageScript], { timeout: 480000 });
      await run(['exec', source, 'sh', '-ec',
        'test -f /workspace/.collegedeploy.jar && test ! -L /workspace/.collegedeploy.jar && cat /workspace/.collegedeploy.jar'],
      { outputPath: join(temp, 'app.jar'), maxOutputBytes: 157286400 });
      const artifact = await lstat(join(temp, 'app.jar'));
      if (!artifact.isFile() || !artifact.size || artifact.size > 157286400) throw new Error('Invalid build artifact');
      await writeFile(join(temp, 'Dockerfile'), runtimeFile);
      await run(['pull', javaBase], { timeout: 240000 });
      await run(['build', '--network', 'none', '-t', image, ...label, temp], { timeout: 240000 });
    },
    async scanImage() {
      const archive = join(temp, 'image.tar');
      await run(['save', '-o', archive, image], { timeout: 240000 });
      await run(['volume', 'create', ...label, scanData]);
      await run(['volume', 'create', '--label', 'collegedeploy.cache=trivy', config.trivyCache]);
      await run([...container(`${key}-scan-init`, '32m', '0.15', 'none'), '--rm', '--read-only',
        '--cap-add', 'CHOWN', ...mount(scanData, '/scan', true), ...mount(config.trivyCache, '/trivy-cache', true),
        helper, 'chown', '1000:1000', '/scan', '/trivy-cache']);
      await run([...container(`${key}-trivy`, '1400m', '1', 'bridge'), '--rm', '-i', '--read-only',
        '--user', '1000:1000', '--env', 'TMPDIR=/scan/tmp', ...mount(scanData, '/scan', true),
        ...mount(config.trivyCache, '/trivy-cache', true),
        '--entrypoint', '/bin/sh', imageScanner, '-c', scanScript],
      { input: createReadStream(archive), timeout: 780000 });
      await clearBuild();
    },
    async provision() {
      await isolated(network);
      if (!definition.database) return;
      await run(['volume', 'create', ...label, dbData]);
      await run([...container(`${key}-pgdata-init`, '32m', '0.15', 'none'), '--rm', '--read-only',
        '--cap-add', 'CHOWN', ...mount(dbData, '/pgdata', true), helper, 'chown', '70:70', '/pgdata']);
      const options = 'size=64k,uid=1000,gid=1000,mode=0755';
      await scratch(dbAuth, options);
      await scratch(javaAuth, options);
      await run([...container(secretAnchor, '32m', '0.15', 'none'), '-d', '--read-only', '--user', '1000:1000',
        ...mount(dbAuth, '/db-secret', true), ...mount(javaAuth, '/app-secret', true), helper, 'sleep', '1800']);
      const password = randomBytes(24).toString('hex');
      const admin = randomBytes(24).toString('hex');
      await run(['exec', '-i', secretAnchor, 'sh', '-c', 'cat >/db-secret/password && chmod 0444 /db-secret/password'], { input: admin });
      await run(['exec', '-i', secretAnchor, 'sh', '-c', 'cat >/app-secret/spring.datasource.password && chmod 0444 /app-secret/spring.datasource.password'], { input: password });
      await run([...container(db, '384m', '0.75', network), '-d', '--shm-size', '64m',
        '--user', '70:70',
        ...mount(dbData, '/var/lib/postgresql/data', true), ...mount(dbAuth, '/credentials'),
        '--env', 'POSTGRES_PASSWORD_FILE=/credentials/password', postgres]);
      await waitUntil(async () => {
        await run(['exec', db, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'], { timeout: 5000 });
        return true;
      });
      await run(['exec', '-i', '--user', 'postgres', db, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres'], {
        input: `CREATE ROLE college LOGIN PASSWORD '${password}';\nCREATE DATABASE college OWNER college;\n`
      });
    },
    async deploy() {
      const databaseSettings = !definition.database ? [] : [
        ...mount(javaAuth, '/credentials'),
        ...(isSpring ? ['--env', 'SPRING_CONFIG_IMPORT=configtree:/credentials/',
          '--env', `SPRING_DATASOURCE_URL=jdbc:postgresql://${db}:5432/college`,
          '--env', 'SPRING_DATASOURCE_USERNAME=college'] : ['--env', `PGHOST=${db}`,
          '--env', 'PGDATABASE=college', '--env', 'PGUSER=college',
          '--env', 'PGPASSWORD_FILE=/credentials/spring.datasource.password'])
      ];
      await run([...container(java, '512m', '1', network), '-d', '--read-only',
        '--tmpfs', '/tmp:size=64m,mode=1777', ...databaseSettings, '--env', 'SERVER_PORT=8080',
        '--env', 'SERVER_ADDRESS=0.0.0.0', image]);
      await ignore('rm', '-f', secretAnchor);
    },
    async publishHealthy() {
      await run(['pull', curl], { timeout: 120000 });
      await waitUntil(async () => {
        const response = await run([...container(`${key}-probe`, '48m', '0.25', network), '--rm',
          '--read-only', curl, '--fail', '--silent', '--max-time', '3', '--max-filesize', '32768',
          `http://${java}:8080${definition.health}`], { timeout: 9000 });
        return JSON.parse(response).status === 'UP';
      });
      await run(['network', 'connect', network, routerName]);
      await mkdir(config.routes, { recursive: true });
      const condition = 'Host(`' + hostname + '`)';
      await writeFile(tempRoute, JSON.stringify({ http: {
        routers: { [key]: { rule: condition, entryPoints: ['apps'], service: key } },
        services: { [key]: { loadBalancer: { servers: [{ url: `http://${java}:8080` }] } } }
      } }));
      await rename(tempRoute, filename);
      await waitUntil(() => checkRoutedHealth(hostname, definition.health));
      return new URL(`${config.scheme}://${hostname}:${config.port}/`).href;
    },
    async cleanFailure() {
      await rm(filename, { force: true });
      await rm(tempRoute, { force: true });
      await clearBuild();
      for (const name of [`${key}-probe`, `${key}-pgdata-init`, java, db, secretAnchor]) await ignore('rm', '-f', name);
      await ignore('network', 'disconnect', '-f', network, routerName);
      await ignore('network', 'rm', network);
      for (const volume of [dbData, dbAuth, javaAuth]) await ignore('volume', 'rm', volume);
      await ignore('image', 'rm', image);
    }
  };
}
