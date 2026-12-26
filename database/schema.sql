BEGIN;

CREATE TABLE users (
  github_id bigint PRIMARY KEY CHECK (github_id > 0),
  github_login text NOT NULL,
  display_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE oauth_attempts (
  state_hash text PRIMARY KEY,
  verifier_hash text NOT NULL,
  expires_at timestamptz NOT NULL
);

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  github_id bigint NOT NULL REFERENCES users(github_id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

CREATE TABLE projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id bigint NOT NULL REFERENCES users(github_id) ON DELETE CASCADE,
  repository_url text NOT NULL,
  template_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_id, repository_url, template_key)
);

CREATE INDEX oauth_attempt_expiry ON oauth_attempts (expires_at);
CREATE INDEX session_expiry ON sessions (expires_at);
CREATE INDEX sessions_by_user ON sessions (github_id);
CREATE INDEX projects_by_owner_and_date ON projects (owner_id, created_at DESC);

COMMIT;
