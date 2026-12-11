import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RawTreeClient } from '../../src/client.js';
import { createMcpServer } from '../../src/server.js';
import { expectTenantHeaders, scope } from '../fixtures.js';

const id = '00000000-0000-4000-8000-000000000001';
const sinkId = '00000000-0000-4000-8000-000000000002';
const integrationId = '00000000-0000-4000-8000-000000000003';
const slack = { integration_id: integrationId, channel_id: 'C0123456789' };
const input = {
  name: 'recent-events',
  query: { database: 'analytics', sql: ' SELECT 1 AS value;\n' },
};
const workflow = {
  ...input,
  id,
  description: null,
  schedule: { cron: '*/30 * * * * *', enabled: false, next_run_at: null },
  revision: 1,
  sinks: [
    {
      type: 'http',
      id: sinkId,
      settings: {
        url: 'https://example.com/events',
        url_configured: true,
        header_names: ['Authorization'],
      },
    },
    {
      type: 'slack',
      id: '00000000-0000-4000-8000-000000000004',
      settings: { ...slack, channel_name: 'alerts' },
    },
  ],
  created_at: '2026-10-05T10:00:00Z',
  updated_at: '2026-10-05T10:00:00Z',
};
const names = [
  'list-workflows',
  'get-workflow',
  'create-workflow',
  'update-workflow',
  'delete-workflow',
];
const runNames = [
  'run-workflow',
  'list-workflow-runs',
  'cancel-workflow-run',
  'list-workflow-logs',
];
const runId = '00000000-0000-4000-8000-000000000009';
const apiUrl = 'https://api.rawtree.com/v1/workflows';
const query = '';
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
const content = (body: unknown) => [
  { type: 'text', text: JSON.stringify(body, null, 2) },
];

describe('workflow MCP tools', () => {
  const closeables: Array<{ close(): Promise<void> }> = [];
  afterEach(async () => {
    await Promise.all(closeables.splice(0).map((c) => c.close()));
  });

  async function connect(
    responses: Response[] = [],
    requireExplicitScope = true,
    apiKey = 'rt_admin_test',
  ) {
    const fetchFn = vi.fn<typeof fetch>(async () => {
      const response = responses.shift();
      if (!response) throw new Error('Unexpected API request.');
      return response;
    });
    const rawtree = new RawTreeClient({
      apiKey,
      database: 'must_not_leak',
      organization: '00000000-0000-4000-8000-0000000000c1',
      cluster: '00000000-0000-4000-8000-0000000000d1',
      fetchFn,
    });
    const server = createMcpServer(rawtree, { requireExplicitScope });
    const client = new Client({ name: 'workflow-test', version: '0.0.0' });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    closeables.push(client, server);
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return { client, fetchFn };
  }

  it.each([
    true,
    false,
  ])('advertises all five tools with explicit scope, cron schedules, and effect annotations (%s)', async (explicit) => {
    const { client } = await connect([], explicit);
    const { tools } = await client.listTools();
    for (const name of names) {
      const tool = tools.find((t) => t.name === name);
      expect(tool).toBeDefined();
      expect(tool?.inputSchema.required).toEqual(
        expect.arrayContaining(['organization', 'cluster']),
      );
      expect(tool?.inputSchema.additionalProperties).toBe(false);
      expect(tool?.inputSchema.properties).not.toHaveProperty('interval_ms');
      expect(tool?.inputSchema.properties).not.toHaveProperty(
        'interval_seconds',
      );
      expect(tool?.inputSchema.properties).not.toHaveProperty('enabled');
      expect(tool?.inputSchema.properties).not.toHaveProperty('database');
      expect(tool?.inputSchema.properties).not.toHaveProperty('sql');
      if (name === 'create-workflow' || name === 'update-workflow') {
        expect(tool?.inputSchema.properties).toHaveProperty('query');
        expect(tool?.inputSchema.properties).toHaveProperty('schedule');
        expect(tool?.inputSchema.properties).toHaveProperty('description');
      }
      const read = name === 'list-workflows' || name === 'get-workflow';
      expect(tool?.annotations).toMatchObject({
        readOnlyHint: read,
        destructiveHint: !read,
        idempotentHint: read || name === 'delete-workflow',
      });
    }
    expect(
      tools.filter((t) => t.name.includes('workflow')).map((t) => t.name),
    ).toEqual([...names, ...runNames]);
    expect(tools.some((t) => t.name.includes('trigger'))).toBe(false);
    const create = tools.find((t) => t.name === 'create-workflow');
    expect(create?.inputSchema.required).toEqual([
      'organization',
      'cluster',
      'name',
      'query',
    ]);
    expect(
      tools.find((t) => t.name === 'update-workflow')?.inputSchema.required,
    ).toEqual(['organization', 'cluster', 'id']);
  });

  it('starts a run with parameters and an idempotency key', async () => {
    const accepted = {
      id: runId,
      workflow_id: id,
      query_id: 'q1',
      source: 'manual',
    };
    const { client, fetchFn } = await connect([json(accepted, 202)]);
    const result = await client.callTool({
      name: 'run-workflow',
      arguments: {
        ...scope,
        id,
        parameters: { n: 3, tenant: 'a' },
        idempotency_key: 'retry-1',
      },
    });
    expect(result.content).toEqual(content(accepted));
    const [url, init] = fetchFn.mock.calls[0];
    expect(String(url)).toBe(`${apiUrl}/${id}/runs`);
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({
      parameters: { n: 3, tenant: 'a' },
    });
    expect(new Headers(init?.headers).get('Idempotency-Key')).toBe('retry-1');
  });

  it('starts a run without a body when there are no parameters', async () => {
    const { client, fetchFn } = await connect([json({ id: runId }, 202)]);
    await client.callTool({
      name: 'run-workflow',
      arguments: { ...scope, id },
    });
    const [, init] = fetchFn.mock.calls[0];
    expect(init?.body).toBeUndefined();
    expect(new Headers(init?.headers).has('Idempotency-Key')).toBe(false);
  });

  it('lists runs and logs with their query filters', async () => {
    const page = { runs: [], next_cursor: null };
    const logs = { logs: [], next_cursor: null, from: 1, to: 2 };
    const { client, fetchFn } = await connect([json(page), json(logs)]);
    await client.callTool({
      name: 'list-workflow-runs',
      arguments: { ...scope, id, run_id: runId, limit: 5 },
    });
    await client.callTool({
      name: 'list-workflow-logs',
      arguments: { ...scope, id, from: 1, to: 2, limit: 10 },
    });
    const runsUrl = new URL(String(fetchFn.mock.calls[0][0]));
    expect(runsUrl.pathname).toBe(`/v1/workflows/${id}/runs`);
    expect(Object.fromEntries(runsUrl.searchParams)).toMatchObject({
      run_id: runId,
      limit: '5',
    });
    const logsUrl = new URL(String(fetchFn.mock.calls[1][0]));
    expect(logsUrl.pathname).toBe(`/v1/workflows/${id}/logs`);
    expect(Object.fromEntries(logsUrl.searchParams)).toMatchObject({
      from: '1',
      to: '2',
      limit: '10',
    });
  });

  it('confirms cancellation after an empty 202', async () => {
    const { client, fetchFn } = await connect([
      new Response(null, { status: 202 }),
    ]);
    const result = await client.callTool({
      name: 'cancel-workflow-run',
      arguments: { ...scope, id, run_id: runId },
    });
    expect(result.content).toEqual(
      content({ id, run_id: runId, cancel_requested: true }),
    );
    const [url, init] = fetchFn.mock.calls[0];
    expect(String(url)).toContain(`/v1/workflows/${id}/runs/${runId}/cancel`);
    expect(init?.method).toBe('POST');
  });

  it('lists and gets complete objects without inheriting the default database', async () => {
    const { client, fetchFn } = await connect([
      json({ workflows: [workflow] }),
      json(workflow),
    ]);
    expect(
      await client.callTool({ name: 'list-workflows', arguments: scope }),
    ).toMatchObject({ content: content({ workflows: [workflow] }) });
    expect(
      await client.callTool({
        name: 'get-workflow',
        arguments: { ...scope, id },
      }),
    ).toMatchObject({ content: content(workflow) });
    expect(fetchFn.mock.calls.map(([url]) => String(url))).toEqual([
      `${apiUrl}${query}`,
      `${apiUrl}/${id}${query}`,
    ]);
    expect(fetchFn.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(
      true,
    );
  });

  it.each([
    'rt_admin_test',
    'oauth_test',
  ])('creates using the supplied credential and leaves omitted defaults to the backend (%s)', async (credential) => {
    const { client, fetchFn } = await connect(
      [json(workflow, 201)],
      true,
      credential,
    );
    expect(
      await client.callTool({
        name: 'create-workflow',
        arguments: { ...scope, ...input },
      }),
    ).toMatchObject({ content: content(workflow) });
    expect(String(fetchFn.mock.calls[0][0])).toBe(`${apiUrl}${query}`);
    expectTenantHeaders(fetchFn.mock.calls[0][1]);
    expect(fetchFn.mock.calls[0][1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify(input),
      headers: { Authorization: `Bearer ${credential}` },
    });
  });

  it('sends new sink header values only in the request', async () => {
    const sinks = [
      {
        type: 'http',
        settings: {
          url: 'https://example.com/events',
          headers: { Authorization: 'Bearer synthetic-secret' },
        },
      },
      { type: 'table', settings: { database: 'default', table: 'alerts' } },
      { type: 'slack', settings: slack },
      {
        type: 'slack',
        settings: { integration_id: integrationId, channel_name: '#alerts' },
      },
    ];
    const { client, fetchFn } = await connect([json(workflow, 201)]);
    const result = await client.callTool({
      name: 'create-workflow',
      arguments: {
        ...scope,
        ...input,
        description: 'Recent events',
        schedule: { cron: '0 0 * * *', enabled: false },
        sinks,
      },
    });
    expect(result).toMatchObject({ content: content(workflow) });
    expect(JSON.stringify(result)).not.toContain('synthetic-secret');
    expect(JSON.parse(String(fetchFn.mock.calls[0][1]?.body))).toEqual({
      ...input,
      description: 'Recent events',
      schedule: { cron: '0 0 * * *', enabled: false },
      sinks,
    });
  });

  it('creates a manual-only workflow with a null schedule', async () => {
    const { client, fetchFn } = await connect([
      json({ ...workflow, schedule: null }, 201),
    ]);
    await client.callTool({
      name: 'create-workflow',
      arguments: { ...scope, ...input, schedule: null },
    });
    expect(JSON.parse(String(fetchFn.mock.calls[0][1]?.body))).toEqual({
      ...input,
      schedule: null,
    });
  });

  it.each([
    { schedule: { enabled: false } },
    { schedule: { enabled: true } },
    { schedule: { cron: '* * * * * *' } },
    { schedule: { cron: '0 9 * * 1-5', enabled: true } },
    { schedule: null },
    { description: 'Hourly rollup' },
    { description: null },
    { query: { sql: 'INSERT INTO alerts SELECT 1 AS value' } },
    { name: 'renamed' },
    { query: { database: 'other' } },
    { sinks: [] },
    { sinks: [{ type: 'http', id: sinkId }] },
    { sinks: [{ type: 'http', id: sinkId, settings: {} }] },
    { sinks: [{ type: 'http', id: sinkId, settings: { headers: {} } }] },
    {
      sinks: [
        {
          type: 'http',
          id: sinkId,
          settings: { headers: { Authorization: null, 'X-New': 'value' } },
        },
      ],
    },
    {
      sinks: [
        {
          type: 'table',
          id: sinkId,
          settings: { database: 'other', table: 'alerts' },
        },
      ],
    },
    { sinks: [{ type: 'http', settings: { url: 'https://example.com/new' } }] },
    { sinks: [{ type: 'slack', settings: slack }] },
    {
      sinks: [
        {
          type: 'slack',
          id: sinkId,
          settings: { integration_id: integrationId, channel_name: 'alerts' },
        },
      ],
    },
    {
      sinks: [
        {
          type: 'slack',
          id: sinkId,
          settings: { ...slack, channel_id: 'C9876543210' },
        },
      ],
    },
  ])('PATCH preserves omitted fields and forwards exactly the requested change: %j', async (patch) => {
    const saved = { ...workflow, revision: 2 };
    const { client, fetchFn } = await connect([json(saved)]);
    expect(
      await client.callTool({
        name: 'update-workflow',
        arguments: { ...scope, id, ...patch },
      }),
    ).toMatchObject({ content: content(saved) });
    expect(String(fetchFn.mock.calls[0][0])).toBe(`${apiUrl}/${id}${query}`);
    expect(fetchFn.mock.calls[0][1]?.method).toBe('PATCH');
    expect(JSON.parse(String(fetchFn.mock.calls[0][1]?.body))).toEqual(patch);
  });

  it('returns deleted=true only after a confirmed empty 204 response', async () => {
    const { client, fetchFn } = await connect([
      new Response(null, { status: 204 }),
    ]);
    expect(
      await client.callTool({
        name: 'delete-workflow',
        arguments: { ...scope, id },
      }),
    ).toMatchObject({ content: content({ id, deleted: true }) });
    expect(String(fetchFn.mock.calls[0][0])).toBe(`${apiUrl}/${id}${query}`);
    expect(fetchFn.mock.calls[0][1]?.method).toBe('DELETE');
  });

  it.each([
    ...[
      { interval_seconds: 60 },
      { enabled: false },
      { schedule: {} },
      { schedule: { enabled: true } },
      { schedule: { cron: '  ' } },
      { schedule: { cron: 60 } },
      { schedule: { cron: '* * * * *', interval_seconds: 60 } },
      { description: null },
      { description: 'x'.repeat(1001) },
    ].map((fields) => ({
      name: 'create-workflow',
      args: { ...input, ...fields },
    })),
    { name: 'create-workflow', args: { ...input, query: { sql: 'SELECT 1' } } },
    { name: 'create-workflow', args: { ...input, id } },
    { name: 'create-workflow', args: { ...input, query: undefined } },
    {
      name: 'create-workflow',
      args: { ...input, database: 'default', sql: 'SELECT 1' },
    },
    { name: 'update-workflow', args: { id, sql: 'SELECT 1' } },
    { name: 'update-workflow', args: { id, query: {} } },
    { name: 'update-workflow', args: { id, query: { typo: 'SELECT 1' } } },
    {
      name: 'create-workflow',
      args: { ...input, query: { ...input.query, sql: '  ' } },
    },
    {
      name: 'create-workflow',
      args: { ...input, sinks: [{ type: 'http' }] },
    },
    {
      name: 'create-workflow',
      args: {
        ...input,
        sinks: [
          {
            type: 'http',
            id: sinkId,
            settings: { url: 'https://example.com' },
          },
        ],
      },
    },
    {
      name: 'create-workflow',
      args: {
        ...input,
        sinks: [
          {
            type: 'http',
            settings: {
              url: 'https://example.com',
              headers: { Authorization: null },
            },
          },
        ],
      },
    },
    {
      name: 'create-workflow',
      args: {
        ...input,
        sinks: Array.from({ length: 6 }, () => ({
          type: 'table',
          settings: { database: 'default', table: 'alerts' },
        })),
      },
    },
    ...[
      { type: 'http', url: 'https://example.com/events' },
      { type: 'table', database: 'default', table: 'events' },
      {
        type: 'http',
        settings: { url: 'https://example.com/events', table: 'events' },
      },
      {
        type: 'table',
        settings: { database: 'default', table: 'events', headers: {} },
      },
      { type: 'http', id: sinkId, settings: null },
      { type: 'slack', settings: { integration_id: integrationId } },
      { type: 'slack', settings: { ...slack, channel_id: '#alerts' } },
      { type: 'slack', settings: { ...slack, channel_id: 'c0123456789' } },
      { type: 'slack', settings: { ...slack, integration_id: 'slack' } },
      { type: 'slack', settings: { ...slack, channel_name: 'alerts' } },
      ...['', '#', ' ', 'a'.repeat(81)].map((channel_name) => ({
        type: 'slack',
        settings: { integration_id: integrationId, channel_name },
      })),
      { type: 'slack', settings: { ...slack, token: 'xoxb-synthetic' } },
      { type: 'slack', id: sinkId },
    ].flatMap((sink) => [
      { name: 'create-workflow', args: { ...input, sinks: [sink] } },
      { name: 'update-workflow', args: { id, sinks: [sink] } },
    ]),
    { name: 'create-workflow', args: { ...input, interval_ms: 1000 } },
    { name: 'create-workflow', args: { ...input, destinations: [] } },
    { name: 'update-workflow', args: { id, destinations: [] } },
    { name: 'update-workflow', args: { id } },
    { name: 'update-workflow', args: { id, interval_ms: 1000 } },
    {
      name: 'update-workflow',
      args: { id, schedule: { enabled: false }, interval_ms: 1000 },
    },
    { name: 'update-workflow', args: { id, interval_seconds: 60 } },
    { name: 'update-workflow', args: { id, enabled: false } },
    { name: 'update-workflow', args: { id, schedule: {} } },
    { name: 'update-workflow', args: { id, schedule: { cron: '' } } },
    {
      name: 'update-workflow',
      args: { id, schedule: { enabled: false, paused: true } },
    },
    {
      name: 'update-workflow',
      args: { id, sinks: [{ type: 'http', settings: { headers: {} } }] },
    },
    {
      name: 'update-workflow',
      args: { id: 'invalid', schedule: { enabled: false } },
    },
    { name: 'update-workflow', args: { id, revision: 99 } },
    { name: 'get-workflow', args: {} },
    { name: 'list-workflows', args: { database: 'default' } },
  ])('rejects invalid inputs without calling the API: %j', async ({
    name,
    args,
  }) => {
    const { client, fetchFn } = await connect();
    const result = await client.callTool({
      name,
      arguments: { ...scope, ...args },
    });
    expect(result.isError).toBe(true);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it.each(
    names,
  )('requires explicit scope even with configured defaults: %s', async (name) => {
    const { client, fetchFn } = await connect([], false);
    const result = await client.callTool({
      name,
      arguments: {
        ...(name === 'create-workflow' ? input : {}),
        ...(name === 'list-workflows' || name === 'create-workflow'
          ? {}
          : { id }),
        ...(name === 'update-workflow' ? { schedule: { enabled: false } } : {}),
      },
    });
    expect(result.isError).toBe(true);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it.each([
    403, 404, 409, 503,
  ])('preserves backend failure %s without reporting successful deletion', async (status) => {
    const { client, fetchFn } = await connect([
      json(
        {
          message: 'Workflow operation failed.',
          hint: 'Check scope and service availability.',
        },
        status,
      ),
    ]);
    const result = await client.callTool({
      name: 'delete-workflow',
      arguments: { ...scope, id },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain(
      'Workflow operation failed. Check scope and service availability.',
    );
    expect(JSON.stringify(result)).not.toContain('"deleted": true');
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});

// Payload contracts are isolated here; routing.test.ts covers real discovery and tool transport.
vi.mock('../../src/client/routing.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/client/routing.js')>()),
  ClusterRouting: class {
    async headers() {
      return {};
    }
    clear() {}
    remember() {}
  },
}));
