import crypto from 'crypto';
import {
  encryptSecret,
  generateRandomToken,
  hashSecret,
  maskSecret,
  safeCompareHex,
} from './credentials.ts';
import { recordIntegrationAudit } from './event-log.ts';
import type {
  IntegrationStateStore,
  OAuthAccessTokenRecord,
  OAuthClientRecord,
  WordPressConnectionRecord,
} from './types.ts';
import { validateSiteUrl } from './validation.ts';

interface PendingOAuthCode {
  codeHash: string;
  provider: 'make' | 'zapier';
  clientId: string;
  redirectUri: string;
  scopes: string[];
  codeChallenge?: string;
  codeChallengeMethod?: string;
  expiresAt: number;
  consumed: boolean;
}

const pendingOAuthCodes = new Map<string, PendingOAuthCode>();

const ALLOWED_OAUTH_REDIRECT_HOSTS = [
  'www.make.com',
  'make.com',
  'www.integromat.com',
  'integromat.com',
  'zapier.com',
  'www.zapier.com',
];

export const DEFAULT_OAUTH_REDIRECT_URIS: Record<'make' | 'zapier', string[]> = {
  make: [
    'https://www.make.com/oauth/cb/app',
    'https://www.integromat.com/oauth/cb/app',
  ],
  zapier: ['https://zapier.com/dashboard/auth/oauth/return/AppCLIAPI/'],
};

export function isValidOAuthRedirectUri(
  rawUri: string,
  registeredUris: string[]
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUri.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && process.env.NODE_ENV === 'production') {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return false;
  }
  if (registeredUris.includes(parsed.toString())) {
    return true;
  }
  if (
    ALLOWED_OAUTH_REDIRECT_HOSTS.includes(parsed.hostname.toLowerCase()) &&
    parsed.protocol === 'https:'
  ) {
    return true;
  }
  return false;
}

export function generateWordPressPairingCode(
  store: IntegrationStateStore,
  targetSheet: string,
  persist: () => void
): { pairingCode: string; expiresAt: string; targetSheet: string } {
  const rawCode = `LOPS-WP-${crypto.randomBytes(4).toString('hex').toUpperCase()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const now = Date.now();
  const expiresAt = now + 10 * 60 * 1000;

  store.wordpressPairing = {
    codeHash: hashSecret(rawCode),
    codePreview: `${rawCode.slice(0, 12)}••••`,
    createdAt: now,
    expiresAt,
    consumed: false,
    targetSheet: targetSheet || 'sales',
  };

  recordIntegrationAudit(store, {
    provider: 'wordpress',
    action: 'pairing.code_generated',
    status: 'success',
    message: 'Generated single-use WordPress pairing code (10-minute TTL).',
  });
  persist();

  return {
    pairingCode: rawCode,
    expiresAt: new Date(expiresAt).toISOString(),
    targetSheet: store.wordpressPairing.targetSheet,
  };
}

export function completeWordPressPairing(
  store: IntegrationStateStore,
  params: {
    pairingCode: string;
    siteUrl: string;
    siteName: string;
    wpVersion?: string;
    phpVersion?: string;
    pluginVersion?: string;
    woocommerceInstalled?: boolean;
    activeFormPlugins?: string[];
    preferredSiteId?: string;
  },
  persist: () => void
): {
  ok: boolean;
  error?: string;
  siteId?: string;
  signingSecret?: string;
  connection?: WordPressConnectionRecord;
} {
  const pairing = store.wordpressPairing;
  if (!pairing) {
    return {
      ok: false,
      error: 'No active pairing code found. Generate a new pairing code in LedgerOps.',
    };
  }
  if (pairing.consumed) {
    return {
      ok: false,
      error: 'This pairing code has already been used.',
    };
  }
  if (Date.now() > pairing.expiresAt) {
    return {
      ok: false,
      error: 'Pairing code expired. Generate a new code in LedgerOps.',
    };
  }

  const submittedHash = hashSecret(params.pairingCode.trim().toUpperCase());
  if (!safeCompareHex(submittedHash, pairing.codeHash)) {
    recordIntegrationAudit(store, {
      provider: 'wordpress',
      action: 'pairing.failed',
      status: 'warning',
      message: 'Rejected WordPress pairing attempt with invalid pairing code.',
    });
    persist();
    return { ok: false, error: 'Invalid pairing code.' };
  }

  const urlCheck = validateSiteUrl(params.siteUrl);
  if (!urlCheck.valid || !urlCheck.normalized) {
    return { ok: false, error: urlCheck.error ?? 'Invalid WordPress site URL.' };
  }

  // Consume single-use pairing code immediately
  pairing.consumed = true;

  const cleanPreferred = params.preferredSiteId
    ? params.preferredSiteId.toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40)
    : '';
  const siteId =
    cleanPreferred.length >= 4
      ? cleanPreferred
      : `wp_${crypto.randomBytes(8).toString('hex')}`;
  const signingSecret = generateRandomToken('lops_whsec_', 24);
  const nowIso = new Date().toISOString();

  const connection: WordPressConnectionRecord = {
    siteId,
    siteUrl: urlCheck.normalized,
    siteName: (params.siteName || urlCheck.normalized).trim().slice(0, 120),
    wpVersion: params.wpVersion?.trim().slice(0, 32),
    phpVersion: params.phpVersion?.trim().slice(0, 32),
    pluginVersion: params.pluginVersion?.trim().slice(0, 32),
    woocommerceInstalled: Boolean(params.woocommerceInstalled),
    activeFormPlugins: Array.isArray(params.activeFormPlugins)
      ? params.activeFormPlugins.slice(0, 10).map((s) => String(s).slice(0, 50))
      : [],
    connected: true,
    pairedAt: nowIso,
    lastSyncAt: nowIso,
    lastHealthCheckAt: nowIso,
    totalEvents: 0,
    trackingEnabled: true,
    trackPageViews: true,
    trackForms: true,
    trackUsers: true,
    respectDnt: true,
    requireConsent: false,
    syncForms: true,
    syncLeads: true,
    syncSiteInfo: true,
    woocommerceEnabled: Boolean(params.woocommerceInstalled),
    targetSheet: pairing.targetSheet || 'sales',
    encryptedSigningSecret: encryptSecret(signingSecret),
  };

  store.wordpress = connection;
  recordIntegrationAudit(store, {
    provider: 'wordpress',
    action: 'pairing.completed',
    status: 'success',
    message: `Paired WordPress site ${connection.siteUrl} (${siteId}).`,
  });
  persist();

  return {
    ok: true,
    siteId,
    signingSecret,
    connection,
  };
}

export function connectWordPressWithApiToken(
  store: IntegrationStateStore,
  params: {
    apiToken: string;
    siteUrl: string;
    siteName: string;
    wpVersion?: string;
    phpVersion?: string;
    pluginVersion?: string;
    woocommerceInstalled?: boolean;
    activeFormPlugins?: string[];
    preferredSiteId?: string;
    targetSheet?: string;
  },
  verifyApiToken: (rawToken: string) => { valid: boolean; error?: string },
  persist: () => void
): {
  ok: boolean;
  error?: string;
  siteId?: string;
  signingSecret?: string;
  connection?: WordPressConnectionRecord;
} {
  const tokenCheck = verifyApiToken(params.apiToken);
  if (!tokenCheck.valid) {
    recordIntegrationAudit(store, {
      provider: 'wordpress',
      action: 'connect.token_rejected',
      status: 'warning',
      message: tokenCheck.error || 'Rejected WordPress connection attempt with invalid API token.',
    });
    persist();
    return {
      ok: false,
      error: tokenCheck.error || 'Invalid or revoked LedgerOps API access token.',
    };
  }

  const urlCheck = validateSiteUrl(params.siteUrl);
  if (!urlCheck.valid || !urlCheck.normalized) {
    return { ok: false, error: urlCheck.error ?? 'Invalid WordPress site URL.' };
  }

  const cleanPreferred = params.preferredSiteId
    ? params.preferredSiteId.toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40)
    : '';
  const siteId =
    cleanPreferred.length >= 4
      ? cleanPreferred
      : `wp_${crypto.randomBytes(8).toString('hex')}`;
  const signingSecret = generateRandomToken('lops_whsec_', 24);
  const nowIso = new Date().toISOString();

  const connection: WordPressConnectionRecord = {
    siteId,
    siteUrl: urlCheck.normalized,
    siteName: (params.siteName || urlCheck.normalized).trim().slice(0, 120),
    wpVersion: params.wpVersion?.trim().slice(0, 32),
    phpVersion: params.phpVersion?.trim().slice(0, 32),
    pluginVersion: params.pluginVersion?.trim().slice(0, 32),
    woocommerceInstalled: Boolean(params.woocommerceInstalled),
    activeFormPlugins: Array.isArray(params.activeFormPlugins)
      ? params.activeFormPlugins.slice(0, 10).map((s) => String(s).slice(0, 50))
      : [],
    connected: true,
    pairedAt: nowIso,
    lastSyncAt: nowIso,
    lastHealthCheckAt: nowIso,
    totalEvents: 0,
    trackingEnabled: true,
    trackPageViews: true,
    trackForms: true,
    trackUsers: true,
    respectDnt: true,
    requireConsent: false,
    syncForms: true,
    syncLeads: true,
    syncSiteInfo: true,
    woocommerceEnabled: Boolean(params.woocommerceInstalled),
    targetSheet: params.targetSheet || 'sales',
    encryptedSigningSecret: encryptSecret(signingSecret),
  };

  store.wordpress = connection;
  recordIntegrationAudit(store, {
    provider: 'wordpress',
    action: 'connect.token_completed',
    status: 'success',
    message: `Connected WordPress site ${connection.siteUrl} (${siteId}) using API token.`,
  });
  persist();

  return {
    ok: true,
    siteId,
    signingSecret,
    connection,
  };
}

export function createOrRotateOAuthClient(
  store: IntegrationStateStore,
  provider: 'make' | 'zapier',
  customRedirectUri: string | undefined,
  persist: () => void
): { client: OAuthClientRecord; plainClientSecret: string } {
  const clientId = `lops_${provider}_${crypto.randomBytes(8).toString('hex')}`;
  const plainClientSecret = generateRandomToken(`lops_cs_${provider}_`, 24);
  const redirectUris = [...DEFAULT_OAUTH_REDIRECT_URIS[provider]];
  if (customRedirectUri?.trim()) {
    try {
      const parsed = new URL(customRedirectUri.trim());
      if (parsed.protocol === 'https:' || process.env.NODE_ENV !== 'production') {
        redirectUris.unshift(parsed.toString());
      }
    } catch {
      // Ignore malformed custom redirect URI
    }
  }

  // Revoke previous tokens issued for this provider upon credential rotation
  for (const tok of store.oauthTokens) {
    if (tok.provider === provider) {
      tok.revoked = true;
    }
  }

  const record: OAuthClientRecord = {
    clientId,
    provider,
    name: provider === 'make' ? 'LedgerOps Make Custom App' : 'LedgerOps Zapier App',
    redirectUris,
    clientSecretHash: hashSecret(plainClientSecret),
    clientSecretMask: maskSecret(plainClientSecret),
    createdAt: new Date().toISOString(),
  };

  store.oauthClients[provider] = record;
  recordIntegrationAudit(store, {
    provider,
    action: 'oauth.client_created',
    status: 'success',
    message: `Issued OAuth 2.0 client ${clientId} for ${provider}.`,
  });
  persist();

  return { client: record, plainClientSecret };
}

export function issueOAuthAuthorizationCode(params: {
  client: OAuthClientRecord;
  redirectUri: string;
  scopes: string[];
  codeChallenge?: string;
  codeChallengeMethod?: string;
}): string {
  const code = generateRandomToken('lops_code_', 20);
  const codeHash = hashSecret(code);
  pendingOAuthCodes.set(codeHash, {
    codeHash,
    provider: params.client.provider,
    clientId: params.client.clientId,
    redirectUri: params.redirectUri,
    scopes: params.scopes,
    codeChallenge: params.codeChallenge,
    codeChallengeMethod: params.codeChallengeMethod,
    expiresAt: Date.now() + 5 * 60 * 1000,
    consumed: false,
  });
  return code;
}

export function exchangeOAuthCodeForToken(
  store: IntegrationStateStore,
  params: {
    code: string;
    clientId: string;
    clientSecret?: string;
    redirectUri?: string;
    codeVerifier?: string;
  },
  persist: () => void
): {
  ok: boolean;
  error?: string;
  accessToken?: string;
  refreshToken?: string;
  expiresIn?: number;
  scope?: string;
} {
  const codeHash = hashSecret(params.code.trim());
  const pending = pendingOAuthCodes.get(codeHash);
  if (!pending || pending.consumed || Date.now() > pending.expiresAt) {
    return { ok: false, error: 'Authorization code is invalid or expired.' };
  }

  const client = store.oauthClients[pending.provider];
  if (!client || client.clientId !== params.clientId) {
    return { ok: false, error: 'Invalid client_id.' };
  }

  if (params.redirectUri && params.redirectUri !== pending.redirectUri) {
    return { ok: false, error: 'Mismatched redirect_uri.' };
  }

  // Verify either client_secret or PKCE code_verifier
  let verified = false;
  if (params.clientSecret) {
    verified = safeCompareHex(
      hashSecret(params.clientSecret.trim()),
      client.clientSecretHash
    );
  } else if (pending.codeChallenge && params.codeVerifier) {
    if (pending.codeChallengeMethod === 'S256') {
      const challenge = crypto
        .createHash('sha256')
        .update(params.codeVerifier)
        .digest('base64url');
      verified = challenge === pending.codeChallenge;
    } else {
      verified = params.codeVerifier === pending.codeChallenge;
    }
  }

  if (!verified) {
    recordIntegrationAudit(store, {
      provider: client.provider,
      action: 'oauth.token_exchange_failed',
      status: 'warning',
      message: 'Rejected OAuth token exchange due to invalid client credentials.',
    });
    persist();
    return { ok: false, error: 'Invalid client credentials or PKCE verifier.' };
  }

  pending.consumed = true;
  pendingOAuthCodes.delete(codeHash);

  const accessToken = generateRandomToken(`lops_oa_${client.provider}_`, 24);
  const refreshToken = generateRandomToken(`lops_oar_${client.provider}_`, 24);
  const now = Date.now();
  const expiresIn = 3600 * 24; // 24 hours

  const tokenRecord: OAuthAccessTokenRecord = {
    id: `oat_${now.toString(36)}`,
    provider: client.provider,
    clientId: client.clientId,
    tokenHash: hashSecret(accessToken),
    refreshTokenHash: hashSecret(refreshToken),
    tokenMask: maskSecret(accessToken),
    scopes: pending.scopes,
    expiresAt: now + expiresIn * 1000,
    refreshExpiresAt: now + 90 * 24 * 3600 * 1000,
    revoked: false,
    createdAt: new Date(now).toISOString(),
  };

  store.oauthTokens = [tokenRecord, ...store.oauthTokens].slice(0, 30);
  recordIntegrationAudit(store, {
    provider: client.provider,
    action: 'oauth.token_issued',
    status: 'success',
    message: `Issued OAuth access token (${tokenRecord.tokenMask}) for ${client.provider}.`,
  });
  persist();

  return {
    ok: true,
    accessToken,
    refreshToken,
    expiresIn,
    scope: pending.scopes.join(' '),
  };
}

export function refreshOAuthAccessToken(
  store: IntegrationStateStore,
  params: {
    refreshToken: string;
    clientId: string;
    clientSecret?: string;
  },
  persist: () => void
): {
  ok: boolean;
  error?: string;
  accessToken?: string;
  refreshToken?: string;
  expiresIn?: number;
  scope?: string;
} {
  const refreshHash = hashSecret(params.refreshToken.trim());
  const existing = store.oauthTokens.find(
    (t) => !t.revoked && safeCompareHex(refreshHash, t.refreshTokenHash)
  );
  if (!existing || Date.now() > existing.refreshExpiresAt) {
    return { ok: false, error: 'Refresh token is invalid or expired.' };
  }

  const client = store.oauthClients[existing.provider];
  if (!client || client.clientId !== params.clientId) {
    return { ok: false, error: 'Invalid client_id.' };
  }

  if (
    params.clientSecret &&
    !safeCompareHex(hashSecret(params.clientSecret.trim()), client.clientSecretHash)
  ) {
    return { ok: false, error: 'Invalid client_secret.' };
  }

  existing.revoked = true;
  const accessToken = generateRandomToken(`lops_oa_${client.provider}_`, 24);
  const newRefreshToken = generateRandomToken(`lops_oar_${client.provider}_`, 24);
  const now = Date.now();
  const expiresIn = 3600 * 24;

  const replacement: OAuthAccessTokenRecord = {
    id: `oat_${now.toString(36)}`,
    provider: client.provider,
    clientId: client.clientId,
    tokenHash: hashSecret(accessToken),
    refreshTokenHash: hashSecret(newRefreshToken),
    tokenMask: maskSecret(accessToken),
    scopes: existing.scopes,
    expiresAt: now + expiresIn * 1000,
    refreshExpiresAt: now + 90 * 24 * 3600 * 1000,
    revoked: false,
    createdAt: new Date(now).toISOString(),
  };

  store.oauthTokens = [replacement, ...store.oauthTokens].slice(0, 30);
  recordIntegrationAudit(store, {
    provider: client.provider,
    action: 'oauth.token_refreshed',
    status: 'success',
    message: `Refreshed OAuth access token (${replacement.tokenMask}) for ${client.provider}.`,
  });
  persist();

  return {
    ok: true,
    accessToken,
    refreshToken: newRefreshToken,
    expiresIn,
    scope: replacement.scopes.join(' '),
  };
}

export function verifyBearerOAuthToken(
  store: IntegrationStateStore,
  authHeader: string | undefined,
  requiredScope?: string
): {
  ok: boolean;
  error?: string;
  token?: OAuthAccessTokenRecord;
} {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return { ok: false, error: 'Missing Bearer authorization header.' };
  }
  const rawToken = authHeader.slice('Bearer '.length).trim();
  if (!rawToken) {
    return { ok: false, error: 'Empty Bearer token.' };
  }

  const incomingHash = hashSecret(rawToken);
  const record = store.oauthTokens.find(
    (t) => !t.revoked && safeCompareHex(incomingHash, t.tokenHash)
  );
  if (!record) {
    return { ok: false, error: 'Invalid or revoked access token.' };
  }
  if (Date.now() > record.expiresAt) {
    return { ok: false, error: 'Access token has expired.' };
  }
  if (
    requiredScope &&
    record.scopes.length > 0 &&
    !record.scopes.includes('*') &&
    !record.scopes.includes(requiredScope)
  ) {
    return { ok: false, error: `Insufficient scope: requires ${requiredScope}.` };
  }

  record.lastUsedAt = new Date().toISOString();
  return { ok: true, token: record };
}

export function revokeProviderOAuth(
  store: IntegrationStateStore,
  provider: 'make' | 'zapier',
  persist: () => void
): void {
  for (const tok of store.oauthTokens) {
    if (tok.provider === provider) {
      tok.revoked = true;
    }
  }
  for (const sub of store.webhookSubscriptions) {
    if (sub.provider === provider) {
      sub.active = false;
    }
  }
  recordIntegrationAudit(store, {
    provider,
    action: 'oauth.revoked',
    status: 'success',
    message: `Revoked all active OAuth tokens and webhook subscriptions for ${provider}.`,
  });
  persist();
}
