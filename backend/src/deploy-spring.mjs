import { resolvePublicSource } from './repositories.mjs';
import { templates } from './templates.mjs';

export async function deploySpring({ repositoryUrl, template = 'spring-postgres', runtime, report, complete, resolveSource = resolvePublicSource }) {
  const definition = templates[template];
  const isSpring = template === 'spring-postgres';
  let current = 'source';
  let failure = `Use a public GitHub repository with ${isSpring ? 'pom.xml' : definition.entry} at its root. Check that GitHub is reachable.`;
  async function run(stage, message, fix, operation) {
    current = stage;
    failure = fix;
    await report(stage, message);
    return operation();
  }

  try {
    const source = await run('source', 'Resolving the default branch and checking the repository.', failure, async () => {
      const result = await resolveSource(repositoryUrl);
      await runtime.extract(result.archive);
      if (runtime.inspectSource) {
        const checks = await runtime.inspectSource();
        const score = checks.reduce((sum, check) => sum + (check.passed ? check.weight : 0), 0);
        await report('source', `Repository readiness ${score}/100.`,
          result.sha, { score, checks });
        if (!checks[0].passed) throw new Error('Missing Maven manifest');
      } else {
        await report('source', 'Pinned the source commit and found pom.xml.', result.sha);
      }
      return result;
    });
    await run('secret_scan', 'Scanning the pinned source for committed secrets.',
      'The secret scan found a problem or could not finish. Remove committed credentials and retry after the scanner is available.',
      () => runtime.scanSource());
    await report('secret_scan', 'The source secret scan passed.');
    await run('build', `Building the ${definition.label} application image.`,
      isSpring ? 'Check that Maven package creates one executable Spring Boot JAR and uses dependencies available from Maven Central.'
        : `Check that ${definition.entry} exists and the project uses the packages supplied by this template.`,
      () => runtime.build());
    await report('build', 'The application image was assembled.');
    await run('image_scan', 'Checking the runtime image for high and critical vulnerabilities.',
      'The runtime image scan blocked deployment. Update vulnerable dependencies or retry when Trivy and its database are available.',
      () => runtime.scanImage());
    await report('image_scan', 'The image passed the high and critical severity gate.');
    await run('provision', definition.database ? 'Creating the isolated network and PostgreSQL database.' : 'Creating the isolated network.',
      'The isolated network or database could not start. Check the worker and its Docker resources.',
      () => runtime.provision());
    await report('provision', 'The project services were provisioned.');
    await run('deploy', `Starting the ${definition.label} container.`,
      'The application container could not start. Check the template entry point.',
      () => runtime.deploy());
    const url = await run('health', 'Waiting for application health, then checking the Traefik route.',
      `Expose GET ${definition.health} on port 8080 and return JSON with status UP.`,
      () => runtime.publishHealthy());
    await complete('ready', current, 'Health check passed. The application link is ready.', url, source.sha);
  } catch {
    try {
      await runtime.cleanFailure();
    } finally {
      await complete('failed', current, failure, null);
    }
  }
}
