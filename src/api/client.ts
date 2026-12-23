import type {
  AccountStatus,
  ApiAccessToken,
  CellComment,
  CellWrapMode,
  ColumnAlign,
  ColumnPermissionMode,
  ConnectedEmailAccount,
  ConnectedStoreSettings,
  CustomEventDefinition,
  EmailAccountProvider,
  EmailAccountStatus,
  GtmOverviewDto,
  IntegrationAppId,
  IntegrationHealthResponse,
  IntegrationOverviewResponse,
  LeadTag,
  ManagedAccount,
  ManagedScript,
  OAuthClientCreateResponse,
  OverviewSummary,
  PipelineCategoryId,
  PipelineColumn,
  PipelineRow,
  PipelineSheet,
  PipelineSheetSummary,
  TokenValidityOption,
  TwoFactorSetupResponse,
  TwoFactorVerifyResponse,
  UserProfile,
  WebhookEndpoint,
  WordPressOverviewDto,
  WordPressPairingStartResponse,
  WorkspaceAdminSettings,
  WorkspaceBrandAssets,
  WorkspaceGeneralSettings,
  WorkspaceUser,
  WorkspaceUserRole,
  WorkspaceUserStatus,
} from '../types/management.ts';

import type { SheetOperation } from '../pipeline/history.ts';

export class ApiError extends Error {
  readonly status: number;
  readonly currentVersion?: number;

  constructor(message: string, status: number, currentVersion?: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.currentVersion = currentVersion;
  }
}

export type AuthRole = 'Admin' | 'Editor' | 'Viewer';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: AuthRole;
}

export interface AuthSessionResponse {
  authenticated: boolean;
  user?: AuthUser;
  setupRequired: boolean;
  envPasscodeConfigured: boolean;
}

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

const AUTH_EXEMPT_401_PATHS = new Set([
  '/api/auth/session',
  '/api/auth/login',
  '/api/auth/setup',
  '/api/auth/logout',
]);

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    credentials: 'same-origin',
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'LedgerOps',
      ...(options?.headers ?? {}),
    },
  });

  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    let currentVersion: number | undefined;
    try {
      const payload = (await response.json()) as {
        error?: string;
        currentVersion?: number;
      };
      if (payload.error) {
        message = payload.error;
      }
      if (typeof payload.currentVersion === 'number') {
        currentVersion = payload.currentVersion;
      }
    } catch {
      // Ignore parse failures on non-JSON errors
    }
    if (response.status === 401 && !AUTH_EXEMPT_401_PATHS.has(url)) {
      unauthorizedHandler?.();
    }
    throw new ApiError(message, response.status, currentVersion);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return (await response.json()) as T;
}

export const api = {
  getAuthSession: () => request<AuthSessionResponse>('/api/auth/session'),
  setupInitialAdmin: (payload: {
    email?: string;
    name?: string;
    password: string;
  }) =>
    request<{ authenticated: boolean; user: AuthUser }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  login: (payload: { email: string; password: string }) =>
    request<
      | { authenticated: true; user: AuthUser; requiresTwoFactor?: false }
      | {
          authenticated: false;
          requiresTwoFactor: true;
          challengeToken: string;
          expiresInSeconds: number;
          email: string;
        }
    >('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  verifyLoginTwoFactor: (payload: { challengeToken: string; code: string }) =>
    request<{ authenticated: true; user: AuthUser }>(
      '/api/auth/login/verify-2fa',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),
  logout: () =>
    request<{ authenticated: false }>('/api/auth/logout', {
      method: 'POST',
    }),

  getOverview: () => request<OverviewSummary>('/api/overview'),

  getAccounts: () => request<ManagedAccount[]>('/api/accounts'),
  createAccount: (payload: {
    name: string;
    owner: string;
    tier: ManagedAccount['tier'];
    region: string;
    seats: number;
    status: AccountStatus;
  }) =>
    request<ManagedAccount>('/api/accounts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateAccountStatus: (id: string, status: AccountStatus) =>
    request<ManagedAccount>(`/api/accounts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),
  deleteAccount: (id: string) =>
    request<void>(`/api/accounts/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  getPipelineSheets: () =>
    request<PipelineSheetSummary[]>('/api/pipeline/sheets'),
  exportAllPipelines: () =>
    request<{ sheets: PipelineSheet[] }>('/api/pipeline/export'),
  importPipelines: (payload: {
    mode: 'append' | 'replace';
    sheets: Array<{
      targetSheetId?: string;
      name: string;
      description?: string;
      headers: string[];
      rows: string[][];
    }>;
  }) =>
    request<{
      summaries: PipelineSheetSummary[];
      updatedCount: number;
      createdCount: number;
    }>('/api/pipeline/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  createPipelineSheet: (payload: {
    name: string;
    description: string;
    color?: string;
    icon?: string;
    tag?: string;
    tags?: LeadTag[];
  }) =>
    request<PipelineSheet>('/api/pipeline/sheets', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getPipelineSheet: (sheetId: PipelineCategoryId) =>
    request<PipelineSheet>(`/api/pipeline/sheets/${encodeURIComponent(sheetId)}`),
  updatePipelineSheetMeta: (
    sheetId: PipelineCategoryId,
    payload: {
      name?: string;
      description?: string;
      color?: string | null;
      icon?: string | null;
      tag?: string | null;
      tags?: LeadTag[];
      pinned?: boolean;
    }
  ) =>
    request<PipelineSheet>(
      `/api/pipeline/sheets/${encodeURIComponent(sheetId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    ),
  deletePipelineSheet: (sheetId: PipelineCategoryId) =>
    request<void>(
      `/api/pipeline/sheets/${encodeURIComponent(sheetId)}`,
      {
        method: 'DELETE',
      }
    ),
  replacePipelineSheet: (
    sheetId: PipelineCategoryId,
    payload: {
      columns: PipelineColumn[];
      rows: PipelineRow[];
      actionLabel?: string;
    }
  ) =>
    request<PipelineSheet>(
      `/api/pipeline/sheets/${encodeURIComponent(sheetId)}`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    ),
  commitPipelineSheetChanges: (
    sheetId: PipelineCategoryId,
    payload: {
      baseVersion: number;
      operations: SheetOperation[];
      actionLabel?: string;
    }
  ) =>
    request<PipelineSheet>(
      `/api/pipeline/sheets/${encodeURIComponent(sheetId)}/commit`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),
  addPipelineRow: (
    sheetId: PipelineCategoryId,
    cells: Record<string, string>,
    insertIndex?: number,
    tags?: LeadTag[]
  ) =>
    request<PipelineRow>(
      `/api/pipeline/sheets/${encodeURIComponent(sheetId)}/rows`,
      {
        method: 'POST',
        body: JSON.stringify({ cells, insertIndex, tags }),
      }
    ),
  updatePipelineRow: (
    sheetId: PipelineCategoryId,
    rowId: string,
    payload: {
      cells?: Record<string, string>;
      tags?: LeadTag[];
      comments?: Record<string, CellComment[]>;
      wrapping?: Record<string, CellWrapMode>;
    }
  ) =>
    request<PipelineRow>(
      `/api/pipeline/sheets/${encodeURIComponent(sheetId)}/rows/${encodeURIComponent(rowId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    ),
  deletePipelineRow: (sheetId: PipelineCategoryId, rowId: string) =>
    request<void>(
      `/api/pipeline/sheets/${encodeURIComponent(sheetId)}/rows/${encodeURIComponent(rowId)}`,
      {
        method: 'DELETE',
      }
    ),
  addPipelineColumn: (
    sheetId: PipelineCategoryId,
    payload: { label: string; type: PipelineColumn['type']; insertIndex?: number }
  ) =>
    request<PipelineColumn>(
      `/api/pipeline/sheets/${encodeURIComponent(sheetId)}/columns`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),
  updatePipelineColumn: (
    sheetId: PipelineCategoryId,
    colId: string,
    payload: {
      label?: string;
      options?: string[] | null;
      permission?: ColumnPermissionMode;
      hidden?: boolean;
      width?: number;
      frozen?: boolean;
      align?: ColumnAlign;
    }
  ) =>
    request<PipelineColumn>(
      `/api/pipeline/sheets/${encodeURIComponent(sheetId)}/columns/${encodeURIComponent(colId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    ),
  deletePipelineColumn: (sheetId: PipelineCategoryId, colId: string) =>
    request<void>(
      `/api/pipeline/sheets/${encodeURIComponent(sheetId)}/columns/${encodeURIComponent(colId)}`,
      {
        method: 'DELETE',
      }
    ),

  getScripts: () => request<ManagedScript[]>('/api/scripts'),
  createScript: (payload: {
    name: string;
    category?: string;
    runtime?: string;
    schedule?: string;
    content?: string;
    messages?: ManagedScript['messages'];
  }) =>
    request<ManagedScript>('/api/scripts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  runScript: (id: string) =>
    request<ManagedScript>(`/api/scripts/${encodeURIComponent(id)}/run`, {
      method: 'POST',
    }),
  updateScript: (
    id: string,
    payload: {
      name?: string;
      content?: string;
      schedule?: string;
      status?: ManagedScript['status'];
      messages?: ManagedScript['messages'];
    }
  ) =>
    request<ManagedScript>(`/api/scripts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteScript: (id: string) =>
    request<void>(`/api/scripts/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  getProfile: () => request<UserProfile>('/api/profile'),
  updateProfile: (payload: Omit<UserProfile, 'updatedAt'>) =>
    request<UserProfile>('/api/profile', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  updatePassword: (payload: { currentPassword: string; newPassword: string }) =>
    request<{ updatedAt: string; message: string }>('/api/profile/password', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  setupProfileTwoFactor: () =>
    request<TwoFactorSetupResponse>('/api/profile/2fa/setup', {
      method: 'POST',
    }),
  verifyProfileTwoFactor: (payload: { setupId: string; code: string }) =>
    request<{ verified: true; twoFactorEnabled: true; user: WorkspaceUser }>(
      '/api/profile/2fa/verify',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),
  disableProfileTwoFactor: (payload: { currentPassword?: string; code?: string }) =>
    request<{ ok: true; twoFactorEnabled: false; user: WorkspaceUser }>(
      '/api/profile/2fa/disable',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  getWorkspaceSettings: () =>
    request<WorkspaceAdminSettings>('/api/workspace-settings'),
  updateGeneralSettings: (payload: Omit<WorkspaceGeneralSettings, 'updatedAt'>) =>
    request<WorkspaceGeneralSettings>('/api/workspace-settings/general', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  updateBrandAssets: (payload: Omit<WorkspaceBrandAssets, 'updatedAt'>) =>
    request<WorkspaceBrandAssets>('/api/workspace-settings/brand-assets', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  createEmailAccount: (payload: {
    provider: EmailAccountProvider;
    displayName: string;
    email: string;
    syncScope: string;
  }) =>
    request<ConnectedEmailAccount>('/api/workspace-settings/email-accounts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateEmailAccount: (
    id: string,
    payload: {
      status?: EmailAccountStatus;
      syncNow?: boolean;
      syncScope?: string;
    }
  ) =>
    request<ConnectedEmailAccount>(
      `/api/workspace-settings/email-accounts/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    ),
  deleteEmailAccount: (id: string) =>
    request<void>(
      `/api/workspace-settings/email-accounts/${encodeURIComponent(id)}`,
      {
        method: 'DELETE',
      }
    ),
  createWorkspaceUser: (payload: {
    name: string;
    surname: string;
    email: string;
    phone?: string;
    role: WorkspaceUserRole;
    password?: string;
    enabled?: boolean;
    twoFactorEnabled?: boolean;
    twoFactorSetupId?: string;
  }) =>
    request<WorkspaceUser>('/api/workspace-settings/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateWorkspaceUser: (
    id: string,
    payload: {
      name?: string;
      surname?: string;
      email?: string;
      phone?: string;
      role?: WorkspaceUserRole;
      status?: WorkspaceUserStatus;
      enabled?: boolean;
      twoFactorEnabled?: boolean;
      twoFactorSetupId?: string;
      password?: string;
    }
  ) =>
    request<WorkspaceUser>(
      `/api/workspace-settings/users/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    ),
  setupUserTwoFactor: (payload: {
    userId?: string;
    email?: string;
    accountName?: string;
  }) =>
    request<TwoFactorSetupResponse>('/api/workspace-settings/users/2fa/setup', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  verifyUserTwoFactor: (payload: { setupId: string; code: string }) =>
    request<TwoFactorVerifyResponse>('/api/workspace-settings/users/2fa/verify', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteWorkspaceUser: (id: string) =>
    request<void>(`/api/workspace-settings/users/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  createApiToken: (payload: {
    name?: string;
    validity: TokenValidityOption;
    scopes?: string[];
  }) =>
    request<{ token: ApiAccessToken; plainToken: string }>(
      '/api/workspace-settings/tokens',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),
  updateApiToken: (
    id: string,
    payload: { name?: string; status?: 'Active' | 'Revoked' }
  ) =>
    request<ApiAccessToken>(
      `/api/workspace-settings/tokens/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    ),
  revokeApiToken: (id: string) =>
    request<ApiAccessToken>(
      `/api/workspace-settings/tokens/${encodeURIComponent(id)}/revoke`,
      { method: 'POST' }
    ),
  deleteApiToken: (id: string) =>
    request<void>(`/api/workspace-settings/tokens/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  createCustomEvent: (payload: {
    name: string;
    key: string;
    category: string;
    description: string;
  }) =>
    request<CustomEventDefinition>('/api/workspace-settings/events', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateCustomEvent: (
    id: string,
    payload: { enabled?: boolean; name?: string; description?: string }
  ) =>
    request<CustomEventDefinition>(
      `/api/workspace-settings/events/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    ),
  deleteCustomEvent: (id: string) =>
    request<void>(`/api/workspace-settings/events/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  createWebhook: (payload: { name: string; url: string; events: string[] }) =>
    request<WebhookEndpoint>('/api/workspace-settings/webhooks', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateWebhook: (
    id: string,
    payload: { active?: boolean; events?: string[] }
  ) =>
    request<WebhookEndpoint>(
      `/api/workspace-settings/webhooks/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    ),
  deleteWebhook: (id: string) =>
    request<void>(
      `/api/workspace-settings/webhooks/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    ),
  updateConnectedStore: (
    payload: Omit<ConnectedStoreSettings, 'lastSyncedAt'> & { syncNow?: boolean }
  ) =>
    request<ConnectedStoreSettings>('/api/workspace-settings/connected-store', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  getIntegrationsOverview: () =>
    request<IntegrationOverviewResponse>('/api/integrations/overview'),
  checkIntegrationHealth: (provider: IntegrationAppId) =>
    request<IntegrationHealthResponse>(
      `/api/integrations/${encodeURIComponent(provider)}/health`,
      { method: 'POST' }
    ),
  startWordPressPairing: (targetSheet: string) =>
    request<WordPressPairingStartResponse>(
      '/api/integrations/wordpress/pair/start',
      {
        method: 'POST',
        body: JSON.stringify({ targetSheet }),
      }
    ),
  updateWordPressSettings: (payload: {
    trackingEnabled?: boolean;
    trackPageViews?: boolean;
    trackForms?: boolean;
    trackUsers?: boolean;
    respectDnt?: boolean;
    requireConsent?: boolean;
    syncForms?: boolean;
    syncLeads?: boolean;
    syncSiteInfo?: boolean;
    woocommerceEnabled?: boolean;
    targetSheet?: string;
  }) =>
    request<WordPressOverviewDto>('/api/integrations/wordpress/settings', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  disconnectWordPress: () =>
    request<void>('/api/integrations/wordpress/disconnect', {
      method: 'DELETE',
    }),
  updateGtmSettings: (payload: {
    trackForms?: boolean;
    respectDnt?: boolean;
    requireConsent?: boolean;
    targetSheet?: string;
  }) =>
    request<GtmOverviewDto>('/api/integrations/gtm/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  collectGtmEvent: (payload: {
    siteId: string;
    eventId?: string;
    event: string;
    pageUrl?: string;
    pageTitle?: string;
    properties?: Record<string, unknown>;
  }) =>
    request<{
      accepted: boolean;
      installed: boolean;
      eventId: string;
      totalEvents: number;
      lastEventAt: string;
    }>('/api/integrations/gtm/collect', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  createOAuthClient: (
    provider: 'make' | 'zapier',
    redirectUri?: string
  ) =>
    request<OAuthClientCreateResponse>(
      `/api/integrations/oauth/client/${encodeURIComponent(provider)}`,
      {
        method: 'POST',
        body: JSON.stringify(redirectUri ? { redirectUri } : {}),
      }
    ),
  revokeOAuthClient: (provider: 'make' | 'zapier') =>
    request<{ revoked: boolean; provider: string }>(
      `/api/integrations/oauth/revoke/${encodeURIComponent(provider)}`,
      { method: 'POST' }
    ),

  listGmailAccounts: () =>
    request<{
      ok: boolean;
      restricted?: boolean;
      encryptionKeyConfigured: boolean;
      accounts: Array<{
        id: string;
        name?: string;
        email: string;
        group?: string;
        profile?: string;
        accountType?: 'free_gmail' | 'workspace';
        dailyLimit?: number;
        sentToday?: number;
        effectiveRemaining?: number | null;
        assignedUserIds?: string[];
        url?: string;
        secretMask?: string;
        hasToken?: boolean;
        enabled: boolean;
        status:
          | 'Connected'
          | 'Not verified'
          | 'Verification pending'
          | 'Authentication failed'
          | 'Network error'
          | 'Deployment error'
          | 'Disabled';
        verifiedEmail?: string;
        lastVerifiedAt?: string;
        lastError?: string;
        lastQuota: number | null;
        lastQuotaIsReliable?: boolean;
        sheetUrl?: string;
        sheetName?: string;
        activeTriggers?: number | null;
        scriptVersion?: string;
        createdAt?: string;
        updatedAt?: string;
        configRevision?: number;
      }>;
    }>('/api/gmail-sync/accounts'),
  getGmailAccounts: () =>
    request<{
      ok: boolean;
      restricted?: boolean;
      encryptionKeyConfigured: boolean;
      accounts: Array<{
        id: string;
        name?: string;
        email: string;
        accountType?: 'free_gmail' | 'workspace';
        dailyLimit?: number;
        sentToday?: number;
        effectiveRemaining?: number | null;
        assignedUserIds?: string[];
        enabled: boolean;
        lastQuota: number | null;
        status: string;
      }>;
    }>('/api/gmail-sync/accounts'),
  saveGmailAccount: (payload: {
    id?: string;
    name?: string;
    email: string;
    url: string;
    token?: string;
    group?: string;
    profile?: string;
    accountType?: 'free_gmail' | 'workspace';
    dailyLimit?: number;
    assignedUserIds?: string[];
    enabled?: boolean;
    sheetUrl?: string;
    sheetName?: string;
    allowOverwrite?: boolean;
  }) =>
    request<{
      ok: boolean;
      created: boolean;
      encryptionKeyConfigured: boolean;
      account: {
        id: string;
        name?: string;
        email: string;
        group: string;
        profile: string;
        accountType?: 'free_gmail' | 'workspace';
        dailyLimit?: number;
        sentToday?: number;
        effectiveRemaining?: number | null;
        assignedUserIds?: string[];
        url: string;
        secretMask: string;
        hasToken: boolean;
        enabled: boolean;
        status:
          | 'Connected'
          | 'Not verified'
          | 'Verification pending'
          | 'Authentication failed'
          | 'Network error'
          | 'Deployment error'
          | 'Disabled';
        verifiedEmail?: string;
        lastVerifiedAt?: string;
        lastError?: string;
        lastQuota: number | null;
        lastQuotaIsReliable: boolean;
        sheetUrl?: string;
        sheetName?: string;
        activeTriggers: number | null;
        scriptVersion?: string;
        createdAt: string;
        updatedAt: string;
        configRevision: number;
      };
    }>('/api/gmail-sync/accounts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateGmailAccount: (
    id: string,
    patch: {
      name?: string;
      email?: string;
      url?: string;
      token?: string;
      group?: string;
      profile?: string;
      accountType?: 'free_gmail' | 'workspace';
      dailyLimit?: number;
      assignedUserIds?: string[];
      enabled?: boolean;
      sheetUrl?: string;
      sheetName?: string;
    }
  ) =>
    request<{
      ok: boolean;
      account: {
        id: string;
        name?: string;
        email: string;
        group: string;
        profile: string;
        accountType?: 'free_gmail' | 'workspace';
        dailyLimit?: number;
        sentToday?: number;
        effectiveRemaining?: number | null;
        assignedUserIds?: string[];
        url: string;
        secretMask: string;
        hasToken: boolean;
        enabled: boolean;
        status:
          | 'Connected'
          | 'Not verified'
          | 'Verification pending'
          | 'Authentication failed'
          | 'Network error'
          | 'Deployment error'
          | 'Disabled';
        verifiedEmail?: string;
        lastVerifiedAt?: string;
        lastError?: string;
        lastQuota: number | null;
        lastQuotaIsReliable: boolean;
        sheetUrl?: string;
        sheetName?: string;
        activeTriggers: number | null;
        scriptVersion?: string;
        createdAt: string;
        updatedAt: string;
        configRevision: number;
      };
    }>(`/api/gmail-sync/accounts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteGmailAccount: (id: string) =>
    request<{ ok: boolean; removedId: string }>(
      `/api/gmail-sync/accounts/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    ),
  verifyGmailAccount: (id: string) =>
    request<{
      ok: boolean;
      account: {
        id: string;
        name?: string;
        email: string;
        group: string;
        profile: string;
        accountType?: 'free_gmail' | 'workspace';
        dailyLimit?: number;
        sentToday?: number;
        effectiveRemaining?: number | null;
        assignedUserIds?: string[];
        url: string;
        secretMask: string;
        hasToken: boolean;
        enabled: boolean;
        status:
          | 'Connected'
          | 'Not verified'
          | 'Verification pending'
          | 'Authentication failed'
          | 'Network error'
          | 'Deployment error'
          | 'Disabled';
        verifiedEmail?: string;
        lastVerifiedAt?: string;
        lastError?: string;
        lastQuota: number | null;
        lastQuotaIsReliable: boolean;
        sheetUrl?: string;
        sheetName?: string;
        activeTriggers: number | null;
        scriptVersion?: string;
        createdAt: string;
        updatedAt: string;
        configRevision: number;
      };
      ping: {
        ok: boolean;
        email?: string;
        sheetUrl?: string;
        sheetName?: string;
        remainingQuota?: number;
        activeTriggers?: number;
        version?: string;
      };
    }>(`/api/gmail-sync/accounts/${encodeURIComponent(id)}/verify`, {
      method: 'POST',
    }),
  importGmailAccounts: (payload: {
    accounts: Array<{
      email: string;
      url: string;
      token?: string;
      group?: string;
      profile?: string;
      enabled?: boolean;
      sheetUrl?: string;
      sheetName?: string;
    }>;
    mode: 'skip' | 'overwrite' | 'merge';
  }) =>
    request<{
      ok: boolean;
      encryptionKeyConfigured: boolean;
      added: number;
      updated: number;
      skipped: number;
      failed: Array<{ email: string; error: string }>;
      accounts: Array<{
        id: string;
        name?: string;
        email: string;
        group: string;
        profile: string;
        accountType?: 'free_gmail' | 'workspace';
        dailyLimit?: number;
        sentToday?: number;
        effectiveRemaining?: number | null;
        assignedUserIds?: string[];
        url: string;
        secretMask: string;
        hasToken: boolean;
        enabled: boolean;
        status:
          | 'Connected'
          | 'Not verified'
          | 'Verification pending'
          | 'Authentication failed'
          | 'Network error'
          | 'Deployment error'
          | 'Disabled';
        verifiedEmail?: string;
        lastVerifiedAt?: string;
        lastError?: string;
        lastQuota: number | null;
        lastQuotaIsReliable: boolean;
        sheetUrl?: string;
        sheetName?: string;
        activeTriggers: number | null;
        scriptVersion?: string;
        createdAt: string;
        updatedAt: string;
        configRevision: number;
      }>;
    }>('/api/gmail-sync/accounts/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  exportGmailSyncBundle: async (ids?: string[]): Promise<Blob> => {
    const query = ids && ids.length > 0 ? `?ids=${encodeURIComponent(ids.join(','))}` : '';
    const res = await fetch(`/api/gmail-sync/accounts/export-bundle${query}`, {
      credentials: 'same-origin',
      headers: { 'X-Requested-With': 'LedgerOps' },
    });
    if (!res.ok) {
      let msg = 'Unable to export sync bundle.';
      try {
        const j = (await res.json()) as { error?: string };
        if (j?.error) msg = j.error;
      } catch {
        // ignore parse error
      }
      throw new ApiError(msg, res.status);
    }
    return res.blob();
  },
  testGmailSync: (payload: {
    accountId?: string;
    url?: string;
    token?: string;
    expectedEmail?: string;
  }) =>
    request<{
      ok: boolean;
      email?: string;
      sheetUrl?: string;
      sheetName?: string;
      remainingQuota?: number;
      activeTriggers?: number;
      version?: string;
    }>('/api/gmail-sync/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  pushPipelineToGmail: (payload: {
    accountId?: string;
    url?: string;
    token?: string;
    sheetId: string;
    mode: 'replace' | 'append';
    clientRequestId?: string;
  }) =>
    request<{
      ok: boolean;
      pipelineId: string;
      pipelineName: string;
      rowCount: number;
      syncStats?: { inserted: number; updated: number; skipped: number; deleted: number };
      sheetUrl?: string;
    }>('/api/gmail-sync/push', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  pushPipelineBatchToGmail: (payload: {
    accountIds?: string[];
    targets?: Array<{ email: string; url: string; token: string }>;
    sheetId?: string;
    sheetIds?: string[];
    mode: 'replace' | 'append';
    distribution: 'mirror' | 'split';
  }) =>
    request<{
      ok: boolean;
      pipelineId: string;
      pipelineName: string;
      pipelineCount?: number;
      distribution: 'mirror' | 'split';
      totalRows: number;
      results: Array<{
        accountId?: string;
        email: string;
        pipelineId?: string;
        pipelineName?: string;
        ok: boolean;
        rowCount: number;
        inserted?: number;
        updated?: number;
        skipped?: number;
        deleted?: number;
        sheetUrl?: string;
        error?: string;
      }>;
    }>('/api/gmail-sync/push-batch', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  pullGmailSyncResults: (payload: {
    accountId?: string;
    url?: string;
    token?: string;
    pipelineId?: string;
  }) =>
    request<{
      ok: boolean;
      email?: string;
      remainingQuota?: number;
      version?: string;
      results: Array<{
        campaignId: string;
        pipelineId: string;
        rowId: string;
        recipient: string;
        status: string;
        sentAt: string;
        error: string;
        reconcileStatus?: string;
      }>;
    }>('/api/gmail-sync/pull-results', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getGmailAppsScriptCode: async (): Promise<string> => {
    const res = await fetch('/api/gmail-sync/apps-script', {
      credentials: 'same-origin',
      headers: { 'X-Requested-With': 'LedgerOps' },
    });
    if (!res.ok) throw new ApiError('Unable to load Apps Script template.', res.status);
    return res.text();
  },
  bulkUpdateGmailQuota: (payload: {
    ids: string[];
    accountType?: 'free_gmail' | 'workspace';
    dailyLimit?: number;
  }) =>
    request<{ ok: boolean; updatedCount: number }>('/api/gmail-sync/accounts/bulk-quota', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  scheduleGmailCampaign: (payload: {
    accountId: string;
    pipelineId: string;
    campaignName: string;
    emailColumn?: string;
    subjectTemplate: string;
    bodyTemplate: string;
    isHtml?: boolean;
    senderName?: string;
    replyTo?: string;
    delaySeconds?: number;
    maxEmails?: number;
    startAt?: string;
    skipAlreadySent?: boolean;
    clientRequestId?: string;
  }) =>
    request<{
      ok: boolean;
      campaignId: string;
      queuedCount: number;
      appliedDailyCap: number;
      campaign: Record<string, unknown>;
    }>('/api/gmail-sync/campaigns/schedule', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  listGmailCampaigns: (accountId: string) =>
    request<{
      ok: boolean;
      campaigns: Array<Record<string, unknown>>;
      remainingQuota: number | null;
    }>('/api/gmail-sync/campaigns/list', {
      method: 'POST',
      body: JSON.stringify({ accountId }),
    }),
  controlGmailCampaign: (
    action: 'pause' | 'resume' | 'cancel',
    accountId: string,
    campaignId: string
  ) =>
    request<{ ok: boolean; result: Record<string, unknown> }>(
      `/api/gmail-sync/campaigns/${action}`,
      {
        method: 'POST',
        body: JSON.stringify({ accountId, campaignId }),
      }
    ),
  getUserDirectory: () =>
    request<{
      ok: boolean;
      users: Array<{ id: string; name: string; email: string; role: string }>;
    }>('/api/workspace-settings/users/directory'),
  updatePipelineAccess: (
    sheetId: string,
    payload: { accessLevel: 'Private' | 'Shared' | 'Company-wide'; assignedUserIds: string[] }
  ) =>
    request<PipelineSheet>(`/api/pipeline/sheets/${encodeURIComponent(sheetId)}/access`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  offboardWorkspaceUser: (
    id: string,
    payload: { reason?: string; reassignToUserId?: string }
  ) =>
    request<{
      ok: boolean;
      user: WorkspaceUser;
      revokedSessions: number;
      updatedAccounts: number;
      updatedPipelines: number;
    }>(`/api/workspace-settings/users/${encodeURIComponent(id)}/offboard`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getGovernanceSummary: () =>
    request<{ ok: boolean; unreadNotifications: number; unresolvedAlerts: number }>(
      '/api/governance/summary'
    ),
  getGovernancePerformance: (params?: { since?: string; until?: string; userId?: string }) => {
    const qs = new URLSearchParams();
    if (params?.since) qs.set('since', params.since);
    if (params?.until) qs.set('until', params.until);
    if (params?.userId) qs.set('userId', params.userId);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{ ok: boolean; employees: EmployeePerformanceDto[] }>(
      `/api/governance/performance${suffix}`
    );
  },
  getGovernanceNotifications: (params?: { unreadOnly?: boolean; event?: string }) => {
    const qs = new URLSearchParams();
    if (params?.unreadOnly) qs.set('unreadOnly', 'true');
    if (params?.event) qs.set('event', params.event);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{
      ok: boolean;
      unreadCount: number;
      settings: OwnerNotificationSettingsDto;
      notifications: OwnerNotificationDto[];
    }>(`/api/governance/notifications${suffix}`);
  },
  updateGovernanceNotificationSettings: (patch: Partial<OwnerNotificationSettingsDto>) =>
    request<{ ok: boolean; settings: OwnerNotificationSettingsDto }>(
      '/api/governance/notifications/settings',
      { method: 'PATCH', body: JSON.stringify(patch) }
    ),
  sendTestOwnerAlertEmail: () =>
    request<{ ok: boolean }>('/api/governance/notifications/test-email', { method: 'POST' }),
  markGovernanceNotificationRead: (id: string) =>
    request<{ ok: boolean }>(`/api/governance/notifications/${encodeURIComponent(id)}/read`, {
      method: 'POST',
    }),
  markAllGovernanceNotificationsRead: () =>
    request<{ ok: boolean; updated: number }>('/api/governance/notifications/read-all', {
      method: 'POST',
    }),
  getGovernanceSecurityAlerts: (params?: { unresolvedOnly?: boolean; severity?: string; type?: string }) => {
    const qs = new URLSearchParams();
    if (params?.unresolvedOnly) qs.set('unresolvedOnly', 'true');
    if (params?.severity && params.severity !== 'all') qs.set('severity', params.severity);
    if (params?.type && params.type !== 'all') qs.set('type', params.type);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{
      ok: boolean;
      unresolvedCount: number;
      alerts: SecurityAlertDto[];
    }>(`/api/governance/security-alerts${suffix}`);
  },
  resolveSecurityAlert: (id: string) =>
    request<{ ok: boolean }>(`/api/governance/security-alerts/${encodeURIComponent(id)}/resolve`, {
      method: 'POST',
    }),
  resolveAllSecurityAlerts: () =>
    request<{ ok: boolean; updated: number }>('/api/governance/security-alerts/resolve-all', {
      method: 'POST',
    }),
};

export interface OwnerNotificationDto {
  id: string;
  event: string;
  title: string;
  message: string;
  severity: 'info' | 'warning' | 'critical';
  actorUserId?: string;
  actorName?: string;
  read: boolean;
  createdAt: string;
  emailStatus?: 'skipped' | 'sent' | 'failed';
  emailError?: string;
}

export interface OwnerNotificationSettingsDto {
  inAppEnabled: boolean;
  emailEnabled: boolean;
  senderAccountId: string;
  recipientEmail: string;
  cooldownMinutes: number;
  events: {
    account_added: boolean;
    account_modified: boolean;
    pipeline_created: boolean;
    campaign_started: boolean;
    sending_error: boolean;
    config_changed: boolean;
    employee_offboarded: boolean;
  };
}

export interface SecurityAlertDto {
  id: string;
  type: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  message: string;
  actorUserId?: string;
  actorEmail?: string;
  actorName?: string;
  ip?: string;
  path?: string;
  method?: string;
  targetId?: string;
  resolved: boolean;
  resolvedAt?: string;
  createdAt: string;
}

export interface EmployeePerformanceDto {
  userId: string;
  userName: string;
  userEmail: string;
  role: string;
  status: string;
  offboarded: boolean;
  pipelinesCreated: number;
  campaignsExecuted: number;
  emailsSent: number;
  failedEmails: number;
  replies: number;
  lastActivityAt: string | null;
  recentActivity: Array<{
    id: string;
    userId: string;
    userName: string;
    userEmail: string;
    action: string;
    target: string;
    category: string;
    createdAt: string;
  }>;
}


