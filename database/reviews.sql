CREATE TABLE IF NOT EXISTS reviews (
  deployment_id uuid PRIMARY KEY REFERENCES deployments(id) ON DELETE CASCADE,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  functionality integer CHECK (functionality BETWEEN 0 AND 10),
  reliability integer CHECK (reliability BETWEEN 0 AND 10),
  documentation integer CHECK (documentation BETWEEN 0 AND 10),
  reviewer_id bigint REFERENCES users(github_id)
);
GRANT SELECT, INSERT, UPDATE ON reviews TO collegedeploy;
GRANT SELECT ON reviews TO collegedeploy_worker;
-- PostgreSQL requires UPDATE on at least one column to lock a deployment during submission.
GRANT UPDATE (updated_at) ON deployments TO collegedeploy;

ALTER TABLE deployments ADD COLUMN IF NOT EXISTS cleanup_at timestamptz;
ALTER TABLE deployments ADD COLUMN IF NOT EXISTS cleaned_at timestamptz;
ALTER TABLE deployments DROP CONSTRAINT IF EXISTS deployments_status_check;
ALTER TABLE deployments ADD CONSTRAINT deployments_status_check
  CHECK (status IN ('queued', 'running', 'ready', 'failed', 'expired'));
