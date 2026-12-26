\getenv app_password APP_DB_PASSWORD
BEGIN;
CREATE ROLE collegedeploy LOGIN PASSWORD :'app_password';
REVOKE CONNECT, TEMPORARY ON DATABASE collegedeploy FROM PUBLIC;
GRANT CONNECT ON DATABASE collegedeploy TO collegedeploy;
GRANT USAGE ON SCHEMA public TO collegedeploy;
GRANT SELECT, INSERT, UPDATE ON users TO collegedeploy;
GRANT SELECT, INSERT, DELETE ON oauth_attempts, sessions TO collegedeploy;
GRANT SELECT ON projects TO collegedeploy;
COMMIT;
