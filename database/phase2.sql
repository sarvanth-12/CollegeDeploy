BEGIN;

CREATE UNIQUE INDEX IF NOT EXISTS project_owner_identity ON projects (id, owner_id);

CREATE TABLE IF NOT EXISTS deployments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL,
  owner_id bigint NOT NULL REFERENCES users(github_id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'ready', 'failed')),
  stage text CHECK (stage IN ('source', 'secret_scan', 'build', 'image_scan', 'provision', 'deploy', 'health')),
  commit_sha text CHECK (commit_sha ~ '^[0-9a-f]{40}$'),
  app_url text,
  failure text,
  events jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (project_id, owner_id) REFERENCES projects (id, owner_id) ON DELETE CASCADE,
  CHECK ((status = 'ready') = (app_url IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS deployments_recent ON deployments (owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS deployments_queue ON deployments (created_at) WHERE status = 'queued';
CREATE UNIQUE INDEX IF NOT EXISTS one_active_deployment_per_user
  ON deployments (owner_id) WHERE status IN ('queued', 'running');

COMMIT;
