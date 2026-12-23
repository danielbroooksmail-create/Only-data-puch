export type DashboardSection =
  | 'pipeline'
  | 'campaigns'
  | 'governance'
  | 'profile';

export type PipelineAccessLevel = 'Private' | 'Shared' | 'Company-wide';

export interface PipelineAssignedUser {
  id: string;
  name: string;
  email: string;
}

export type AccountStatus = 'Active' | 'Onboarding' | 'Paused';

export interface ManagedAccount {
  id: string;
  accountCode: string;
  name: string;
  owner: string;
  tier: 'Enterprise' | 'Growth' | 'Standard';
  region: string;
  seats: number;
  status: AccountStatus;
  updatedAt: string;
}

export type PipelineCategoryId =
  | 'sales'
  | 'projects'
  | 'partnerships'
  | 'candidates'
  | 'job-applications'
  | 'investors'
  | 'fundraising'
  | 'orders'
  | 'real-estate'
  | 'support-tickets'
  | (string & {});

export type CanonicalColumnType =
  | 'text'
  | 'longText'
  | 'number'
  | 'currency'
  | 'percentage'
  | 'date'
  | 'datetime'
  | 'select'
  | 'checkbox'
  | 'email'
  | 'phone'
  | 'url';

/**
 * Legacy types retained strictly for lossless read/migration compatibility with existing persisted sheets.
 */
export type LegacyColumnType = 'stage' | 'contact' | 'tag';

export type SheetColumnType = CanonicalColumnType | LegacyColumnType;

export type ColumnAlign = 'left' | 'center' | 'right';

export type ColumnPermissionMode = 'editable' | 'readonly' | 'hidden';

export type CurrencyCode = 'USD' | 'EUR' | 'GBP' | 'CAD' | 'JPY';
export type DateDisplayPattern = 'YYYY-MM-DD' | 'MM/DD/YYYY' | 'DD/MM/YYYY' | 'MMM D, YYYY';

export interface ColumnFormatConfig {
  currencyCode?: CurrencyCode;
  decimals?: number;
  thousandsSeparator?: boolean;
  datePattern?: DateDisplayPattern;
  includeSeconds?: boolean;
}

export interface ColumnValidationRule {
  required?: boolean;
  min?: number;
  max?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  message?: string;
}

export type ConditionalFormatOperator =
  | 'equals'
  | 'notEquals'
  | 'contains'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'empty'
  | 'notEmpty';

export type ConditionalFormatTone = 'emerald' | 'amber' | 'rose' | 'blue' | 'slate';

export interface ConditionalFormatRule {
  id: string;
  colId: string;
  operator: ConditionalFormatOperator;
  value?: string;
  tone: ConditionalFormatTone;
}

export interface PipelineColumn {
  id: string;
  label: string;
  type: SheetColumnType;
  options?: string[];
  width?: number;
  hidden?: boolean;
  frozen?: boolean;
  align?: ColumnAlign;
  permission?: ColumnPermissionMode;
  defaultValue?: string;
  format?: ColumnFormatConfig;
  validation?: ColumnValidationRule;
}

export interface LeadTag {
  id: string;
  label: string;
  color: string;
}

export type CellWrapMode = 'overflow' | 'wrap' | 'clip';

export interface CellComment {
  id: string;
  text: string;
  author: string;
  createdAt: string;
}

export interface PipelineRow {
  id: string;
  cells: Record<string, string>;
  tags?: LeadTag[];
  comments?: Record<string, CellComment[]>;
  wrapping?: Record<string, CellWrapMode>;
}

export interface PipelineSheet {
  id: PipelineCategoryId;
  name: string;
  description: string;
  color?: string;
  icon?: string;
  tag?: string;
  tags?: LeadTag[];
  pinned?: boolean;
  version?: number;
  createdAt?: string;
  updatedAt?: string;
  createdByUserId?: string;
  createdByName?: string;
  originalCreatorUserId?: string;
  originalCreatorName?: string;
  assignedUserIds?: string[];
  assignedUsers?: PipelineAssignedUser[];
  accessLevel?: PipelineAccessLevel;
  accessPermission?: string;
  conditionalRules?: ConditionalFormatRule[];
  columns: PipelineColumn[];
  rows: PipelineRow[];
}

export interface PipelineSheetSummary {
  id: PipelineCategoryId;
  name: string;
  description: string;
  color?: string;
  icon?: string;
  tag?: string;
  tags?: LeadTag[];
  pinned?: boolean;
  version?: number;
  createdAt?: string;
  updatedAt?: string;
  createdByUserId?: string;
  createdByName?: string;
  assignedUserIds?: string[];
  assignedUsers?: PipelineAssignedUser[];
  accessLevel?: PipelineAccessLevel;
  accessPermission?: string;
  totalValue?: number;
  rowCount: number;
  columnCount: number;
}

export type ScriptStatus = 'Ready' | 'Running' | 'Failed';

export interface ScriptAttachment {
  id: string;
  name: string;
  size: number;
  type: string;
  dataUrl?: string;
}

export interface ScriptMessageStep {
  id: string;
  order: number;
  delayDays: number;
  sendTime?: string;
  subject: string;
  bodyHtml: string;
  bodyText: string;
  attachments?: ScriptAttachment[];
  confidentialDays?: number | null;
  plainTextMode?: boolean;
}

export interface ManagedScript {
  id: string;
  name: string;
  category: string;
  runtime: string;
  schedule: string;
  lastRun: string;
  status: ScriptStatus;
  content: string;
  messages?: ScriptMessageStep[];
}

export interface ActivityEntry {
  id: string;
  actor: string;
  action: string;
  target: string;
  dashboard: string;
  timestamp: string;
}

export interface OverviewSummary {
  totalAccounts: number;
  activeAccounts: number;
  openPipelineValue: number;
  openPipelineCount: number;
  closedWonValue: number;
  closedWonCount: number;
  totalScripts: number;
  readyScripts: number;
  failedScripts: number;
  stageBreakdown: Array<{
    stage: string;
    deals: number;
    value: number;
  }>;
  recentActivity: ActivityEntry[];
}

export interface ProfileUrlItem {
  id: string;
  label: string;
  url: string;
}

export interface UserProfile {
  fullName: string;
  email: string;
  role: string;
  department: string;
  location: string;
  address: string;
  postalCode: string;
  timezone: string;
  phone: string;
  bio: string;
  avatarUrl: string;
  profileUrls: ProfileUrlItem[];
  emailDigest: boolean;
  securityAlerts: boolean;
  twoFactorEnabled: boolean;
  updatedAt: string;
}

export interface WorkspaceGeneralSettings {
  workspaceName: string;
  supportEmail: string;
  defaultCurrency: 'USD' | 'EUR' | 'GBP' | 'CAD';
  dateFormat: 'YYYY-MM-DD' | 'MM/DD/YYYY' | 'DD/MM/YYYY';
  fiscalYearStart: 'January' | 'April' | 'July' | 'October';
  updatedAt: string;
}

export interface BrandSocialLink {
  id: string;
  platform: string;
  url: string;
}

export interface WorkspaceBrandAssets {
  companyDisplayName: string;
  primaryColor: string;
  accentColor: string;
  logoDataUrl: string;
  faviconDataUrl: string;
  emailFooterText: string;
  socialLinks: BrandSocialLink[];
  updatedAt: string;
}

export type EmailAccountProvider = 'Gmail' | 'Google Workspace' | 'Outlook';
export type EmailAccountStatus = 'Connected' | 'Needs Reauth' | 'Paused';

export interface ConnectedEmailAccount {
  id: string;
  provider: EmailAccountProvider;
  displayName: string;
  email: string;
  syncScope: string;
  status: EmailAccountStatus;
  connectedAt: string;
  lastSyncAt: string;
}

export type WorkspaceUserRole =
  | 'Administrator'
  | 'Owner'
  | 'Admin'
  | 'Editor'
  | 'Viewer';
export type WorkspaceUserStatus = 'Active' | 'Invited' | 'Suspended' | 'Disabled';

export interface WorkspaceUser {
  id: string;
  name: string;
  surname: string;
  email: string;
  phone: string;
  role: WorkspaceUserRole;
  status: WorkspaceUserStatus;
  enabled: boolean;
  twoFactorEnabled: boolean;
  addedAt: string;
  createdAt: string;
  offboardedAt?: string;
  offboardedReason?: string;
}

export type TokenValidityOption = 'Forever' | '30 days' | '7 days' | '1 day';

export interface ApiAccessToken {
  id: string;
  name: string;
  prefix: string;
  tokenValue?: string;
  tokenHash?: string;
  validity: TokenValidityOption;
  expirationLabel: string;
  scopes: string[];
  createdAt: string;
  lastUsedAt: string;
  status: 'Active' | 'Revoked';
}

export interface CustomEventDefinition {
  id: string;
  name: string;
  key: string;
  category: string;
  description: string;
  enabled: boolean;
  updatedAt: string;
}

export interface WebhookEndpoint {
  id: string;
  name: string;
  url: string;
  events: string[];
  active: boolean;
  secretMask: string;
  updatedAt: string;
}

export interface ConnectedStoreSettings {
  provider: 'Shopify' | 'WooCommerce' | 'Stripe Commerce' | 'Custom Storefront';
  storeName: string;
  storeDomain: string;
  syncInventory: boolean;
  syncOrders: boolean;
  connected: boolean;
  lastSyncedAt: string;
}

export type IntegrationAppId =
  | 'wordpress'
  | 'google-tag-manager'
  | 'make'
  | 'zapier';

export interface IntegrationRegistryItemDto {
  id: IntegrationAppId;
  name: string;
  category: string;
  shortDesc: string;
  authType: string;
  supportsTriggers: string[];
  supportsActions: string[];
  supportsSearches: string[];
  sourceDirectory: string;
}

export interface IntegrationEventDto {
  id: string;
  event: string;
  source: IntegrationAppId;
  siteId: string;
  timestamp: string;
  data: Record<string, unknown>;
  signatureVerified?: boolean;
  deliveryStatus: 'processed' | 'rejected' | 'queued' | 'failed';
  errorMessage?: string;
}

export interface WordPressOverviewDto {
  connected: boolean;
  siteId: string | null;
  siteUrl: string | null;
  siteName: string | null;
  wpVersion: string | null;
  phpVersion: string | null;
  pluginVersion: string | null;
  woocommerceInstalled: boolean;
  activeFormPlugins: string[];
  pairedAt: string | null;
  lastSyncAt: string | null;
  lastHealthCheckAt: string | null;
  lastEventAt: string | null;
  lastError: string | null;
  totalEvents: number;
  trackingEnabled: boolean;
  trackPageViews: boolean;
  trackForms: boolean;
  trackUsers: boolean;
  respectDnt: boolean;
  requireConsent: boolean;
  syncForms: boolean;
  syncLeads: boolean;
  syncSiteInfo: boolean;
  woocommerceEnabled: boolean;
  targetSheet: string;
  hasActivePairingCode: boolean;
  pairingExpiresAt: string | null;
  recentEvents: IntegrationEventDto[];
}

export interface GtmOverviewDto {
  siteId: string;
  installed: boolean;
  trackForms: boolean;
  respectDnt: boolean;
  requireConsent: boolean;
  targetSheet: string;
  totalEvents: number;
  lastEventAt: string | null;
  recentEvents: IntegrationEventDto[];
}

export interface OAuthAutomationOverviewDto {
  hasClient: boolean;
  clientId: string | null;
  clientSecretMask: string | null;
  redirectUris: string[];
  authenticated: boolean;
  activeTokenCount: number;
  tokenMask: string | null;
  lastUsedAt: string | null;
  activeWebhookCount: number;
  webhooks: Array<{
    id: string;
    event: string;
    targetUrl: string;
    lastDeliveredAt: string | null;
    failureCount: number;
  }>;
  recentEvents: IntegrationEventDto[];
}

export interface IntegrationAuditEntryDto {
  id: string;
  provider: IntegrationAppId | 'system';
  action: string;
  status: 'success' | 'warning' | 'error';
  message: string;
  timestamp: string;
}

export interface IntegrationOverviewResponse {
  registry: IntegrationRegistryItemDto[];
  wordpress: WordPressOverviewDto;
  gtm: GtmOverviewDto;
  make: OAuthAutomationOverviewDto;
  zapier: OAuthAutomationOverviewDto;
  auditLogs: IntegrationAuditEntryDto[];
}

export interface WordPressPairingStartResponse {
  pairingCode: string;
  expiresAt: string;
  targetSheet: string;
}

export interface OAuthClientCreateResponse {
  clientId: string;
  clientSecret: string;
  clientSecretMask: string;
  redirectUris: string[];
}

export interface IntegrationHealthResponse {
  healthy: boolean;
  status: string;
  checkedAt: string;
}

export interface WorkspaceAdminSettings {
  general: WorkspaceGeneralSettings;
  brandAssets: WorkspaceBrandAssets;
  connectedEmailAccounts: ConnectedEmailAccount[];
  users: WorkspaceUser[];
  apiTokens: ApiAccessToken[];
  customEvents: CustomEventDefinition[];
  webhooks: WebhookEndpoint[];
  connectedStore: ConnectedStoreSettings;
  integrations?: Record<string, unknown>;
}

export interface TwoFactorSetupResponse {
  setupId: string;
  qrDataUrl: string;
  manualKey: string;
  otpauthUri: string;
  issuer: string;
  accountLabel: string;
}

export interface TwoFactorVerifyResponse {
  verified: boolean;
  setupId: string;
  user?: WorkspaceUser;
}

