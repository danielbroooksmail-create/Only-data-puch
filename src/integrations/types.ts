export type IntegrationProviderId =
  | 'wordpress'
  | 'google-tag-manager'
  | 'make'
  | 'zapier';

export type CanonicalEventName =
  | 'lead.created'
  | 'lead.updated'
  | 'lead.deleted'
  | 'account.created'
  | 'pipeline.record_created'
  | 'pipeline.record_updated'
  | 'form.submitted'
  | 'contact_form.submitted'
  | 'page.view'
  | 'landing_page.view'
  | 'user.registered'
  | 'woocommerce.purchase'
  | 'woocommerce.order_created'
  | 'conversion.completed'
  | 'custom.event';

export interface InternalIntegrationEvent {
  id: string;
  event: CanonicalEventName | string;
  source: IntegrationProviderId;
  siteId: string;
  timestamp: string;
  data: Record<string, unknown>;
  signatureVerified?: boolean;
  deliveryStatus: 'processed' | 'rejected' | 'queued' | 'failed';
  errorMessage?: string;
}

export interface EncryptedSecretPayload {
  alg: 'aes-256-gcm';
  iv: string;
  tag: string;
  ciphertext: string;
  mask: string;
}

export interface WordPressPairingCode {
  codeHash: string;
  codePreview: string;
  createdAt: number;
  expiresAt: number;
  consumed: boolean;
  targetSheet: string;
}

export interface WordPressConnectionRecord {
  siteId: string;
  siteUrl: string;
  siteName: string;
  wpVersion?: string;
  phpVersion?: string;
  pluginVersion?: string;
  woocommerceInstalled?: boolean;
  activeFormPlugins?: string[];
  connected: boolean;
  pairedAt?: string;
  lastSyncAt?: string;
  lastHealthCheckAt?: string;
  lastEventAt?: string;
  lastError?: string;
  totalEvents?: number;
  trackingEnabled?: boolean;
  trackPageViews?: boolean;
  trackForms?: boolean;
  trackUsers?: boolean;
  respectDnt?: boolean;
  requireConsent?: boolean;
  syncForms: boolean;
  syncLeads: boolean;
  syncSiteInfo: boolean;
  woocommerceEnabled: boolean;
  targetSheet: string;
  encryptedSigningSecret?: EncryptedSecretPayload;
}

export interface GtmSiteConfig {
  siteId: string;
  installed: boolean;
  trackForms: boolean;
  respectDnt: boolean;
  requireConsent: boolean;
  targetSheet: string;
  totalEvents: number;
  lastEventAt?: string;
  createdAt: string;
}

export interface OAuthClientRecord {
  clientId: string;
  provider: 'make' | 'zapier';
  name: string;
  redirectUris: string[];
  clientSecretHash: string;
  clientSecretMask: string;
  createdAt: string;
}

export interface OAuthAccessTokenRecord {
  id: string;
  provider: 'make' | 'zapier';
  clientId: string;
  tokenHash: string;
  refreshTokenHash: string;
  tokenMask: string;
  scopes: string[];
  expiresAt: number;
  refreshExpiresAt: number;
  revoked: boolean;
  createdAt: string;
  lastUsedAt?: string;
}

export interface WebhookSubscriptionRecord {
  id: string;
  provider: 'make' | 'zapier';
  event: string;
  targetUrl: string;
  encryptedSigningSecret?: EncryptedSecretPayload;
  active: boolean;
  createdAt: string;
  lastDeliveredAt?: string;
  failureCount: number;
}

export interface IntegrationAuditEntry {
  id: string;
  provider: IntegrationProviderId | 'system';
  action: string;
  status: 'success' | 'warning' | 'error';
  message: string;
  timestamp: string;
}

export interface IntegrationStateStore {
  wordpress: WordPressConnectionRecord | null;
  wordpressPairing: WordPressPairingCode | null;
  gtm: GtmSiteConfig;
  oauthClients: Record<'make' | 'zapier', OAuthClientRecord | null>;
  oauthTokens: OAuthAccessTokenRecord[];
  webhookSubscriptions: WebhookSubscriptionRecord[];
  events: InternalIntegrationEvent[];
  auditLogs: IntegrationAuditEntry[];
}

export interface IntegrationRegistryEntry {
  id: IntegrationProviderId;
  name: string;
  category: string;
  shortDesc: string;
  authType: string;
  supportsTriggers: string[];
  supportsActions: string[];
  supportsSearches: string[];
  sourceDirectory: string;
}
