import { describe, expect, it, vi } from 'vitest';
import { RawTreeClient } from '../src/client.js';
import { expectTenantHeaders, scope } from './fixtures.js';

interface RecordedCall {
  url: string;
  init: RequestInit;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function sequenceFetch(
  responses: Response[],
  calls: RecordedCall[],
): typeof fetch {
  return async (input, init) => {
    calls.push({ url: input.toString(), init: init ?? {} });
    const response = responses.shift();
    if (!response) throw new Error('Unexpected fetch call.');
    return response;
  };
}

const connector = {
  id: 'connector/id',
  name: 'orders',
  type: 'kafka',
  destinations: [
    {
      id: 'destination-1',
      topics: ['orders'],
      group_id: 'orders-rawtree',
      database: 'default',
      table: 'orders',
    },
  ],
  settings: { bootstrap_servers: 'kafka:9092' },
  status: 'active',
};

describe('RawTreeClient connector routes', () => {
  it('lists, gets, and reads metrics with cluster scope', async () => {
    const calls: RecordedCall[] = [];
    const client = new RawTreeClient({
      apiKey: 'oauth_token',
      fetchFn: sequenceFetch(
        [
          jsonResponse({ connectors: [] }),
          jsonResponse(connector),
          jsonResponse([]),
        ],
        calls,
      ),
    });

    await client.listConnectors(scope);
    await client.getConnector('connector/id', scope);
    await client.getConnectorMetrics('connector/id', scope);

    expect(calls.map((call) => call.url)).toEqual([
      'https://api.rawtree.com/v1/connectors',
      'https://api.rawtree.com/v1/connectors/connector%2Fid',
      `https://api.rawtree.com/v1/metrics?organization_id=${scope.organization}&cluster_id=${scope.cluster}&filters=%7B%22rawtree.connector.id%22%3A%22connector%2Fid%22%7D&window_seconds=300`,
    ]);
    for (const call of calls) expectTenantHeaders(call.init);
    expect(calls.every((call) => call.init.method === 'GET')).toBe(true);
  });

  it('creates a Kafka connector with the API field names unchanged', async () => {
    const calls: RecordedCall[] = [];
    const client = new RawTreeClient({
      apiKey: 'oauth_token',
      fetchFn: sequenceFetch([jsonResponse(connector, 201)], calls),
    });
    const input = {
      name: 'orders',
      type: 'kafka' as const,
      destinations: [
        {
          topics: ['orders'],
          group_id: 'orders-rawtree',
          database: 'default',
          table: 'orders',
        },
      ],
      settings: {
        bootstrap_servers: 'kafka:9092',
        auto_offset_reset: 'smallest' as const,
        tls: { enabled: true as const },
        sasl: {
          enabled: true as const,
          mechanism: 'PLAIN' as const,
          username: 'user',
          password: 'password',
        },
        batch: { max_events: 1000, timeout_secs: 1 },
      },
    };

    await client.createConnector(input, scope);

    expect(calls[0].url).toBe('https://api.rawtree.com/v1/connectors');
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.body).toBe(JSON.stringify(input));
  });

  it('preserves current destinations when adding a destination', async () => {
    const calls: RecordedCall[] = [];
    const updated = {
      ...connector,
      destinations: [
        ...connector.destinations,
        {
          id: 'destination-2',
          topics: ['refunds'],
          group_id: 'refunds-rawtree',
          database: 'default',
          table: 'refunds',
        },
      ],
    };
    const client = new RawTreeClient({
      apiKey: 'oauth_token',
      fetchFn: sequenceFetch(
        [jsonResponse(connector), jsonResponse(updated)],
        calls,
      ),
    });

    await expect(
      client.addConnectorDestination(
        'connector/id',
        {
          topics: ['refunds'],
          group_id: 'refunds-rawtree',
          database: 'default',
          table: 'refunds',
        },
        scope,
      ),
    ).resolves.toEqual(updated);

    expect(calls).toHaveLength(2);
    expect(calls[1].init.method).toBe('PATCH');
    expect(JSON.parse(String(calls[1].init.body))).toEqual({
      destinations: [
        connector.destinations[0],
        {
          topics: ['refunds'],
          group_id: 'refunds-rawtree',
          database: 'default',
          table: 'refunds',
        },
      ],
    });
  });

  it('treats an existing matching destination as an idempotent success', async () => {
    const calls: RecordedCall[] = [];
    const client = new RawTreeClient({
      apiKey: 'oauth_token',
      fetchFn: sequenceFetch([jsonResponse(connector)], calls),
    });

    await expect(
      client.addConnectorDestination(
        'connector/id',
        {
          topics: ['orders'],
          database: 'default',
          table: 'orders',
        },
        scope,
      ),
    ).resolves.toEqual(connector);
    expect(calls).toHaveLength(1);
  });

  it('rejects conflicting settings for an existing destination', async () => {
    const calls: RecordedCall[] = [];
    const client = new RawTreeClient({
      apiKey: 'oauth_token',
      fetchFn: sequenceFetch([jsonResponse(connector)], calls),
    });

    await expect(
      client.addConnectorDestination(
        'connector/id',
        {
          topics: ['different-topic'],
          database: 'default',
          table: 'orders',
        },
        scope,
      ),
    ).rejects.toThrow('with different source settings');
    expect(calls).toHaveLength(1);
  });

  it('normalizes Kafka fields for PATCH and subsequent idempotent comparison', async () => {
    const calls: RecordedCall[] = [];
    const destination = {
      topics: [' refunds '],
      group_id: ' refund-reader ',
      database: 'default',
      table: 'refunds',
    };
    const normalized = {
      ...destination,
      topics: ['refunds'],
      group_id: 'refund-reader',
    };
    const updated = {
      ...connector,
      destinations: [
        ...connector.destinations,
        { id: 'destination-2', ...normalized },
      ],
    };
    const client = new RawTreeClient({
      apiKey: 'oauth_token',
      fetchFn: sequenceFetch(
        [jsonResponse(connector), jsonResponse(updated), jsonResponse(updated)],
        calls,
      ),
    });

    await client.addConnectorDestination('connector/id', destination, scope);
    expect(JSON.parse(String(calls[1].init.body))).toEqual({
      destinations: [...connector.destinations, normalized],
    });
    await expect(
      client.addConnectorDestination('connector/id', destination, scope),
    ).resolves.toEqual(updated);
    expect(calls.map(({ init }) => init.method)).toEqual([
      'GET',
      'PATCH',
      'GET',
    ]);
  });

  it('rejects S3 destination changes before sending PATCH', async () => {
    const calls: RecordedCall[] = [];
    const client = new RawTreeClient({
      apiKey: 'oauth_token',
      fetchFn: sequenceFetch(
        [jsonResponse({ ...connector, type: 's3' })],
        calls,
      ),
    });

    await expect(
      client.addConnectorDestination(
        'connector/id',
        { topics: ['orders'], database: 'default', table: 'orders' },
        scope,
      ),
    ).rejects.toThrow('S3 connector configuration is immutable');
    expect(calls.map(({ init }) => init.method)).toEqual(['GET']);
  });

  it('sets connector status without replacing other fields', async () => {
    const calls: RecordedCall[] = [];
    const client = new RawTreeClient({
      apiKey: 'oauth_token',
      fetchFn: sequenceFetch(
        [jsonResponse({ ...connector, status: 'paused' })],
        calls,
      ),
    });

    await client.setConnectorStatus('connector/id', 'paused', scope);

    expect(calls[0].init.method).toBe('PATCH');
    expect(calls[0].init.body).toBe(JSON.stringify({ status: 'paused' }));
  });
});

// Payload contracts are isolated here; routing.test.ts covers real discovery and tool transport.
vi.mock('../src/client/routing.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/client/routing.js')>()),
  ClusterRouting: class {
    async headers() {
      return {};
    }
    clear() {}
    remember() {}
  },
}));
