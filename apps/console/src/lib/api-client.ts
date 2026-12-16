import {
  ConsoleFleetDtoSchema,
  ConsoleOverviewDtoSchema,
  ConsoleSystemDtoSchema,
  ConsoleUserDetailDtoSchema,
  ConsoleUsersDtoSchema,
  ConsoleWorkspacesDtoSchema,
  consolePaths,
  type ConsoleFleetDto,
  type ConsoleOverviewDto,
  type ConsoleSystemDto,
  type ConsoleUserDetailDto,
  type ConsoleUsersDto,
  type ConsoleWorkspacesDto,
} from '@silverhand/shared';

interface ParseableSchema<T> {
  safeParse(input: unknown): { success: true; data: T } | { success: false };
}

export type ConsoleApiErrorKind =
  | 'unauthorized'
  | 'not_found'
  | 'bad_request'
  | 'busy'
  | 'server'
  | 'network'
  | 'invalid_response';

export class ConsoleApiError extends Error {
  readonly kind: ConsoleApiErrorKind;
  readonly status: number | null;

  constructor(kind: ConsoleApiErrorKind, message: string, status: number | null = null) {
    super(message);
    this.name = 'ConsoleApiError';
    this.kind = kind;
    this.status = status;
  }
}

export interface ConsoleApiClientOptions {
  /** Returns the current in-memory bearer token (never stored in Web Storage). */
  getToken: () => string | null;
  /** Called whenever any authenticated endpoint returns 401. */
  onUnauthorized?: () => void;
  /** Optional custom fetch implementation (used in tests). */
  fetchImpl?: typeof fetch;
}

export type ConsoleWindowDays = 7 | 30;

export class ConsoleApiClient {
  private readonly getToken: () => string | null;
  private readonly onUnauthorized?: () => void;
  private readonly fetchImpl: typeof fetch;

  constructor(options: ConsoleApiClientOptions) {
    this.getToken = options.getToken;
    this.onUnauthorized = options.onUnauthorized;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  }

  async request<T>(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    schema: ParseableSchema<T>,
    options?: {
      tokenOverride?: string;
      body?: unknown;
      signal?: AbortSignal;
      suppressUnauthorizedHook?: boolean;
    },
  ): Promise<T> {
    const token = options?.tokenOverride ?? this.getToken();
    if (!token) {
      throw new ConsoleApiError('unauthorized', 'Console is locked.', 401);
    }

    const headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
    };
    let encodedBody: string | undefined;
    if (options?.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      encodedBody = JSON.stringify(options.body);
    }

    let response: Response;
    try {
      response = await this.fetchImpl(path, {
        method,
        headers,
        body: encodedBody,
        cache: 'no-store',
        credentials: 'omit',
        signal: options?.signal,
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        throw error;
      }
      throw new ConsoleApiError('network', 'Unable to reach the Silverhand server.');
    }

    if (response.status === 401) {
      if (!options?.suppressUnauthorizedHook) {
        this.onUnauthorized?.();
      }
      throw new ConsoleApiError('unauthorized', 'Invalid or expired console token.', 401);
    }
    if (response.status === 400) {
      throw new ConsoleApiError('bad_request', 'Invalid query parameters.', 400);
    }
    if (response.status === 404) {
      throw new ConsoleApiError('not_found', 'Requested resource was not found.', 404);
    }
    if (response.status === 503) {
      throw new ConsoleApiError(
        'busy',
        'Server is busy or the analytics query timed out. Retry in a moment.',
        503,
      );
    }
    if (!response.ok) {
      throw new ConsoleApiError(
        'server',
        `Server returned HTTP ${response.status}.`,
        response.status,
      );
    }

    let json: unknown;
    try {
      json = await response.json();
    } catch {
      throw new ConsoleApiError(
        'invalid_response',
        'Server returned malformed JSON.',
        response.status,
      );
    }

    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new ConsoleApiError(
        'invalid_response',
        'Server response did not match the console contract.',
        response.status,
      );
    }
    return parsed.data;
  }

  getOverview(options?: {
    tokenOverride?: string;
    signal?: AbortSignal;
  }): Promise<ConsoleOverviewDto> {
    return this.request('GET', consolePaths.overview(), ConsoleOverviewDtoSchema, {
      ...options,
      suppressUnauthorizedHook: Boolean(options?.tokenOverride),
    });
  }

  getUsers(
    params: { days: ConsoleWindowDays; q?: string; page?: number },
    signal?: AbortSignal,
  ): Promise<ConsoleUsersDto> {
    return this.request('GET', consolePaths.users(params), ConsoleUsersDtoSchema, { signal });
  }

  getUserDetail(
    userId: string,
    days: ConsoleWindowDays,
    signal?: AbortSignal,
  ): Promise<ConsoleUserDetailDto> {
    return this.request('GET', consolePaths.userDetail(userId, days), ConsoleUserDetailDtoSchema, {
      signal,
    });
  }

  getWorkspaces(
    params: { days: ConsoleWindowDays; q?: string; page?: number },
    signal?: AbortSignal,
  ): Promise<ConsoleWorkspacesDto> {
    return this.request('GET', consolePaths.workspaces(params), ConsoleWorkspacesDtoSchema, {
      signal,
    });
  }

  getFleet(days: ConsoleWindowDays, signal?: AbortSignal): Promise<ConsoleFleetDto> {
    return this.request('GET', consolePaths.fleet(days), ConsoleFleetDtoSchema, { signal });
  }

  getSystem(signal?: AbortSignal): Promise<ConsoleSystemDto> {
    return this.request('GET', consolePaths.system(), ConsoleSystemDtoSchema, { signal });
  }
}
