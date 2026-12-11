import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { RawTreeClient } from '../client.js';
import { clusterScopeInput, jsonResult, slackChannelName } from './common.js';

const id = z
  .uuid()
  .describe(
    'Workflow ID returned by list-workflows, get-workflow, or create-workflow.',
  );
const identifier = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/);
const httpSettings = z.strictObject({
  url: z
    .url()
    .describe('Write-only sink URL. The API validates allowed origins.'),
  headers: z.record(z.string(), z.string()).optional(),
});
const tableFields = {
  type: z.literal('table'),
  settings: z.strictObject({ database: identifier, table: identifier }),
};
const integrationId = z
  .uuid()
  .describe(
    'Slack integration connected to the organization, from list-integrations. list-integrations needs a user credential such as OAuth; with an API key, reuse the integration_id of an existing Slack sink or ask the user for it.',
  );
const slackFields = {
  type: z.literal('slack'),
  settings: z
    .union([
      z.strictObject({
        integration_id: integrationId,
        channel_name: slackChannelName.describe(
          'Slack channel name, such as #alerts. Resolved to its channel ID on every save.',
        ),
      }),
      z.strictObject({
        integration_id: integrationId,
        channel_id: z
          .string()
          .regex(/^[A-Z0-9]{2,64}$/)
          .describe(
            'Slack channel ID, such as C0123456789. Send back the saved channel_id to keep an existing sink without a Slack lookup.',
          ),
      }),
    ])
    .describe(
      'integration_id and exactly one of channel_name or channel_id. The RawTree app must be a member of private channels.',
    ),
};
const newSink = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('http'), settings: httpSettings }),
  z.strictObject(tableFields),
  z.strictObject(slackFields),
]);
const sink = z.union([
  newSink,
  z.strictObject({
    type: z.literal('http'),
    id: z.uuid(),
    settings: httpSettings
      .extend({
        url: httpSettings.shape.url.optional(),
        headers: z.record(z.string(), z.string().nullable()).optional(),
      })
      .optional(),
  }),
  z.strictObject({ ...tableFields, id: z.uuid() }),
  z.strictObject({ ...slackFields, id: z.uuid() }),
]);
const workflowQuery = z.strictObject({
  database: identifier.describe(
    'Database where the saved SQL executes; never inherited from the MCP default database.',
  ),
  sql: z
    .string()
    .refine((value) => value.trim().length > 0, 'SQL is required.')
    .describe(
      'Read query or INSERT INTO ... SELECT ... SQL. The API validates supported statements.',
    ),
});
const description = z
  .string()
  .max(1000)
  .describe(
    'Free-form text. The API trims it and stores blank values as null.',
  );
const cron = z
  .string()
  .trim()
  .min(1)
  .max(1024)
  .describe(
    'UTC cron: `minute hour day-of-month month day-of-week`, with an optional leading seconds field. Fields accept *, values, a-b ranges, /step, and comma lists; day of week is 0-7 with 0 and 7 as Sunday. Example: "*/30 * * * * *" runs every 30 seconds. The API validates the expression.',
  );
const scheduleEnabled = z
  .boolean()
  .optional()
  .describe('False pauses automatic runs without removing the schedule.');
const definitionFields = {
  name: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/),
  query: workflowQuery,
};
const auth =
  'Requires an admin API key bound to the selected organization and cluster, or OAuth. Organization members may read; organization admins may create, update, or delete. Workflows execute with organization credentials and continue after the creating key is revoked or expires.';
const result =
  'Returns the workflow object: id, name, description, query, schedule, revision, created_at, updated_at, and sinks. The query object contains database and sql. schedule is null for manual-only workflows; otherwise it contains cron, enabled, and next_run_at (null while paused). Each sink has id, type, and settings. HTTP settings contain url (null when unreadable), url_configured, and header_names; header values are never returned. Table settings contain database and table. Slack settings contain integration_id, channel_id, and channel_name, resolved from Slack when the sink was saved.';

export function addWorkflowTools(server: McpServer, rawtree: RawTreeClient) {
  // These API routes require both names even for API-key callers.
  const scope = z
    .strictObject(clusterScopeInput({ requireExplicitScope: true }))
    .required();
  const selected = scope.extend({ id });
  const create = scope.extend({
    ...definitionFields,
    description: description.optional(),
    schedule: z
      .strictObject({ cron, enabled: scheduleEnabled })
      .nullable()
      .optional()
      .describe(
        'Omit for the default schedule, "* * * * * *" (every second), enabled. null creates a manual-only workflow. enabled defaults to true.',
      ),
    sinks: z
      .array(newSink)
      .max(5)
      .optional()
      .describe(
        'Up to five sinks. Omit for none. New HTTP sinks require settings.url. Slack sinks post a summary and a preview of the result rows through an organization Slack integration from list-integrations. Give the channel as channel_name (such as "#alerts"), or as channel_id; search channels with list-slack-channels and name. A name is resolved to its channel ID on every save, and only the ID is stored. Each Slack sink must use a distinct integration and channel. All sink IDs are assigned by the API.',
      ),
  });
  const update = create
    .omit({
      name: true,
      description: true,
      query: true,
      schedule: true,
      sinks: true,
    })
    .extend({
      id,
      name: definitionFields.name.optional(),
      description: description
        .nullable()
        .optional()
        .describe('Omit to preserve the description; null or blank clears it.'),
      query: workflowQuery
        .partial()
        .optional()
        .describe(
          'Omit to preserve the query. Omitted database or sql fields retain their saved values.',
        ),
      schedule: z
        .strictObject({ cron: cron.optional(), enabled: scheduleEnabled })
        .nullable()
        .optional()
        .describe(
          'Omit to preserve the schedule; null makes the workflow manual-only. Omitted cron or enabled keep their saved values. cron is required when scheduling a manual-only workflow.',
        ),
      sinks: z
        .array(sink)
        .max(5)
        .optional()
        .describe(
          'Replaces the entire list. Omit to preserve it; [] removes all. Preserve IDs when editing. Existing HTTP sinks may omit settings, settings.url, or settings.headers to retain them; table and Slack sinks always require settings. To keep an existing Slack sink unchanged without a Slack lookup, send back its saved integration_id and channel_id, not channel_name. Within a supplied settings.headers map, null preserves a stored value; omitted header names are removed.',
        ),
    })
    .refine(
      ({ name, description, query, schedule, sinks }) =>
        schedule === null ||
        [
          name,
          description,
          query?.database,
          query?.sql,
          schedule?.cron,
          schedule?.enabled,
          sinks,
        ].some((value) => value !== undefined),
      'Supply at least one workflow field to update.',
    );

  server.registerTool(
    'list-workflows',
    {
      title: 'List Workflows',
      description: `List all workflows in one cluster across databases. Returns { workflows: [...] } with complete workflow objects; no pagination. ${result} ${auth}`,
      inputSchema: scope,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async (scope) => jsonResult(await rawtree.listWorkflows(scope)),
  );

  server.registerTool(
    'get-workflow',
    {
      title: 'Get Workflow',
      description: `Read a workflow and its current schedule configuration. ${result} ${auth}`,
      inputSchema: selected,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async ({ id, ...scope }) =>
      jsonResult(await rawtree.getWorkflow(id, scope)),
  );

  server.registerTool(
    'create-workflow',
    {
      title: 'Create Workflow',
      description: `Create a scheduled SQL workflow. Requires name and query (database and sql). Defaults: schedule={ cron: "* * * * * *", enabled: true }, sinks=[]. An enabled schedule starts recurring SQL execution and sink delivery; use schedule.enabled=false to create it paused, or schedule=null for manual-only. SQL may write rows through INSERT SELECT. Creation is not idempotent: reconcile an uncertain result with list-workflows before retrying. ${result} ${auth}`,
      inputSchema: create,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
      },
    },
    async ({ organization, cluster, ...input }) =>
      jsonResult(
        await rawtree.createWorkflow(input, { organization, cluster }),
      ),
  );

  server.registerTool(
    'update-workflow',
    {
      title: 'Update Workflow',
      description: `Update only supplied fields of an existing workflow; at least one changed field is required. Omitted fields remain unchanged. Set schedule.enabled=false to pause or schedule.enabled=true to resume; set schedule.cron to change the cadence. Supplying sinks replaces the whole list and may remove delivery targets. Read get-workflow before editing sinks so you can preserve their IDs. Already buffered deliveries can continue after pausing. ${result} ${auth}`,
      inputSchema: update,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
      },
    },
    async ({ organization, cluster, id, ...input }) =>
      jsonResult(
        await rawtree.updateWorkflow(id, input, { organization, cluster }),
      ),
  );

  server.registerTool(
    'delete-workflow',
    {
      title: 'Delete Workflow',
      description: `Delete a workflow definition and its schedule, stopping future evaluations. Does not undo previous SQL writes or completed deliveries. Returns { id, deleted: true } only after the API confirms deletion. ${auth}`,
      inputSchema: selected,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
      },
    },
    async ({ id, ...scope }) => {
      await rawtree.deleteWorkflow(id, scope);
      return jsonResult({ id, deleted: true });
    },
  );

  const runId = z
    .uuid()
    .describe('Run ID from run-workflow or list-workflow-runs.');
  const parameterValues = z.record(
    z.string(),
    z.union([z.string(), z.number(), z.boolean()]),
  );

  server.registerTool(
    'run-workflow',
    {
      title: 'Run Workflow',
      description: `Execute a saved workflow once, independently of its schedule; the schedule is not changed. parameters bind values to the workflow SQL's {name:Type} placeholders for this run only: strings, numbers, or booleans, parsed as each placeholder's type. An omitted Nullable placeholder is NULL; any other omitted placeholder fails the run. Scheduled workflows reject parameterized SQL, so run those on demand or make the workflow manual-only. Returns { id, workflow_id, query_id, source } when the run is accepted; acceptance does not mean the query or sink deliveries have finished, so poll list-workflow-runs with run_id. Pass the same idempotency_key to recover the same run after a timeout. ${auth}`,
      inputSchema: selected.extend({
        parameters: parameterValues
          .optional()
          .describe('Placeholder values keyed by name, at most 100.'),
        idempotency_key: z
          .string()
          .regex(/^[\x21-\x7e]{1,128}$/)
          .optional()
          .describe(
            'Retry key of 1 to 128 visible ASCII characters without spaces, scoped to this workflow.',
          ),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
      },
    },
    async ({ organization, cluster, id, parameters, idempotency_key }) =>
      jsonResult(
        await rawtree.runWorkflow(
          id,
          { parameters, idempotencyKey: idempotency_key },
          { organization, cluster },
        ),
      ),
  );

  server.registerTool(
    'list-workflow-runs',
    {
      title: 'List Workflow Runs',
      description: `List manual and scheduled runs of a workflow. Active runs come first, then finished runs by descending finish time. A run stays running until every sink it handed rows to reports delivery, and fails if a delivery failed or is unconfirmed after 65 minutes. Visibility is eventually consistent, so a just-started run may not appear yet. Pass run_id to look up one run, or cursor (the next_cursor of a previous page) to continue; not both. Organization members may read.`,
      inputSchema: selected.extend({
        limit: z.number().int().min(1).max(100).optional(),
        cursor: z.string().optional(),
        run_id: runId.optional(),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async ({ organization, cluster, id, limit, cursor, run_id }) =>
      jsonResult(
        await rawtree.listWorkflowRuns(
          id,
          { limit, cursor, run_id },
          { organization, cluster },
        ),
      ),
  );

  server.registerTool(
    'cancel-workflow-run',
    {
      title: 'Cancel Workflow Run',
      description: `Request cancellation of one manual or scheduled run without changing the workflow's schedule. Acceptance is asynchronous and does not undo completed writes. Repeating the request is safe; already canceled runs are accepted and other finished runs fail with a conflict. Returns { id, run_id, cancel_requested: true }. ${auth}`,
      inputSchema: selected.extend({ run_id: runId }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
      },
    },
    async ({ organization, cluster, id, run_id }) => {
      await rawtree.cancelWorkflowRun(id, run_id, { organization, cluster });
      return jsonResult({ id, run_id, cancel_requested: true });
    },
  );

  server.registerTool(
    'list-workflow-logs',
    {
      title: 'List Workflow Logs',
      description: `List workflow execution and sink delivery logs, with outcome, error code, message and hint, row counts, and durations per event. Defaults to the last 24 hours; the range may span at most seven days. Returns { logs, next_cursor, from, to }; pass next_cursor as cursor for the next page. Organization members may read.`,
      inputSchema: selected.extend({
        from: z
          .number()
          .int()
          .optional()
          .describe('Inclusive start in Unix milliseconds.'),
        to: z
          .number()
          .int()
          .optional()
          .describe('Exclusive end in Unix milliseconds.'),
        cursor: z.string().optional(),
        limit: z.number().int().min(1).max(200).optional(),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    async ({ organization, cluster, id, from, to, cursor, limit }) =>
      jsonResult(
        await rawtree.listWorkflowLogs(
          id,
          { from, to, cursor, limit },
          { organization, cluster },
        ),
      ),
  );
}
