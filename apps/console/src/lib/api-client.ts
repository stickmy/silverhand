import {
  ChangelogListDtoSchema,
  ConsoleFleetDtoSchema,
  ConsoleOverviewDtoSchema,
  ConsoleUserDetailDtoSchema,
  ConsoleUsersDtoSchema,
  ConsoleWorkspacesDtoSchema,
  DeleteChangelogResponseDtoSchema,
  UpsertChangelogResponseDtoSchema,
  consolePaths,
  type ChangelogListDto,
  type ConsoleFleetDto,
  type ConsoleOverviewDto,
  type ConsoleUserDetailDto,
  type ConsoleUsersDto,
  type ConsoleWorkspacesDto,
  type DeleteChangelogResponseDto,
  type UpsertChangelogRequestDto,
  type UpsertChangelogResponseDto,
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
      throw new ConsoleApiError('unauthorized', '控制台已锁定，请重新输入 Token。', 401);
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
      throw new ConsoleApiError('network', '无法连接到 Silverhand 服务。');
    }

    if (response.status === 401) {
      if (!options?.suppressUnauthorizedHook) {
        this.onUnauthorized?.();
      }
      throw new ConsoleApiError('unauthorized', '控制台 Token 无效或已失效。', 401);
    }
    if (response.status === 400) {
      throw new ConsoleApiError('bad_request', '请求参数无效。', 400);
    }
    if (response.status === 404) {
      throw new ConsoleApiError('not_found', '未找到请求的资源。', 404);
    }
    if (response.status === 503) {
      throw new ConsoleApiError('busy', '服务繁忙或统计查询超时，请稍后重试。', 503);
    }
    if (!response.ok) {
      throw new ConsoleApiError(
        'server',
        `服务返回异常状态码 HTTP ${response.status}。`,
        response.status,
      );
    }

    let json: unknown;
    try {
      json = await response.json();
    } catch {
      throw new ConsoleApiError('invalid_response', '服务返回的数据格式无效。', response.status);
    }

    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new ConsoleApiError(
        'invalid_response',
        '服务返回数据结构与控制台契约不匹配。',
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

  getChangelogs(signal?: AbortSignal): Promise<ChangelogListDto> {
    return this.request('GET', consolePaths.changelogs(), ChangelogListDtoSchema, { signal });
  }

  upsertChangelog(input: UpsertChangelogRequestDto): Promise<UpsertChangelogResponseDto> {
    return this.request('PUT', consolePaths.changelogs(), UpsertChangelogResponseDtoSchema, {
      body: input,
    });
  }

  deleteChangelog(id: string): Promise<DeleteChangelogResponseDto> {
    return this.request('DELETE', consolePaths.changelogById(id), DeleteChangelogResponseDtoSchema);
  }
}
