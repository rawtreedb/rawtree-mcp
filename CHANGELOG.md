# Changelog

## 0.4.12

- `run-query` accepts `parameters` to bind values to `{name:Type}` placeholders in read queries and `INSERT ... SELECT`, instead of interpolating them into the SQL.
- Add `run-workflow` to execute a saved workflow once with optional placeholder `parameters` and an `idempotency_key`. Scheduled workflows reject parameterized SQL.
- Add `list-workflow-runs`, `cancel-workflow-run`, and `list-workflow-logs` to follow, stop, and debug workflow runs.

## 0.4.11

- `list-clusters` now returns healthy clusters when a regional proxy responds with HTTP 403. Check `unavailable_regions` for regions to retry. [Example request and response](https://github.com/rawtreedb/rawtree-mcp/pull/59).

## 0.4.10

- Select the organization and cluster with `X-RawTree-Organization-Id` and `X-RawTree-Cluster-Id` headers instead of query parameters. Names are resolved to IDs in the client, API keys resolve names against their own organization and cluster, and the cluster tools accept a name or ID.
- Accept a default cluster at startup.
- Ask to retry cluster name lookups during partial regional outages.
- Document that API keys list their bound organization.

## 0.4.9

- Document HTTP handler DDL in `run-query`, including admin permissions, supported syntax, cluster scope, and empty results.
- Document `run-query` support for TRUNCATE, CACHE INTO, S3 exports, table TTL, and table settings, including the write-only TRUNCATE permission exception.

## 0.4.8

- Use the canonical `/v1/api-keys` endpoints for API key management. `delete-api-key` now requires the key UUID in `id`; the `idOrApiKey` input and token-based deletion are no longer supported.
- Expose table TTL and engine settings in `create-table` and `update-table`, and document configuration in table responses. Updates change one configuration field per call; TTL removal and settings resets are not supported by this route.

## 0.4.7

- Support NATS JetStream in `create-connector` and `add-connector-destination`, with native stream/consumer fields, password/token/NKey authentication, standard TLS, and optional batching. Existing Kafka payloads remain supported.
- Fix `get-connector-metrics` to query `/v1/metrics` with a connector ID filter and bounded time window, returning raw stored observations without integer precision loss.

## 0.4.4

- Use the organization-scoped catalog at `GET /v1/regions` for `list-regions`, cluster discovery, and explicit region selection.

## 0.4.3

- Add `create-service-account` and `list-service-accounts` for organization admins using user sessions or OAuth. Hosted MCP requires the Platform OAuth create/list support; API keys cannot manage service accounts.

- Discover user-authenticated clusters across enabled regional deployments and route requests to their public API hosts. Preserve authoritative regional metadata over gateway duplicates. Bound regional discovery to five seconds per deployment, return healthy clusters with `unavailable_regions` during partial outages, and safely retry routing for undiscovered clusters after recovery. Authentication failures and total outages remain errors.

- Add Slack workflow sinks: `{ "type": "slack", "settings": { "integration_id", "channel_name" | "channel_id" } }`. Names are resolved to channel IDs on every save; saved Slack sinks return both `channel_id` and `channel_name`.

- Add `list-integrations` and `list-slack-channels` to look up Slack integrations and channels. Both require a user credential such as OAuth. `list-slack-channels` searches channels with an optional `name`. `list-integrations` returns a `settings_url` derived from the API URL: `https://rawtree.com` for hosted APIs (`https://rawtree.dev` for development ones), the API's origin otherwise.

## 0.4.2

- Replace workflow `enabled` and `interval_seconds` with `schedule: { cron, enabled }` and add `description`, matching the Platform cron workflow API. `schedule: null` creates or converts to a manual-only workflow. Tool descriptions now document the returned `schedule.next_run_at` and HTTP sink `url`.

## 0.4.1

- Add `list-regions` and optional `regionId` for cluster creation, size discovery, and S3 verification. Route these requests to the selected deployment and retain `region_id` in the create body. Unavailable regions fail before creation; omitted selection keeps the default backend.

## 0.4.0

- Resolve deployment routing headers from cluster metadata for session and OAuth requests. API keys retain their embedded routing; missing metadata preserves the default public region fallback.

## 0.3.6

- Add `query-format` using `POST /v1/query-format`, preserving complete SQL input/output and forwarding MCP cancellation. Requires the Platform query-format endpoint; formatting never executes SQL.
- Allow MCP requests up to 51 MiB over HTTP and stdio for large SQL documents, including envelope overhead; the API retains its 50 MiB JSON limit.

## 0.3.5

- Add `list-workflows`, `get-workflow`, `create-workflow`, `update-workflow`, and `delete-workflow` with explicit organization/cluster scope and `interval_seconds`. Admin API keys and authorized OAuth callers can manage scheduled SQL and HTTP/table destinations.

## 0.3.4

- Support optional `expires_at` on API-key creation and document expiration in create/list results. Omitted or null expiration means never; the backend validates the timestamp.

## 0.3.3

- Use a single comma-separated SQL expression string for table sorting keys on create and update, including scalar functions.
- Remove per-table S3 storage from `create-table`; customer-owned S3 is configured on the cluster or the database.
- Add an optional sorting key to `create-table`, report it from `describe-table`, and add `update-table` for changing it later.

## 0.3.2

- Add tools to create, inspect, monitor, pause, resume, and extend managed Kafka connectors.
- Add `create-table` with optional per-table customer-owned S3 storage and expose the public `tableBucketPrefix` cluster setting.
- Add optional idle timeout configuration to `create-cluster` and a new `update-cluster` tool for changing it later.
- Add `list-cluster-sizes` and align `create-cluster` with the frontend's explicit minimum/maximum vertical autoscaling model.
- Add cluster-scoped tools to list, install, and uninstall apps.
- Add organization-scoped tools to list, invite, update, and remove members.
- Remove the unnecessary `check-health` and `get_database` tools.
- Simplify `insert-json` to accept only raw JSON objects and arrays.
- Add confirmation-instruction-based `delete-database` for removing a database and its data.
- Add `list-clusters` and `create-cluster` tools with explicit client confirmation instructions.
- Add `pause-cluster` and `resume-cluster` tools with explicit client confirmation instructions.
- Add read-only `get-cluster` tool for checking one cluster's lifecycle status.
- Bind the default fetch implementation to the runtime global so API calls work in Cloudflare Workers.
- Add MCP 2026-07-28 stateless protocol support while preserving legacy initialize-handshake clients over stdio and HTTP.

## 0.2.1

- Add database and organization query scoping with `--database`, `--org`, `RAWTREE_DATABASE`, and `RAWTREE_ORG`.
- Document `--api-url` and `RAWTREE_API_URL`, and update `.env.example` to the canonical `RAWTREE_API_URL`/`RAWTREE_DATABASE` names.

## 0.2.0

- Remove non-public scoped route support.
- Use `--api-key` and `RAWTREE_API_KEY` as the public API-key configuration surface.
- Keep `--api-url` as a private, undocumented override for internal and development use.
- Rename `delete-api-key` input from `idOrToken` to `idOrApiKey`.

## 0.1.0

- Initial RawTree MCP server with stdio and Streamable HTTP transports.
- Add tools for querying, ingesting, inspecting logs, managing tables, managing API keys, and database workflows.
