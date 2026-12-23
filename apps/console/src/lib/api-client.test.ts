import { describe, expect, it, vi } from 'vitest';
import { ConsoleApiClient, ConsoleApiError } from './api-client';

describe('ConsoleApiClient', () => {
  it('sends bearer token with no-store/omit credentials and validates overview payload', async () => {
    const calls: Array<{ input: RequestInfo | URL; init?: RequestInit }> = [];
    const fetchMock: typeof fetch = async (input, init) => {
      calls.push({ input, init });
      return new Response(
        JSON.stringify({
          generated_at: 1_700_000_000_000,
          time_zone: 'Asia/Shanghai',
          cache_ttl_seconds: 30,
          totals: {
            users: 10,
            agents: 4,
            regular_workspaces: 3,
            active_channels: 12,
            archived_channels: 1,
            messages: 500,
            active_computers: 2,
          },
          activity_windows: [],
          daily_activity: [],
          agent_runtimes: [{ runtime: 'claude', count: 4 }],
          client_versions: [
            {
              client_surface: 'desktop',
              platform: 'darwin',
              app_version: '0.5.7',
              users_7d: 8,
              users_30d: 9,
              users_total: 10,
            },
          ],
          daemon_versions: [
            {
              daemon_version: '0.5.7',
              computers_7d: 2,
              computers_30d: 2,
              computers_total: 2,
              owners_total: 2,
            },
          ],
          server_contract: {
            current_desktop_api_epoch: 2,
            minimum_client_api_epoch: 1,
            outbound_protocol_version: 2,
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const client = new ConsoleApiClient({
      getToken: () => 'secret-token',
      fetchImpl: fetchMock,
    });

    const data = await client.getOverview();
    expect(data.totals.users).toBe(10);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.input).toBe('/console/api/overview');
    expect(calls[0]?.init?.cache).toBe('no-store');
    expect(calls[0]?.init?.credentials).toBe('omit');
    expect((calls[0]?.init?.headers as Record<string, string>).Authorization).toBe(
      'Bearer secret-token',
    );
  });

  it('invokes onUnauthorized on 401 and throws typed ConsoleApiError', async () => {
    const onUnauthorized = vi.fn();
    const fetchMock: typeof fetch = async () => new Response(null, { status: 401 });
    const client = new ConsoleApiClient({
      getToken: () => 'bad-token',
      onUnauthorized,
      fetchImpl: fetchMock,
    });

    await expect(client.getFleet(7)).rejects.toMatchObject({
      name: 'ConsoleApiError',
      kind: 'unauthorized',
      status: 401,
    });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it('rejects malformed payloads against the Zod contract', async () => {
    const fetchMock: typeof fetch = async () =>
      new Response(JSON.stringify({ unexpected: true }), { status: 200 });
    const client = new ConsoleApiClient({
      getToken: () => 'token',
      fetchImpl: fetchMock,
    });

    await expect(client.getFleet(7)).rejects.toBeInstanceOf(ConsoleApiError);
  });
});
