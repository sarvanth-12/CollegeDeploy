\getenv worker_password DEPLOY_WORKER_DB_PASSWORD
BEGIN;
SELECT 'CREATE ROLE collegedeploy_worker LOGIN'
  WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'collegedeploy_worker') \gexec
ALTER ROLE collegedeploy_worker PASSWORD :'worker_password';
GRANT CONNECT ON DATABASE collegedeploy TO collegedeploy_worker;
GRANT USAGE ON SCHEMA public TO collegedeploy_worker;
GRANT SELECT, INSERT ON deployments TO collegedeploy;
GRANT INSERT, UPDATE (repository_url) ON projects TO collegedeploy;
GRANT SELECT ON projects TO collegedeploy_worker;
GRANT SELECT, UPDATE ON deployments TO collegedeploy_worker;
COMMIT;
