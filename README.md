# CollegeDeploy

CollegeDeploy gives students and faculty a shared place to publish and review student applications. The deployment stack supports Spring Boot, Node.js and FastAPI templates and uses Redis and BullMQ to dispatch jobs. The browser receives sanitized stage events over Server-Sent Events.

## Project layout

```text
CollegeDeploy/
├── backend/
│   ├── src/                  Fastify, OAuth, sessions and project access
│   └── test/                 API integration tests
├── database/
│   ├── schema.sql            Users, sign-in attempts, sessions and projects
│   ├── permissions.sql       Dedicated application database role
│   └── phase2*.sql           Deployment state and worker permissions
├── frontend/
│   └── src/                  React, TypeScript and Tailwind CSS
├── Dockerfile
├── Dockerfile.worker
├── docker-compose.yml
├── docker-compose.deploy.yml
├── samples/spring-postgres/  Spring Boot sample with JDBC and Actuator
├── .env.example
└── package-lock.json
```

## Run Phase 1 on Windows

Install Node.js 22.12 or newer and start Docker Desktop with Linux containers. Run these commands from the project root in PowerShell.

```powershell
Copy-Item .env.example .env
$appPassword = node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
$adminPassword = node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
(Get-Content .env) -replace '^POSTGRES_PASSWORD=$', "POSTGRES_PASSWORD=$appPassword" -replace '^POSTGRES_ADMIN_PASSWORD=$', "POSTGRES_ADMIN_PASSWORD=$adminPassword" | Set-Content -Encoding ascii .env
```

Register a [GitHub OAuth app](https://github.com/settings/applications/new) with these values.

| GitHub setting | Value |
| --- | --- |
| Application name | CollegeDeploy Local |
| Homepage URL | `http://localhost:3000` |
| Authorization callback URL | `http://localhost:3000/api/auth/github/callback` |

Copy the client ID and a newly generated client secret into `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` in `.env`. To grant faculty access, put the GitHub numeric account IDs in `FACULTY_GITHUB_IDS`, separated by commas. The following PowerShell command looks up a public account ID interactively.

```powershell
$githubLogin = [uri]::EscapeDataString((Read-Host 'GitHub username'))
(Invoke-RestMethod "https://api.github.com/users/$githubLogin").id
```

```powershell
docker compose config --quiet
docker compose up --build --wait
Invoke-RestMethod http://localhost:3000/api/health
Start-Process http://localhost:3000
```

Expected result. Compose reports healthy services and the health endpoint returns `{"status":"ok"}`. Choose **Continue with GitHub** to reach **My Projects** as a student or **Faculty Review** as an allowlisted faculty member. Signing out returns to the sign-in page. Leaving both OAuth values empty starts the app with the sign-in configuration notice.

PostgreSQL initializes the schema and database role when it creates the named volume. `docker compose down` stops the services and retains their data. If you change the database passwords after provisioning, update the PostgreSQL roles to match before restarting the app.

## Test Phase 1

```powershell
$env:npm_config_cache = Join-Path (Get-Location) '.npm-cache'
npm ci
npm test
npm run build
```

Expected result. The integration tests pass and Vite writes the production frontend to `frontend/dist/`. The tests use embedded PostgreSQL and simulated GitHub identities to check authorization state, session handling, faculty access, and project isolation without credentials. Use the browser sign-in steps above to test your registered GitHub OAuth application.

The GitHub credential returned during sign-in is used to resolve the account and then discarded. The server stores a digest of each session token and makes role decisions using numeric GitHub account IDs. GitHub redirects back to the registered origin. For an HTTPS origin, the app marks its authentication cookies Secure.

## Run the deployment stack

These commands also start the Phase 3 Redis service. Without Docker, `npm test` and `npm run build` run independently. The live deployment screen uses the same authenticated API for its initial state and then opens an event stream until the job finishes.

Complete the Phase 1 `.env` and OAuth setup first. Use a Linux Docker Engine 28 or newer, or Docker Desktop with Linux containers. If Docker is installed outside your PATH, invoke its CLI by full path. The first startup pulls platform images. The first deployment also downloads Maven dependencies and the Trivy vulnerability database.

For a D:-only setup, keep the checkout and npm cache on D: and use a Docker engine whose data disk also resides on D:. Keep several gigabytes available there for image layers and Trivy’s vulnerability and Java databases. The worker reuses those databases from the `collegedeploy-trivy-cache` Docker volume on later scans.

Add a separate deployment-worker password to `.env` once.

```powershell
$workerPassword = node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
if (Select-String -LiteralPath .env -Pattern '^DEPLOY_WORKER_DB_PASSWORD=' -Quiet) {
    (Get-Content -LiteralPath .env) -replace '^DEPLOY_WORKER_DB_PASSWORD=.*$', "DEPLOY_WORKER_DB_PASSWORD=$workerPassword" | Set-Content -LiteralPath .env -Encoding ascii
} else {
    Add-Content -LiteralPath .env -Value "DEPLOY_WORKER_DB_PASSWORD=$workerPassword"
}
```

```powershell
$env:npm_config_cache = Join-Path (Get-Location) '.npm-cache'
npm ci
npm test
npm run build
$composeFiles = @('-f', 'docker-compose.yml', '-f', 'docker-compose.deploy.yml')
docker compose @composeFiles config --quiet
docker compose @composeFiles up --build --wait
Invoke-RestMethod http://localhost:3000/api/health
Start-Process http://localhost:3000
```

Expect eight passing tests, a built frontend, and `{"status":"ok"}` from the health endpoint. The one-shot `deploy-schema` service exits successfully after applying the deployment and review migrations, including when you already have a Phase 1 database.

1. Sign in as a student and open **New Deployment**.
2. Enter a public GitHub repository and choose the template that matches its entry point and health endpoint.
3. Watch the pipeline and deployment events. When the deployment reaches **Ready**, select **Open application**. A failing stage stops the pipeline and displays a suggested fix.

To use the included sample, publish the contents of [samples/spring-postgres](samples/spring-postgres) as the root of your own public GitHub repository. Its home endpoint returns a service name and `"database":"connected"` after a successful JDBC query. Its `/actuator/health` response includes `"status":"UP"` once the sample and its PostgreSQL connection are healthy.

By default the app URL is `http://cd-<deployment-id>.localhost:9080/` and the Traefik listener binds to loopback. To share links off-device, configure a dedicated wildcard DNS domain, an ingress with TLS, and the matching `DEPLOY_BASE_DOMAIN`, `DEPLOY_PUBLIC_SCHEME`, and `DEPLOY_PUBLIC_PORT`. Keep student app origins separate from the CollegeDeploy control-plane origin. `DEPLOY_HOST_PORT` selects the local listener port, independently of the advertised port.

The worker alone can use the Docker socket. Run it on a deployment host you control. Build and app containers have bounded CPU, memory and process counts. Build traffic is isolated to the Maven Central mirror. Application database passwords are generated per deployment and passed through temporary secret files. Gitleaks and Trivy must both complete successfully before PostgreSQL or the app is started. The worker publishes a route after Actuator reports healthy and verifies that the route returns healthy before storing the URL.

The Spring readiness score checks the root Maven manifest, packaging plugin, Actuator dependency and JDBC driver. The root manifest is required. The other manifest findings are advisory because dependencies and plugins can be inherited.

To enable Failure Doctor explanations, set `LLM_API_URL` to your provider’s HTTPS chat completions endpoint, and set `LLM_API_KEY` and `LLM_MODEL` in `.env`. The request includes the failed stage and template type. The API key stays on the backend. The diagnosis offers likely causes because it receives no repository source, credential values, or command output.

Set `REVIEW_DEADLINE` to an ISO 8601 timestamp with a timezone to lock new submissions at a deadline. Students submit a healthy deployment and its pinned commit from Deployment Details. Faculty Review lists submissions, allows scoring three criteria from 0 to 10, exports CSV, and displays up to 30 commits ending at the pinned commit.

Healthy deployments expire after `DEPLOY_RETENTION_DAYS` days, which defaults to seven. The worker removes expired routes and runtime resources. It keeps submitted deployments and retries cleanup when labeled resources remain.

### Additional templates

| Template | Repository contract | Sample |
| --- | --- | --- |
| Node.js + PostgreSQL | Root `server.js`, bind port 8080, use Node built-ins and the supplied `pg` driver. Read the database password from the file named by `PGPASSWORD_FILE`. | [Node.js sample](samples/node-postgres) |
| Python FastAPI | Root `main.py` exporting `app`. The runtime provides FastAPI and Uvicorn without an application database. | [FastAPI sample](samples/fastapi) |

Both templates must return `{"status":"UP"}` from `GET /health`. Their runtime images install only the packages supplied by the platform template. Build-time installation of a repository's own npm or pip dependencies is outside these templates' supported contracts. Publish a sample's contents at the root of a public repository to try it.

### Optional GitHub repair

Configure `GITHUB_REPAIR_REPOSITORY` with an approved public repository URL and `GITHUB_REPAIR_TOKEN` with a fine-grained token scoped to that repository. Give it Contents and Pull requests read/write permissions. A signed-in repository owner can explicitly request a draft repair for a failed Spring health check when the pinned commit is still the default branch tip and `application.properties` has one explicit Actuator exposure list that omits health. The draft adds health to that list and awaits review.
