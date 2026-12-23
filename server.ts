import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import express from 'express';
import type { Request, Response } from 'express';
import QRCode from 'qrcode';
import type {
  AccountStatus,
  ActivityEntry,
  ApiAccessToken,
  BrandSocialLink,
  CellComment,
  CellWrapMode,
  ConnectedEmailAccount,
  ConnectedStoreSettings,
  CustomEventDefinition,
  EmailAccountProvider,
  EmailAccountStatus,
  LeadTag,
  ManagedAccount,
  ManagedScript,
  OverviewSummary,
  PipelineCategoryId,
  PipelineColumn,
  PipelineRow,
  PipelineSheet,
  PipelineSheetSummary,
  ProfileUrlItem,
  ScriptAttachment,
  ScriptMessageStep,
  ScriptStatus,
  TokenValidityOption,
  UserProfile,
  WebhookEndpoint,
  WorkspaceAdminSettings,
  WorkspaceBrandAssets,
  WorkspaceGeneralSettings,
  WorkspaceUser,
  WorkspaceUserRole,
  WorkspaceUserStatus,
} from './src/types/management.ts';
import {
  createDefaultIntegrationState,
  createIntegrationsRouter,
  normalizeIntegrationState,
  type IntegrationStateStore,
} from './src/integrations/index.ts';
import {
  buildDirectoryZipBuffer,
  buildWindowsCompatibleZipBuffer,
  writeDirectoryZipFiles,
} from './src/integrations/zip-builder.ts';
import {
  assertEncryptionKeyReady,
  decryptSecret,
  hashSecret,
} from './src/integrations/credentials.ts';
import type { EncryptedSecretPayload } from './src/integrations/types.ts';
import {
  countEmailRecipients,
  createLoginRateLimiter,
  getTrustedClientIp,
  parseTrustProxySetting,
  sanitizeScriptHtmlAllowlist,
  validateWebhookUrlWithDns,
} from './server/security.ts';
import {
  buildSheetMetaEntry,
  createStorageEngine,
  isValidSheetId,
  resolveSheetFilePath,
  SCHEMA_VERSION_V4,
  SCHEMA_VERSION_V5,
  StorageConflictError,
  StorageValidationError,
  writeFileAtomicSync,
  type SheetMetadataIndexEntry,
} from './server/storage.ts';
import {
  clearSessionCookie,
  createSessionStore,
  getSessionTokenFromRequest,
  hashPassword,
  normalizeAppRole,
  setSessionCookie,
  timingSafeEqualSecret,
  verifyCsrfProtection,
  verifyPassword,
  type AppRole,
  type AuthSessionUser,
} from './server/auth.ts';
import {
  createPendingLoginChallengeStore,
  createTwoFactorReplayGuard,
  encodeBase32,
  encryptTotpSecret,
  readDecryptedTotpSecret,
  verifyTotpCodeWithCounter,
} from './server/twoFactor.ts';
import {
  assertOperationsAllowedForRole,
  assertPutSheetAllowedForRole,
  canAccessPipeline,
  canEditPipelineRole,
  canManagePipelineAccess,
  computeCurrencyTotalForRole,
  computeSalesOverviewMetricsForRole,
  formatPipelineAccessPermission,
  getHiddenColumnIdSet,
  getReadOnlyColumnIdSet,
  isAdminRole,
  normalizePipelineAccessLevel,
  PermissionError,
  sanitizeSheetForRole,
} from './server/permissions.ts';
import {
  callAppsScriptEndpoint,
  classifyAppsScriptError,
  createGmailAccountStore,
  type GmailAccountType,
  isEncryptionKeyConfigured,
  redactSensitiveText,
} from './server/gmailSync.ts';
import {
  createGovernanceStore,
  type EmailAlertDispatcher,
  type OwnerNotificationEvent,
} from './server/governance.ts';

interface AuthenticatedRequest extends Request {
  authUser?: AuthSessionUser;
  authToken?: string;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = process.env.LEDGEROPS_DATA_DIR
  ? path.resolve(process.env.LEDGEROPS_DATA_DIR)
  : path.resolve(__dirname, '.data');
const DATA_FILE = path.join(DATA_DIR, 'console-state.json');
const storage = createStorageEngine(DATA_DIR);
const sessionStore = createSessionStore(DATA_DIR);
const gmailAccountStore = createGmailAccountStore(DATA_DIR);
const governanceStore = createGovernanceStore(DATA_DIR);
const twoFactorReplayGuard = createTwoFactorReplayGuard(DATA_DIR);
const pendingLoginChallenges = createPendingLoginChallengeStore();

const dispatchOwnerEmailAlert: EmailAlertDispatcher = async ({
  senderAccountId,
  recipientEmail,
  subject,
  body,
}) => {
  const resolved = gmailAccountStore.getWithSecret(senderAccountId);
  if (!resolved) throw new Error('Alert sender account not found.');
  if (!resolved.account.enabled) throw new Error('Alert sender account is disabled.');
  const alertRowId = `alert_${Date.now()}`;
  await callAppsScriptEndpoint(
    resolved.account.url,
    resolved.token,
    'scheduleCampaign',
    {
      clientRequestId: `owner_alert_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      name: subject.slice(0, 100),
      pipelineId: '_owner_alerts',
      pipelineName: 'Owner Alerts',
      emailColumn: 'Email',
      subjectTemplate: subject.slice(0, 180),
      bodyTemplate: body.slice(0, 5000),
      isHtml: false,
      senderName: 'LedgerOps Alerts',
      delaySeconds: 10,
      maxEmails: 1,
      skipAlreadySent: false,
      startAt: new Date(Date.now() + 5000).toISOString(),
      rows: [{ id: alertRowId, cells: { Email: recipientEmail } }],
    },
    { expectedEmail: resolved.account.email, timeoutMs: 25000 }
  );
};

interface ConsoleState {
  schemaVersion: number;
  accounts: ManagedAccount[];
  pipelineOrder: PipelineCategoryId[];
  pipelineSheets: Record<string, PipelineSheet>;
  scripts: ManagedScript[];
  activity: ActivityEntry[];
  profile: UserProfile;
  workspaceSettings: WorkspaceAdminSettings;
  userTwoFactorSecrets?: Record<string, EncryptedSecretPayload | string>;
  userPasswordHashes?: Record<string, string>;
  integrationEngine?: IntegrationStateStore;
}

const CURRENT_SCHEMA_VERSION = SCHEMA_VERSION_V4;
const DEFAULT_AVATAR = '/src/assets/images/avatar_admin_profile_1797437513212.jpg';

const DEFAULT_PIPELINE_ORDER: PipelineCategoryId[] = [
  'sales',
  'projects',
  'partnerships',
  'candidates',
  'job-applications',
  'investors',
  'fundraising',
  'orders',
  'real-estate',
  'support-tickets',
];

const DEFAULT_PIPELINE_TAGS: Record<string, string> = {
  sales: 'Revenue',
  projects: 'Operations',
  partnerships: 'Partnerships',
  candidates: 'Recruiting',
  'job-applications': 'Recruiting',
  investors: 'Finance',
  fundraising: 'Finance',
  orders: 'Operations',
  'real-estate': 'Facilities',
  'support-tickets': 'Support',
};

const DEFAULT_PIPELINE_LEAD_TAGS: Record<string, LeadTag> = {
  sales: { id: 'tag_def_sales', label: 'Revenue', color: '#059669' },
  projects: { id: 'tag_def_projects', label: 'Operations', color: '#2563eb' },
  partnerships: { id: 'tag_def_partnerships', label: 'Partnerships', color: '#d97706' },
  candidates: { id: 'tag_def_candidates', label: 'Recruiting', color: '#7c3aed' },
  'job-applications': { id: 'tag_def_job_applications', label: 'Recruiting', color: '#7c3aed' },
  investors: { id: 'tag_def_investors', label: 'Finance', color: '#0891b2' },
  fundraising: { id: 'tag_def_fundraising', label: 'Finance', color: '#0891b2' },
  orders: { id: 'tag_def_orders', label: 'Operations', color: '#2563eb' },
  'real-estate': { id: 'tag_def_real_estate', label: 'Facilities', color: '#ea580c' },
  'support-tickets': { id: 'tag_def_support_tickets', label: 'Support', color: '#475569' },
};

function resolveDefaultLeadTags(sheet: Pick<PipelineSheet, 'id' | 'tag'>): LeadTag[] {
  const mapped = DEFAULT_PIPELINE_LEAD_TAGS[sheet.id];
  if (mapped) {
    return [{ ...mapped }];
  }
  const label = sheet.tag?.trim() || 'General';
  return [
    {
      id: `tag_def_${sheet.id}`,
      label: label.slice(0, 32),
      color: '#2563eb',
    },
  ];
}

function createInitialPipelineSheets(): Record<string, PipelineSheet> {
  return {
    sales: {
      id: 'sales',
      name: 'Sales',
      description: 'Active deals, contacts, lead sources, and close dates.',
      tags: [{ ...DEFAULT_PIPELINE_LEAD_TAGS.sales }],
      pinned: true,
      columns: [
        { id: 'name', label: 'Name', type: 'text' },
        {
          id: 'stage',
          label: 'Stage',
          type: 'stage',
          options: ['Qualification', 'Proposal', 'Negotiation', 'Closed Won', 'At Risk'],
        },
        { id: 'contacts', label: 'Contacts and organizations', type: 'contact' },
        {
          id: 'leadSource',
          label: 'Lead Source',
          type: 'tag',
          options: ['Inbound Web', 'Partner Referral', 'Outbound', 'Conference', 'Direct'],
        },
        {
          id: 'priority',
          label: 'Priority',
          type: 'select',
          options: ['High', 'Medium', 'Low'],
        },
        {
          id: 'industry',
          label: 'Industry',
          type: 'select',
          options: ['Logistics', 'Energy', 'Infrastructure', 'Finance', 'Manufacturing'],
        },
        { id: 'dealSize', label: 'Deal Size', type: 'currency' },
        { id: 'companySize', label: 'Company Size', type: 'number' },
        { id: 'closeDate', label: 'Close Date', type: 'date' },
      ],
      rows: [
        {
          id: 'row_s1',
          cells: {
            name: 'Multi-Region Ledger Sync Expansion',
            stage: 'Negotiation',
            contacts: 'Elena Rostova · Northwind Logistics Ltd.',
            leadSource: 'Partner Referral',
            priority: 'High',
            industry: 'Logistics',
            dealSize: '42000',
            companySize: '420',
            closeDate: '2026-12-28',
          },
        },
        {
          id: 'row_s2',
          cells: {
            name: 'Dedicated Audit Cluster Provisioning',
            stage: 'Proposal',
            contacts: 'Marcus Vance · Meridian Freight Systems',
            leadSource: 'Inbound Web',
            priority: 'High',
            industry: 'Logistics',
            dealSize: '28500',
            companySize: '310',
            closeDate: '2027-01-12',
          },
        },
        {
          id: 'row_s3',
          cells: {
            name: 'Annual Seat Renewal & API Tier Upgrade',
            stage: 'Closed Won',
            contacts: 'Claire Lin · Helios Grid Partners',
            leadSource: 'Direct',
            priority: 'Medium',
            industry: 'Energy',
            dealSize: '34000',
            companySize: '185',
            closeDate: '2026-12-15',
          },
        },
        {
          id: 'row_s4',
          cells: {
            name: 'Automated Billing Reconciliation Rollout',
            stage: 'Qualification',
            contacts: 'Henrik Lindqvist · Boreal Data Centers',
            leadSource: 'Conference',
            priority: 'Medium',
            industry: 'Infrastructure',
            dealSize: '19000',
            companySize: '140',
            closeDate: '2027-01-24',
          },
        },
        {
          id: 'row_s5',
          cells: {
            name: 'Cold-Chain Telemetry Bridge',
            stage: 'At Risk',
            contacts: 'Daniel Brooks · Kestrel Cold Storage',
            leadSource: 'Outbound',
            priority: 'Low',
            industry: 'Manufacturing',
            dealSize: '14500',
            companySize: '95',
            closeDate: '2026-12-30',
          },
        },
      ],
    },
    projects: {
      id: 'projects',
      name: 'Projects',
      description: 'Active implementation workstreams, owners, and delivery dates.',
      tags: [{ ...DEFAULT_PIPELINE_LEAD_TAGS.projects }],
      pinned: true,
      columns: [
        { id: 'name', label: 'Project Name', type: 'text' },
        {
          id: 'stage',
          label: 'Phase',
          type: 'stage',
          options: ['Planning', 'In Progress', 'Review', 'Completed', 'Blocked'],
        },
        { id: 'owner', label: 'Project Lead', type: 'contact' },
        {
          id: 'priority',
          label: 'Priority',
          type: 'select',
          options: ['High', 'Medium', 'Low'],
        },
        { id: 'budget', label: 'Budget', type: 'currency' },
        { id: 'dueDate', label: 'Target Date', type: 'date' },
      ],
      rows: [
        {
          id: 'row_p1',
          cells: {
            name: 'US-West Cluster Failover Migration',
            stage: 'In Progress',
            owner: 'Marcus Vance',
            priority: 'High',
            budget: '18500',
            dueDate: '2026-12-29',
          },
        },
        {
          id: 'row_p2',
          cells: {
            name: 'SOC 2 Annual Evidence Automation',
            stage: 'Review',
            owner: 'Elena Rostova',
            priority: 'High',
            budget: '12000',
            dueDate: '2027-01-10',
          },
        },
        {
          id: 'row_p3',
          cells: {
            name: 'Partner Portal SSO Rollout',
            stage: 'Completed',
            owner: 'Claire Lin',
            priority: 'Medium',
            budget: '9400',
            dueDate: '2026-12-12',
          },
        },
      ],
    },
    partnerships: {
      id: 'partnerships',
      name: 'Partnerships',
      description: 'Channel partners, integration alliances, and joint agreements.',
      tags: [{ ...DEFAULT_PIPELINE_LEAD_TAGS.partnerships }],
      columns: [
        { id: 'name', label: 'Partner Organization', type: 'text' },
        {
          id: 'stage',
          label: 'Stage',
          type: 'stage',
          options: ['Outreach', 'Discovery', 'Legal Review', 'Active'],
        },
        { id: 'contact', label: 'Primary Contact', type: 'contact' },
        {
          id: 'type',
          label: 'Partnership Type',
          type: 'tag',
          options: ['Reseller', 'Technology', 'System Integrator'],
        },
        { id: 'targetDate', label: 'Target Launch', type: 'date' },
      ],
      rows: [
        {
          id: 'row_pt1',
          cells: {
            name: 'Nordic Cloud Integrators',
            stage: 'Legal Review',
            contact: 'Soren Lind · soren@nordiccloud.io',
            type: 'System Integrator',
            targetDate: '2027-01-20',
          },
        },
        {
          id: 'row_pt2',
          cells: {
            name: 'Cascade ERP Connectors',
            stage: 'Active',
            contact: 'Maya Chen · maya@cascadeerp.com',
            type: 'Technology',
            targetDate: '2026-12-01',
          },
        },
      ],
    },
    candidates: {
      id: 'candidates',
      name: 'Candidates',
      description: 'Recruiting candidates, interview stages, and target roles.',
      tags: [{ ...DEFAULT_PIPELINE_LEAD_TAGS.candidates }],
      columns: [
        { id: 'name', label: 'Candidate Name', type: 'text' },
        {
          id: 'stage',
          label: 'Stage',
          type: 'stage',
          options: ['Screen', 'Technical', 'Final Panel', 'Offer', 'Hired'],
        },
        { id: 'role', label: 'Target Role', type: 'tag' },
        { id: 'contact', label: 'Email / Contact', type: 'contact' },
        { id: 'source', label: 'Source', type: 'select', options: ['Referral', 'Direct', 'LinkedIn'] },
        { id: 'targetDate', label: 'Interview Date', type: 'date' },
      ],
      rows: [
        {
          id: 'row_c1',
          cells: {
            name: 'Priya Nair',
            stage: 'Final Panel',
            role: 'Senior Backend Engineer',
            contact: 'priya.nair@example.com',
            source: 'Referral',
            targetDate: '2026-12-19',
          },
        },
        {
          id: 'row_c2',
          cells: {
            name: 'Lucas Meyer',
            stage: 'Technical',
            role: 'Site Reliability Engineer',
            contact: 'lucas.meyer@example.com',
            source: 'Direct',
            targetDate: '2026-12-22',
          },
        },
      ],
    },
    'job-applications': {
      id: 'job-applications',
      name: 'Job Applications',
      description: 'Inbound role applications, review statuses, and recruiters.',
      tags: [{ ...DEFAULT_PIPELINE_LEAD_TAGS['job-applications'] }],
      columns: [
        { id: 'name', label: 'Applicant', type: 'text' },
        {
          id: 'stage',
          label: 'Status',
          type: 'stage',
          options: ['New', 'Reviewed', 'Shortlisted', 'Archived'],
        },
        { id: 'position', label: 'Position', type: 'tag' },
        { id: 'contact', label: 'Contact', type: 'contact' },
        { id: 'appliedDate', label: 'Applied Date', type: 'date' },
      ],
      rows: [
        {
          id: 'row_ja1',
          cells: {
            name: 'Hannah Alvarez',
            stage: 'Shortlisted',
            position: 'Operations Analyst',
            contact: 'hannah.a@example.com',
            appliedDate: '2026-12-14',
          },
        },
        {
          id: 'row_ja2',
          cells: {
            name: 'Devon Brooks',
            stage: 'Reviewed',
            position: 'Platform Support Lead',
            contact: 'devon.b@example.com',
            appliedDate: '2026-12-15',
          },
        },
      ],
    },
    investors: {
      id: 'investors',
      name: 'Investors',
      description: 'Investor relations, check sizes, and follow-up schedule.',
      tags: [{ ...DEFAULT_PIPELINE_LEAD_TAGS.investors }],
      columns: [
        { id: 'name', label: 'Firm / Investor', type: 'text' },
        {
          id: 'stage',
          label: 'Stage',
          type: 'stage',
          options: ['Intro', 'Partner Meeting', 'Due Diligence', 'Committed'],
        },
        { id: 'contact', label: 'Partner Contact', type: 'contact' },
        { id: 'checkSize', label: 'Target Allocation', type: 'currency' },
        { id: 'followUp', label: 'Next Follow-up', type: 'date' },
      ],
      rows: [
        {
          id: 'row_i1',
          cells: {
            name: 'Harborview Ventures',
            stage: 'Due Diligence',
            contact: 'Rachel Kim · rachel@harborview.vc',
            checkSize: '750000',
            followUp: '2026-12-21',
          },
        },
        {
          id: 'row_i2',
          cells: {
            name: 'Timberline Capital',
            stage: 'Partner Meeting',
            contact: 'Owen Grant · owen@timberline.vc',
            checkSize: '500000',
            followUp: '2027-01-06',
          },
        },
      ],
    },
    fundraising: {
      id: 'fundraising',
      name: 'Fundraising',
      description: 'Round milestones, commitments, and closing timelines.',
      tags: [{ ...DEFAULT_PIPELINE_LEAD_TAGS.fundraising }],
      columns: [
        { id: 'name', label: 'Tranche / Milestone', type: 'text' },
        {
          id: 'stage',
          label: 'Stage',
          type: 'stage',
          options: ['Targeted', 'Soft Circle', 'Term Sheet', 'Wired'],
        },
        { id: 'lead', label: 'Lead Syndicate', type: 'contact' },
        { id: 'amount', label: 'Commitment', type: 'currency' },
        { id: 'closeDate', label: 'Target Close', type: 'date' },
      ],
      rows: [
        {
          id: 'row_f1',
          cells: {
            name: 'Series B Lead Allocation',
            stage: 'Term Sheet',
            lead: 'Harborview Ventures',
            amount: '3500000',
            closeDate: '2027-02-01',
          },
        },
        {
          id: 'row_f2',
          cells: {
            name: 'Strategic Customer Co-Invest',
            stage: 'Soft Circle',
            lead: 'Helios Grid Partners',
            amount: '850000',
            closeDate: '2027-02-15',
          },
        },
      ],
    },
    orders: {
      id: 'orders',
      name: 'Orders',
      description: 'Purchase orders, fulfillment status, and delivery dates.',
      tags: [{ ...DEFAULT_PIPELINE_LEAD_TAGS.orders }],
      columns: [
        { id: 'name', label: 'Order Reference', type: 'text' },
        {
          id: 'stage',
          label: 'Fulfillment',
          type: 'stage',
          options: ['Received', 'Processing', 'Shipped', 'Delivered'],
        },
        { id: 'customer', label: 'Customer', type: 'contact' },
        { id: 'units', label: 'Units', type: 'number' },
        { id: 'total', label: 'Order Total', type: 'currency' },
        { id: 'shipDate', label: 'Ship Date', type: 'date' },
      ],
      rows: [
        {
          id: 'row_o1',
          cells: {
            name: 'PO-2026-914 · Rack Node Batch',
            stage: 'Shipped',
            customer: 'Northwind Logistics Ltd.',
            units: '12',
            total: '34200',
            shipDate: '2026-12-17',
          },
        },
        {
          id: 'row_o2',
          cells: {
            name: 'PO-2026-918 · Optical Kit',
            stage: 'Processing',
            customer: 'Boreal Data Centers',
            units: '25',
            total: '3625',
            shipDate: '2026-12-20',
          },
        },
      ],
    },
    'real-estate': {
      id: 'real-estate',
      name: 'Real Estate',
      description: 'Facility leases, colocation sites, and renewal timelines.',
      tags: [{ ...DEFAULT_PIPELINE_LEAD_TAGS['real-estate'] }],
      columns: [
        { id: 'name', label: 'Property / Site', type: 'text' },
        {
          id: 'stage',
          label: 'Status',
          type: 'stage',
          options: ['Touring', 'LOI', 'Under Contract', 'Leased'],
        },
        { id: 'broker', label: 'Broker / Landlord', type: 'contact' },
        { id: 'sqft', label: 'Sq. Ft.', type: 'number' },
        { id: 'monthlyCost', label: 'Monthly Lease', type: 'currency' },
        { id: 'moveDate', label: 'Target Date', type: 'date' },
      ],
      rows: [
        {
          id: 'row_re1',
          cells: {
            name: 'Seattle Operations Annex · Suite 400',
            stage: 'Leased',
            broker: 'Cascadia Commercial Group',
            sqft: '6400',
            monthlyCost: '18200',
            moveDate: '2026-11-01',
          },
        },
        {
          id: 'row_re2',
          cells: {
            name: 'Frankfurt Edge Cage B4',
            stage: 'Under Contract',
            broker: 'MainTower Colocation GmbH',
            sqft: '1800',
            monthlyCost: '9500',
            moveDate: '2027-01-15',
          },
        },
      ],
    },
    'support-tickets': {
      id: 'support-tickets',
      name: 'Support Tickets',
      description: 'Escalated customer issues, severity levels, and SLAs.',
      tags: [{ ...DEFAULT_PIPELINE_LEAD_TAGS['support-tickets'] }],
      columns: [
        { id: 'name', label: 'Ticket Summary', type: 'text' },
        {
          id: 'stage',
          label: 'Status',
          type: 'stage',
          options: ['Open', 'Investigating', 'Waiting on Client', 'Resolved'],
        },
        { id: 'requester', label: 'Requester', type: 'contact' },
        {
          id: 'priority',
          label: 'Severity',
          type: 'select',
          options: ['High', 'Medium', 'Low'],
        },
        { id: 'slaDate', label: 'SLA Target', type: 'date' },
      ],
      rows: [
        {
          id: 'row_st1',
          cells: {
            name: 'TKT-482 · Webhook retry timeout on EU-Central',
            stage: 'Investigating',
            requester: 'Claire Lin · Helios Grid Partners',
            priority: 'High',
            slaDate: '2026-12-16',
          },
        },
        {
          id: 'row_st2',
          cells: {
            name: 'TKT-479 · CSV export column mapping request',
            stage: 'Resolved',
            requester: 'Henrik Lindqvist · Boreal Data Centers',
            priority: 'Low',
            slaDate: '2026-12-15',
          },
        },
      ],
    },
  };
}

function createInitialState(): ConsoleState {
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    accounts: [
      {
        id: 'acc_101',
        accountCode: 'ACC-401',
        name: 'Northwind Logistics Ltd.',
        owner: 'Elena Rostova',
        tier: 'Enterprise',
        region: 'US-West',
        seats: 48,
        status: 'Active',
        updatedAt: '2026-12-16',
      },
      {
        id: 'acc_102',
        accountCode: 'ACC-402',
        name: 'Meridian Freight Systems',
        owner: 'Marcus Vance',
        tier: 'Enterprise',
        region: 'US-East',
        seats: 36,
        status: 'Active',
        updatedAt: '2026-12-15',
      },
      {
        id: 'acc_103',
        accountCode: 'ACC-403',
        name: 'Helios Grid Partners',
        owner: 'Claire Lin',
        tier: 'Growth',
        region: 'EU-Central',
        seats: 22,
        status: 'Active',
        updatedAt: '2026-12-15',
      },
      {
        id: 'acc_104',
        accountCode: 'ACC-404',
        name: 'Boreal Data Centers',
        owner: 'Henrik Lindqvist',
        tier: 'Growth',
        region: 'EU-North',
        seats: 15,
        status: 'Onboarding',
        updatedAt: '2026-12-14',
      },
      {
        id: 'acc_105',
        accountCode: 'ACC-405',
        name: 'Kestrel Cold Storage',
        owner: 'Daniel Brooks',
        tier: 'Standard',
        region: 'US-Central',
        seats: 12,
        status: 'Paused',
        updatedAt: '2026-12-11',
      },
    ],
    pipelineOrder: DEFAULT_PIPELINE_ORDER,
    pipelineSheets: createInitialPipelineSheets(),
    scripts: [],
    activity: [
      {
        id: 'act_01',
        actor: 'Claire Lin',
        action: 'Updated Sales sheet row',
        target: 'Helios Grid Partners',
        dashboard: 'Pipeline',
        timestamp: '2026-12-16 07:52',
      },
      {
        id: 'act_03',
        actor: 'Henrik Lindqvist',
        action: 'Started onboarding workflow',
        target: 'ACC-404 · Boreal Data Centers',
        dashboard: 'Accounts List',
        timestamp: '2026-12-15 16:40',
      },
      {
        id: 'act_04',
        actor: 'Marcus Vance',
        action: 'Updated proposal valuation',
        target: 'Meridian Freight Systems',
        dashboard: 'Pipeline',
        timestamp: '2026-12-15 11:05',
      },
    ],
    profile: {
      fullName: 'Daniel Brooks',
      email: 'daniel.brooks@ledgerops.io',
      role: 'Principal Systems Administrator',
      department: 'Operations',
      location: 'Seattle, WA',
      address: '410 Terry Ave N, Suite 320',
      postalCode: '98109',
      timezone: 'America/Los_Angeles',
      phone: '+1 (206) 555-0184',
      bio: 'Oversees managed client accounts, operational pipeline sheets, and scheduled automation scripts.',
      avatarUrl: DEFAULT_AVATAR,
      profileUrls: [
        {
          id: 'purl_1',
          label: 'LinkedIn',
          url: 'https://linkedin.com/in/daniel-brooks-ops',
        },
      ],
      emailDigest: true,
      securityAlerts: true,
      twoFactorEnabled: false,
      updatedAt: '2026-12-16 08:00',
    },
    workspaceSettings: createDefaultWorkspaceSettings(),
  };
}

function createDefaultWorkspaceSettings(): WorkspaceAdminSettings {
  return {
    general: {
      workspaceName: 'LedgerOps Console',
      supportEmail: 'ops-support@ledgerops.io',
      defaultCurrency: 'USD',
      dateFormat: 'YYYY-MM-DD',
      fiscalYearStart: 'January',
      updatedAt: '2026-12-16 08:00',
    },
    brandAssets: {
      companyDisplayName: 'LedgerOps',
      primaryColor: '#0f172a',
      accentColor: '#2563eb',
      logoDataUrl: '',
      faviconDataUrl: '',
      emailFooterText: 'LedgerOps Operations · Automated Management Console',
      socialLinks: [
        { id: 'soc_1', platform: 'Website', url: 'https://ledgerops.io' },
        { id: 'soc_2', platform: 'LinkedIn', url: 'https://linkedin.com/company/ledgerops' },
      ],
      updatedAt: '2026-12-16 08:00',
    },
    connectedEmailAccounts: [
      {
        id: 'mail_101',
        provider: 'Google Workspace',
        displayName: 'Primary Operations Workspace',
        email: 'daniel.brooks@ledgerops.io',
        syncScope: 'All Mail & Calendar',
        status: 'Connected',
        connectedAt: '2026-11-12',
        lastSyncAt: '2026-12-16 08:00',
      },
      {
        id: 'mail_102',
        provider: 'Gmail',
        displayName: 'Inbound Leads Relay',
        email: 'leads.ledgerops@gmail.com',
        syncScope: 'Inbox & Sent',
        status: 'Connected',
        connectedAt: '2026-11-28',
        lastSyncAt: '2026-12-16 07:52',
      },
      {
        id: 'mail_103',
        provider: 'Outlook',
        displayName: 'Enterprise Billing Desk',
        email: 'billing@northwind-ops.outlook.com',
        syncScope: 'Inbox & Sent',
        status: 'Connected',
        connectedAt: '2026-12-03',
        lastSyncAt: '2026-12-16 07:40',
      },
    ],
    users: [
      {
        id: 'usr_100',
        name: 'Lily',
        surname: 'David',
        email: 'info@peak-edge-digital.com',
        phone: '+1 (415) 555-0192',
        role: 'Administrator',
        status: 'Active',
        enabled: true,
        twoFactorEnabled: false,
        addedAt: '2026-12-16',
        createdAt: '2026-12-16 18:15:55',
      },
      {
        id: 'usr_101',
        name: 'Daniel',
        surname: 'Brooks',
        email: 'daniel.brooks@ledgerops.io',
        phone: '+1 (206) 555-0184',
        role: 'Owner',
        status: 'Active',
        enabled: true,
        twoFactorEnabled: false,
        addedAt: '2026-10-02',
        createdAt: '2026-10-02 09:30:12',
      },
      {
        id: 'usr_102',
        name: 'Elena',
        surname: 'Rostova',
        email: 'elena.rostova@ledgerops.io',
        phone: '+1 (312) 555-0148',
        role: 'Admin',
        status: 'Active',
        enabled: true,
        twoFactorEnabled: false,
        addedAt: '2026-10-14',
        createdAt: '2026-10-14 14:22:08',
      },
      {
        id: 'usr_103',
        name: 'Marcus',
        surname: 'Vance',
        email: 'marcus.vance@ledgerops.io',
        phone: '+1 (646) 555-0117',
        role: 'Editor',
        status: 'Active',
        enabled: true,
        twoFactorEnabled: false,
        addedAt: '2026-11-05',
        createdAt: '2026-11-05 11:05:44',
      },
    ],
    apiTokens: [],
    customEvents: [
      {
        id: 'evt_101',
        name: 'Deal Stage Changed',
        key: 'pipeline.deal_stage_changed',
        category: 'Pipeline',
        description: 'Triggered when a sales pipeline record moves between stages.',
        enabled: true,
        updatedAt: '2026-12-14',
      },
      {
        id: 'evt_102',
        name: 'Account Onboarded',
        key: 'account.onboarding_completed',
        category: 'Accounts',
        description: 'Triggered when a managed account switches to Active status.',
        enabled: true,
        updatedAt: '2026-12-12',
      },
    ],
    webhooks: [
      {
        id: 'wh_101',
        name: 'Operations Audit Sink',
        url: 'https://hooks.ledgerops.internal/audit-events',
        events: ['pipeline.deal_stage_changed', 'account.onboarding_completed'],
        active: true,
        secretMask: 'whsec_••••9d4a',
        updatedAt: '2026-12-15',
      },
    ],
    connectedStore: {
      provider: 'Shopify',
      storeName: 'LedgerOps Direct Hardware',
      storeDomain: 'ledgerops-direct.myshopify.com',
      syncInventory: true,
      syncOrders: true,
      connected: true,
      lastSyncedAt: '2026-12-16 07:50',
    },
    integrations: {},
  };
}

function loadState(): ConsoleState {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const raw = fs.readFileSync(DATA_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<ConsoleState>;
      if (
        (parsed.schemaVersion === CURRENT_SCHEMA_VERSION ||
          parsed.schemaVersion === SCHEMA_VERSION_V5) &&
        Array.isArray(parsed.accounts) &&
        Array.isArray(parsed.pipelineOrder) &&
        (parsed.schemaVersion === SCHEMA_VERSION_V5 || Boolean(parsed.pipelineSheets)) &&
        Array.isArray(parsed.scripts)
      ) {
        if (parsed.schemaVersion === SCHEMA_VERSION_V5 && !parsed.pipelineSheets) {
          (parsed as Partial<ConsoleState>).pipelineSheets = {};
        }
        const loaded = parsed as ConsoleState;
        let backfilled = false;
        for (const sheet of Object.values(loaded.pipelineSheets)) {
          if (!Array.isArray(sheet.tags) || sheet.tags.length === 0) {
            sheet.tags = resolveDefaultLeadTags(sheet);
            backfilled = true;
          }
        }
        const hasAnyPinnedFlag = Object.values(loaded.pipelineSheets).some(
          (sheet) => typeof sheet.pinned === 'boolean'
        );
        if (!hasAnyPinnedFlag) {
          if (loaded.pipelineSheets.sales) {
            loaded.pipelineSheets.sales.pinned = true;
          }
          if (loaded.pipelineSheets.projects) {
            loaded.pipelineSheets.projects.pinned = true;
          }
          backfilled = true;
        }
        if (loaded.profile) {
          if (typeof loaded.profile.address !== 'string') {
            loaded.profile.address = '410 Terry Ave N, Suite 320';
            loaded.profile.twoFactorEnabled = false;
            backfilled = true;
          }
          if (typeof loaded.profile.postalCode !== 'string') {
            loaded.profile.postalCode = '98109';
            backfilled = true;
          }
          if (!Array.isArray(loaded.profile.profileUrls)) {
            loaded.profile.profileUrls = [
              {
                id: 'purl_1',
                label: 'LinkedIn',
                url: 'https://linkedin.com/in/daniel-brooks-ops',
              },
            ];
            backfilled = true;
          }
        }
        if (!loaded.workspaceSettings) {
          loaded.workspaceSettings = createDefaultWorkspaceSettings();
          backfilled = true;
        } else {
          const defaults = createDefaultWorkspaceSettings();
          if (!Array.isArray(loaded.workspaceSettings.brandAssets.socialLinks)) {
            loaded.workspaceSettings.brandAssets.socialLinks = defaults.brandAssets.socialLinks;
            backfilled = true;
          }
          if (!Array.isArray(loaded.workspaceSettings.connectedEmailAccounts)) {
            loaded.workspaceSettings.connectedEmailAccounts = defaults.connectedEmailAccounts;
            backfilled = true;
          }
          if (Array.isArray(loaded.workspaceSettings.users)) {
            for (const user of loaded.workspaceSettings.users) {
              if (typeof user.surname !== 'string') {
                const parts = (user.name || '').trim().split(/\s+/);
                user.name = parts[0] || user.name;
                user.surname = parts.slice(1).join(' ') || 'Member';
                backfilled = true;
              }
              if (typeof user.phone !== 'string') {
                user.phone = '+1 (206) 555-0100';
                backfilled = true;
              }
              if (typeof user.enabled !== 'boolean') {
                user.enabled = user.status !== 'Disabled' && user.status !== 'Suspended';
                backfilled = true;
              }
              if (typeof user.twoFactorEnabled !== 'boolean') {
                user.twoFactorEnabled = false;
                backfilled = true;
              }
              if (typeof user.createdAt !== 'string') {
                user.createdAt = `${user.addedAt || '2026-12-16'} 09:00:00`;
                backfilled = true;
              }
            }
            if (!loaded.workspaceSettings.users.some((u) => u.id === 'usr_100')) {
              loaded.workspaceSettings.users = [
                defaults.users[0],
                ...loaded.workspaceSettings.users,
              ];
              backfilled = true;
            }
          }
          if (
            Array.isArray(loaded.workspaceSettings.apiTokens) &&
            loaded.workspaceSettings.apiTokens.length === 1 &&
            loaded.workspaceSettings.apiTokens[0]?.id === 'tok_101' &&
            !loaded.workspaceSettings.apiTokens[0]?.tokenValue &&
            !loaded.workspaceSettings.apiTokens[0]?.tokenHash
          ) {
            loaded.workspaceSettings.apiTokens = [];
            backfilled = true;
          }
          if (
            !loaded.workspaceSettings.integrations ||
            typeof loaded.workspaceSettings.integrations !== 'object'
          ) {
            loaded.workspaceSettings.integrations = {};
            backfilled = true;
          }
        }
        if (!loaded.userTwoFactorSecrets || typeof loaded.userTwoFactorSecrets !== 'object') {
          loaded.userTwoFactorSecrets = {};
        }
        if (!loaded.integrationEngine) {
          loaded.integrationEngine = createDefaultIntegrationState();
          backfilled = true;
        } else {
          loaded.integrationEngine = normalizeIntegrationState(loaded.integrationEngine);
        }
        if (parsed.schemaVersion === SCHEMA_VERSION_V5) {
          const metaMap =
            (parsed as unknown as { pipelineMeta?: Record<string, SheetMetadataIndexEntry> })
              .pipelineMeta ?? {};
          const hydratedSheets: Record<string, PipelineSheet> = {};
          for (const id of Object.keys(metaMap)) {
            if (!isValidSheetId(id)) continue;
            const sheetPath = resolveSheetFilePath(storage.sheetsDir, id);
            if (fs.existsSync(sheetPath)) {
              const sheetRaw = fs.readFileSync(sheetPath, 'utf-8');
              hydratedSheets[id] = JSON.parse(sheetRaw) as PipelineSheet;
            }
          }
          loaded.pipelineSheets = hydratedSheets;
        } else {
          // Overlay any per-sheet atomic files saved after a manual commit while preserving schemaVersion 4 main state.
          for (const id of Object.keys(loaded.pipelineSheets)) {
            if (!isValidSheetId(id)) continue;
            try {
              const sheetPath = resolveSheetFilePath(storage.sheetsDir, id);
              if (fs.existsSync(sheetPath)) {
                const diskSheet = JSON.parse(
                  fs.readFileSync(sheetPath, 'utf-8')
                ) as PipelineSheet;
                const memVer = loaded.pipelineSheets[id]?.version ?? 1;
                const diskVer = diskSheet?.version ?? 1;
                if (diskSheet && diskSheet.id === id && diskVer >= memVer) {
                  loaded.pipelineSheets[id] = diskSheet;
                }
              }
            } catch (overlayErr) {
              console.error(`Failed loading sheet overlay "${id}":`, overlayErr);
            }
          }
        }
        if (backfilled) {
          saveState(loaded);
        }
        return loaded;
      }
    }
  } catch (err) {
    console.error('Failed to load console state:', err);
  }
  const initial = createInitialState();
  initial.userTwoFactorSecrets = {};
  initial.integrationEngine = createDefaultIntegrationState();
  saveState(initial);
  return initial;
}

function saveState(state: ConsoleState): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (state.schemaVersion === SCHEMA_VERSION_V5) {
    const { pipelineSheets, ...rest } = state;
    const pipelineMeta: Record<string, SheetMetadataIndexEntry> = {};
    for (const [id, sheet] of Object.entries(pipelineSheets)) {
      pipelineMeta[id] = buildSheetMetaEntry(sheet);
    }
    writeFileAtomicSync(
      DATA_FILE,
      JSON.stringify({ ...rest, pipelineMeta }, null, 2)
    );
    return;
  }
  writeFileAtomicSync(DATA_FILE, JSON.stringify(state, null, 2));
}

function nextId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

function formatNow(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

function formatNowWithSeconds(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
}

function formatToday(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

const state: ConsoleState = loadState();

function recordActivity(action: string, target: string, dashboard: string): void {
  const entry: ActivityEntry = {
    id: `act_${Date.now().toString(36)}`,
    actor: state.profile.fullName,
    action,
    target,
    dashboard,
    timestamp: formatNow(),
  };
  state.activity = [entry, ...state.activity].slice(0, 12);
}

const app = express();
app.set('trust proxy', parseTrustProxySetting(process.env.TRUST_PROXY));
app.use((req: Request, res: Response, next) => {
  const isProd = process.env.NODE_ENV === 'production';
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      isProd
        ? "script-src 'self' 'unsafe-inline'"
        : "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' data: https://fonts.gstatic.com",
      "img-src 'self' data: blob: https:",
      isProd ? "connect-src 'self' https:" : "connect-src 'self' https: ws: wss:",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join('; ')
  );
  if (req.secure) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});
const loginRateLimiter = createLoginRateLimiter();
const verify2faRateLimiter = createLoginRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxPerEmailIp: 10,
  maxPerIp: 30,
});
const globalJsonParser = express.json({
  limit: '10mb',
  verify: (req, _res, buf) => {
    (req as Request & { rawBody?: string }).rawBody = buf.toString('utf8');
  },
});
const sheetCommitJsonParser = express.json({ limit: '25mb' });

app.use((req, res, next) => {
  if (
    req.method === 'POST' &&
    /^\/api\/pipeline\/sheets\/[^/]+\/commit$/.test(req.path)
  ) {
    next();
    return;
  }
  globalJsonParser(req, res, next);
});

function getEnvAdminPasscode(): string {
  return (process.env.ADMIN_PASSCODE ?? '').trim();
}

function getPrimaryAdminUser(): WorkspaceUser | undefined {
  return (
    state.workspaceSettings.users.find(
      (u) => normalizeAppRole(u.role) === 'Admin' && u.enabled && u.status !== 'Disabled' && u.status !== 'Suspended'
    ) ??
    state.workspaceSettings.users.find((u) => normalizeAppRole(u.role) === 'Admin') ??
    state.workspaceSettings.users[0]
  );
}

function hasAnyConfiguredPassword(): boolean {
  const hashes = state.userPasswordHashes;
  if (!hashes || typeof hashes !== 'object') return false;
  return Object.values(hashes).some(
    (h) => typeof h === 'string' && h.startsWith('scrypt$')
  );
}

function toAuthSessionUser(user: WorkspaceUser): AuthSessionUser {
  return {
    id: user.id,
    email: user.email,
    name: [user.name, user.surname].filter(Boolean).join(' ').trim() || user.email,
    role: normalizeAppRole(user.role),
  };
}

function resolveRequestAuth(req: Request): { user: AuthSessionUser; token: string } | null {
  const token = getSessionTokenFromRequest(req);
  if (!token) return null;
  const session = sessionStore.getSession(token, { touch: true });
  if (!session) return null;
  const userRecord = state.workspaceSettings.users.find((u) => u.id === session.userId);
  if (!userRecord || !userRecord.enabled || userRecord.status === 'Disabled' || userRecord.status === 'Suspended') {
    sessionStore.revokeSession(token);
    return null;
  }
  return { user: toAuthSessionUser(userRecord), token };
}

function isConsoleProtectedPath(req: Request): boolean {
  const p = req.path;
  if (!p.startsWith('/api/')) return false;
  // Auth endpoints manage their own session checks
  if (p.startsWith('/api/auth/')) return false;
  // External machine-to-machine OAuth, WordPress plugin, and GTM collector routes keep their own auth
  if (p.startsWith('/api/oauth/')) return false;
  if (p.startsWith('/api/integrations/v1/')) return false;
  if (p === '/api/integrations/oauth/me') return false;
  if (p === '/api/integrations/gtm/collect') return false;
  // Apps Script template, Chrome Extension bundle, and WordPress connector ZIP are protected & Admin-only
  if (p === '/api/integrations/wordpress/pair/complete') return false;
  if (p === '/api/integrations/wordpress/connect') return false;
  if (p === '/api/integrations/wordpress/register') return false;
  if (p === '/api/integrations/wordpress/health') return false;
  if (p === '/api/integrations/wordpress/status') return false;
  if (p === '/api/integrations/wordpress/verify') return false;
  if (p === '/api/integrations/wordpress/site-info') return false;
  if (p === '/api/integrations/wordpress/events') return false;
  if (p === '/api/integrations/wordpress/settings' && req.method === 'PUT') return false;
  if (p === '/api/integrations/wordpress/disconnect' && req.method === 'POST') return false;
  return true;
}

function isAdminOnlyConsoleRequest(req: Request): boolean {
  const p = req.path;
  const m = req.method.toUpperCase();
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') {
    // Only Admins may read sensitive API tokens/webhooks/user lists, governance panels,
    // accounts list, scripts, integrations overview, Apps Script source code, Chrome Extension bundle,
    // WordPress connector ZIP, quota reservations, or export Gmail secret bundles
    if (p === '/api/workspace-settings') return true;
    if (p.startsWith('/api/accounts')) return true;
    if (p.startsWith('/api/scripts')) return true;
    if (p === '/api/integrations/overview') return true;
    if (p === '/api/gmail-sync/apps-script') return true;
    if (p === '/api/gmail-sync/extension.zip') return true;
    if (p === '/api/integrations/wordpress/download') return true;
    if (p === '/api/gmail-sync/accounts/export-bundle') return true;
    if (/^\/api\/gmail-sync\/accounts\/[^/]+\/reservations$/.test(p)) return true;
    if (p.startsWith('/api/governance/')) return true;
    return false;
  }
  if (p === '/api/profile' && m === 'PUT') return true;
  if (p.startsWith('/api/accounts')) return true;
  if (p.startsWith('/api/scripts')) return true;
  if (p.startsWith('/api/workspace-settings')) return true;
  if (p.startsWith('/api/integrations/')) return true;
  if (p.startsWith('/api/governance/')) return true;
  // Gmail account config CRUD, quota bulk-updates, reservation resolution, and secret imports are Admin-only
  if (p === '/api/gmail-sync/accounts') return true;
  if (p === '/api/gmail-sync/accounts/import') return true;
  if (p === '/api/gmail-sync/accounts/bulk-quota') return true;
  if (/^\/api\/gmail-sync\/accounts\/[^/]+\/reservations\/[^/]+\/resolve$/.test(p)) return true;
  if (/^\/api\/gmail-sync\/accounts\/[^/]+$/.test(p) && (m === 'PATCH' || m === 'DELETE')) {
    return true;
  }
  if (p === '/api/pipeline/import') return true;
  // Editors may create pipelines (attributed to them) and manage access on their own pipelines
  if (/^\/api\/pipeline\/sheets\/[^/]+$/.test(p) && (m === 'PATCH' || m === 'DELETE')) {
    return true;
  }
  if (/^\/api\/pipeline\/sheets\/[^/]+\/columns/.test(p)) return true;
  return false;
}

function getCallerUser(req: Request): AuthSessionUser | null {
  return (req as AuthenticatedRequest).authUser ?? null;
}

function getCallerRole(req: Request): AppRole {
  return getCallerUser(req)?.role ?? 'Viewer';
}

function getRequestIp(req: Request): string {
  return getTrustedClientIp(req);
}

function formatUserDisplayName(user?: { name?: string; surname?: string; email?: string }): string {
  if (!user) return '';
  return [user.name, user.surname].filter(Boolean).join(' ').trim() || user.email || '';
}

function emitNotificationFromReq(
  req: Request,
  input: {
    event: OwnerNotificationEvent;
    title: string;
    message: string;
    severity?: 'info' | 'warning' | 'critical';
    targetType?: 'account' | 'pipeline' | 'campaign' | 'user' | 'config';
    targetId?: string;
    targetName?: string;
    forceEmail?: boolean;
  }
): void {
  const caller = getCallerUser(req);
  governanceStore.emitOwnerNotification(
    {
      ...input,
      actorUserId: caller?.id,
      actorName: caller?.name || caller?.email || 'System',
    },
    dispatchOwnerEmailAlert
  );
}

function assertPipelineAccess(
  req: Request,
  res: Response,
  sheet: PipelineSheet,
  action = 'access'
): boolean {
  const user = getCallerUser(req);
  if (!user) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return false;
  }
  if (canAccessPipeline(sheet, user)) return true;
  governanceStore.recordSecurityAlert({
    type: 'unauthorized_pipeline_access',
    severity: 'high',
    message: `${user.name} (${user.email}) attempted to ${action} restricted pipeline "${sheet.name}" (${sheet.id}).`,
    actorUserId: user.id,
    actorEmail: user.email,
    actorName: user.name,
    ip: getRequestIp(req),
    path: req.path,
    method: req.method,
    targetId: sheet.id,
  });
  governanceStore.recordApiAuthFailure({
    statusCode: 403,
    actorUserId: user.id,
    actorEmail: user.email,
    actorName: user.name,
    ip: getRequestIp(req),
    path: req.path,
    method: req.method,
  });
  res.status(403).json({ error: 'You do not have access to this pipeline.' });
  return false;
}

function enrichPipelineMetadata<T extends PipelineSheet | PipelineSheetSummary>(
  sheet: T,
  viewerRole: AppRole
): T {
  const level = normalizePipelineAccessLevel(sheet.accessLevel);
  const assignedIds = Array.isArray(sheet.assignedUserIds) ? sheet.assignedUserIds : [];
  const assignedUsers = assignedIds
    .map((uid) => state.workspaceSettings.users.find((u) => u.id === uid))
    .filter((u): u is WorkspaceUser => Boolean(u))
    .map((u) => ({ id: u.id, name: formatUserDisplayName(u), email: u.email }));
  return {
    ...sheet,
    accessLevel: level,
    accessPermission: formatPipelineAccessPermission(level, viewerRole),
    assignedUserIds: assignedIds,
    assignedUsers,
    ...(sheet.createdByUserId ? { createdByUserId: sheet.createdByUserId } : {}),
    ...(sheet.createdByName ? { createdByName: sheet.createdByName } : {}),
    ...(sheet.createdAt ? { createdAt: sheet.createdAt } : {}),
  };
}

// Public session & auth endpoints
app.get('/api/auth/session', (req: Request, res: Response) => {
  const envPasscodeConfigured = getEnvAdminPasscode().length > 0;
  const setupRequired = !envPasscodeConfigured && !hasAnyConfiguredPassword();
  const resolved = resolveRequestAuth(req);
  if (!resolved) {
    res.json({
      authenticated: false,
      setupRequired,
      envPasscodeConfigured,
    });
    return;
  }
  res.json({
    authenticated: true,
    user: resolved.user,
    setupRequired: false,
    envPasscodeConfigured,
  });
});

app.post('/api/auth/setup', (req: Request, res: Response) => {
  if (!verifyCsrfProtection(req)) {
    res.status(403).json({ error: 'Cross-origin setup request rejected.' });
    return;
  }
  if (getEnvAdminPasscode().length > 0) {
    res.status(409).json({ error: 'Admin passcode is configured via environment; sign in directly.' });
    return;
  }
  if (hasAnyConfiguredPassword()) {
    res.status(409).json({ error: 'Initial admin account has already been configured.' });
    return;
  }

  const body = req.body as { email?: string; password?: string; name?: string };
  const password = typeof body.password === 'string' ? body.password : '';
  if (password.length < 8) {
    res.status(400).json({ error: 'Password must be at least 8 characters.' });
    return;
  }

  let adminUser = getPrimaryAdminUser();
  if (!adminUser) {
    const cleanEmail = typeof body.email === 'string' && body.email.trim()
      ? body.email.trim().toLowerCase()
      : state.profile.email;
    adminUser = {
      id: nextId('usr'),
      name: typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 60) : 'Admin',
      surname: '',
      email: cleanEmail,
      phone: '',
      role: 'Admin',
      status: 'Active',
      enabled: true,
      twoFactorEnabled: false,
      addedAt: formatToday(),
      createdAt: formatNowWithSeconds(),
    };
    state.workspaceSettings.users = [adminUser, ...state.workspaceSettings.users];
  } else {
    if (typeof body.email === 'string' && body.email.trim()) {
      adminUser.email = body.email.trim().slice(0, 120);
    }
    adminUser.role = 'Admin';
    adminUser.enabled = true;
    adminUser.status = 'Active';
  }

  if (!state.userPasswordHashes) {
    state.userPasswordHashes = {};
  }
  state.userPasswordHashes[adminUser.id] = hashPassword(password);
  recordActivity('Completed initial admin setup', adminUser.email, 'Security');
  saveState(state);

  const authUser = toAuthSessionUser(adminUser);
  const existingToken = getSessionTokenFromRequest(req);
  const { token } = sessionStore.createSession(authUser, { replaceToken: existingToken });
  setSessionCookie(req, res, token);
  res.status(201).json({ authenticated: true, user: authUser });
});

app.post('/api/auth/login', (req: Request, res: Response) => {
  if (!verifyCsrfProtection(req)) {
    res.status(403).json({ error: 'Cross-origin sign-in request rejected.' });
    return;
  }

  const body = req.body as { email?: string; password?: string };
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (!email || !password) {
    res.status(400).json({ error: 'Email and password are required.' });
    return;
  }

  const clientIp = getRequestIp(req);
  const preCheck = loginRateLimiter.check(email, clientIp);
  if (!preCheck.allowed) {
    res.setHeader('Retry-After', String(preCheck.retryAfterSeconds));
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    governanceStore.recordSecurityAlert({
      type: 'failed_login',
      severity: 'high',
      message: `Login rate limit triggered (${preCheck.scope}) for "${email || 'unknown'}".`,
      actorEmail: email,
      ip: clientIp,
      path: req.path,
      method: req.method,
    });
    res.status(429).json({
      error: `Too many sign-in attempts. Try again in ${preCheck.retryAfterSeconds} seconds.`,
      retryAfterSeconds: preCheck.retryAfterSeconds,
    });
    return;
  }

  const envPasscode = getEnvAdminPasscode();
  const user = state.workspaceSettings.users.find(
    (u) => u.email.trim().toLowerCase() === email
  );

  const finishPasswordAuth = (targetUser: WorkspaceUser) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    loginRateLimiter.clearEmailForIp(email, clientIp);
    governanceStore.clearFailedLogins(email, clientIp);

    if (targetUser.twoFactorEnabled) {
      const secretResult = readDecryptedTotpSecret(state.userTwoFactorSecrets?.[targetUser.id]);
      if (!secretResult.ok) {
        governanceStore.recordSecurityAlert({
          type: 'two_factor_failure',
          severity: 'high',
          message: `Sign-in blocked for ${targetUser.email}: 2FA is enabled but the stored authenticator secret is ${secretResult.reason}.`,
          actorUserId: targetUser.id,
          actorEmail: targetUser.email,
          actorName: formatUserDisplayName(targetUser),
          ip: clientIp,
          path: req.path,
          method: req.method,
        });
        res.status(403).json({
          error:
            'Two-factor authentication is enabled for this account, but its authenticator secret cannot be verified. Contact your administrator.',
        });
        return;
      }
      const { challengeToken, expiresInSeconds } = pendingLoginChallenges.create({
        userId: targetUser.id,
        email: targetUser.email,
        ip: clientIp,
      });
      res.json({
        authenticated: false,
        requiresTwoFactor: true,
        challengeToken,
        expiresInSeconds,
        email: targetUser.email,
      });
      return;
    }

    const authUser = toAuthSessionUser(targetUser);
    // Session fixation protection: mint a brand-new session ID and revoke any prior one.
    const { token } = sessionStore.createSession(authUser, {
      replaceToken: getSessionTokenFromRequest(req),
    });
    setSessionCookie(req, res, token);
    res.json({ authenticated: true, user: authUser });
  };

  // Environment ADMIN_PASSCODE overrides any fallback hash for Admin accounts,
  // but still strictly enforces TOTP 2FA if enabled on that Admin account.
  if (envPasscode && timingSafeEqualSecret(password, envPasscode)) {
    const targetAdmin =
      user && normalizeAppRole(user.role) === 'Admin' ? user : undefined;
    if (targetAdmin) {
      if (!targetAdmin.enabled || targetAdmin.status === 'Disabled' || targetAdmin.status === 'Suspended') {
        loginRateLimiter.recordFailure(email, clientIp);
        governanceStore.recordFailedLogin({ email, ip: clientIp, reason: 'disabled' });
        res.status(401).json({ error: 'Invalid email or password.' });
        return;
      }
      finishPasswordAuth(targetAdmin);
      return;
    }
  }

  if (!user) {
    const limitState = loginRateLimiter.recordFailure(email, clientIp);
    governanceStore.recordFailedLogin({ email, ip: clientIp, reason: 'invalid' });
    if (!limitState.allowed) {
      res.setHeader('Retry-After', String(limitState.retryAfterSeconds));
      res.status(429).json({
        error: `Too many sign-in attempts. Try again in ${limitState.retryAfterSeconds} seconds.`,
        retryAfterSeconds: limitState.retryAfterSeconds,
      });
      return;
    }
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }
  if (!user.enabled || user.status === 'Disabled' || user.status === 'Suspended') {
    const limitState = loginRateLimiter.recordFailure(email, clientIp);
    governanceStore.recordFailedLogin({ email, ip: clientIp, reason: 'disabled' });
    if (!limitState.allowed) {
      res.setHeader('Retry-After', String(limitState.retryAfterSeconds));
      res.status(429).json({
        error: `Too many sign-in attempts. Try again in ${limitState.retryAfterSeconds} seconds.`,
        retryAfterSeconds: limitState.retryAfterSeconds,
      });
      return;
    }
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }

  const storedHash = state.userPasswordHashes?.[user.id];
  if (!storedHash || !verifyPassword(password, storedHash)) {
    const limitState = loginRateLimiter.recordFailure(email, clientIp);
    governanceStore.recordFailedLogin({ email, ip: clientIp, reason: 'invalid' });
    if (!limitState.allowed) {
      res.setHeader('Retry-After', String(limitState.retryAfterSeconds));
      res.status(429).json({
        error: `Too many sign-in attempts. Try again in ${limitState.retryAfterSeconds} seconds.`,
        retryAfterSeconds: limitState.retryAfterSeconds,
      });
      return;
    }
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }

  finishPasswordAuth(user);
});

app.post('/api/auth/login/verify-2fa', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (!verifyCsrfProtection(req)) {
    res.status(403).json({ error: 'Cross-origin verification request rejected.' });
    return;
  }

  const clientIp = getRequestIp(req);
  const ipLimit = verify2faRateLimiter.check('__ip__', clientIp);
  if (!ipLimit.allowed) {
    res.setHeader('Retry-After', String(ipLimit.retryAfterSeconds));
    res.status(429).json({
      error: `Too many verification attempts. Try again in ${ipLimit.retryAfterSeconds} seconds.`,
      retryAfterSeconds: ipLimit.retryAfterSeconds,
    });
    return;
  }

  const body = (req.body ?? {}) as { challengeToken?: string; code?: string };
  const challengeToken = typeof body.challengeToken === 'string' ? body.challengeToken.trim() : '';
  const cleanCode = typeof body.code === 'string' ? body.code.replace(/\s+/g, '') : '';

  if (!challengeToken) {
    verify2faRateLimiter.recordFailure('__ip__', clientIp);
    res.status(401).json({ error: 'Verification challenge is missing. Please restart sign-in.' });
    return;
  }

  const challenge = pendingLoginChallenges.beginAttempt(challengeToken);
  if (!challenge) {
    verify2faRateLimiter.recordFailure('__ip__', clientIp);
    res.status(401).json({ error: 'Verification session expired or is already in use. Please restart sign-in.' });
    return;
  }

  if (challenge.ip && clientIp && challenge.ip !== clientIp) {
    pendingLoginChallenges.delete(challengeToken);
    verify2faRateLimiter.recordFailure(challenge.email || '__ip__', clientIp);
    governanceStore.recordSecurityAlert({
      type: 'two_factor_failure',
      severity: 'high',
      message: `2FA challenge rejected due to IP mismatch for ${challenge.email}.`,
      actorUserId: challenge.userId,
      actorEmail: challenge.email,
      ip: clientIp,
      path: req.path,
      method: req.method,
    });
    res.status(401).json({ error: 'Verification session is no longer valid. Please restart sign-in.' });
    return;
  }

  try {
    const user = state.workspaceSettings.users.find((u) => u.id === challenge.userId);
    if (!user || !user.enabled || user.status === 'Disabled' || user.status === 'Suspended') {
      pendingLoginChallenges.delete(challengeToken);
      verify2faRateLimiter.recordFailure(challenge.email || '__ip__', clientIp);
      res.status(401).json({ error: 'Unable to complete sign-in.' });
      return;
    }
    if (!user.twoFactorEnabled) {
      pendingLoginChallenges.delete(challengeToken);
      res.status(401).json({ error: 'Two-factor authentication state changed. Please restart sign-in.' });
      return;
    }

    if (!/^\d{6}$/.test(cleanCode)) {
      const failState = pendingLoginChallenges.recordFailedAttempt(challengeToken);
      res.status(failState.lockedOut ? 401 : 400).json({
        error: failState.lockedOut
          ? 'Too many invalid codes. Please restart sign-in.'
          : 'Enter a valid 6-digit verification code.',
      });
      return;
    }

    const secretResult = readDecryptedTotpSecret(state.userTwoFactorSecrets?.[user.id]);
    if (!secretResult.ok) {
      pendingLoginChallenges.delete(challengeToken);
      governanceStore.recordSecurityAlert({
        type: 'two_factor_failure',
        severity: 'high',
        message: `2FA verification blocked for ${user.email}: stored secret is ${secretResult.reason}.`,
        actorUserId: user.id,
        actorEmail: user.email,
        actorName: formatUserDisplayName(user),
        ip: getRequestIp(req),
        path: req.path,
        method: req.method,
      });
      res.status(403).json({
        error: 'Unable to verify authenticator secret. Contact your administrator.',
      });
      return;
    }

    const matchedCounter = verifyTotpCodeWithCounter(secretResult.secret, cleanCode, 1);
    if (matchedCounter === null) {
      verify2faRateLimiter.recordFailure(user.email, clientIp);
      const failState = pendingLoginChallenges.recordFailedAttempt(challengeToken);
      governanceStore.recordSecurityAlert({
        type: 'two_factor_failure',
        severity: failState.lockedOut ? 'high' : 'medium',
        message: `Invalid TOTP code supplied for ${user.email}${failState.lockedOut ? ' (challenge locked out).' : '.'}`,
        actorUserId: user.id,
        actorEmail: user.email,
        actorName: formatUserDisplayName(user),
        ip: getRequestIp(req),
        path: req.path,
        method: req.method,
      });
      res.status(401).json({
        error: failState.lockedOut
          ? 'Too many invalid verification codes. Please restart sign-in.'
          : 'Invalid or expired verification code. Please try again.',
      });
      return;
    }

    // Atomic disk-persisted replay check: strictly serializes concurrent requests
    // for the same user so the same TOTP counter can never be accepted twice.
    const claim = await twoFactorReplayGuard.claimCounterAtomic(user.id, matchedCounter);
    if (!claim.accepted) {
      const failState = pendingLoginChallenges.recordFailedAttempt(challengeToken);
      governanceStore.recordSecurityAlert({
        type: 'two_factor_failure',
        severity: 'high',
        message: `Replayed TOTP code rejected for ${user.email}.`,
        actorUserId: user.id,
        actorEmail: user.email,
        actorName: formatUserDisplayName(user),
        ip: getRequestIp(req),
        path: req.path,
        method: req.method,
      });
      res.status(401).json({
        error: failState.lockedOut
          ? 'Too many invalid verification codes. Please restart sign-in.'
          : 'This verification code was already used. Wait for the next 6-digit code and try again.',
      });
      return;
    }

    pendingLoginChallenges.endAttempt(challengeToken, true);
    const authUser = toAuthSessionUser(user);
    const { token } = sessionStore.createSession(authUser, {
      replaceToken: getSessionTokenFromRequest(req),
    });
    setSessionCookie(req, res, token);
    res.json({ authenticated: true, user: authUser });
  } catch (err) {
    pendingLoginChallenges.endAttempt(challengeToken, false);
    console.error('[Auth 2FA] Unexpected verification error:', err instanceof Error ? err.message : 'Unknown error');
    res.status(500).json({ error: 'Unable to complete two-factor verification. Please try again.' });
  }
});

app.post('/api/auth/logout', (req: Request, res: Response) => {
  if (!verifyCsrfProtection(req)) {
    res.status(403).json({ error: 'Cross-origin logout request rejected.' });
    return;
  }
  const token = getSessionTokenFromRequest(req);
  if (token) {
    sessionStore.revokeSession(token);
  }
  clearSessionCookie(req, res);
  res.status(204).send();
});

// Console authentication, CSRF, and RBAC enforcement middleware
app.use((req: Request, res: Response, next) => {
  if (!isConsoleProtectedPath(req)) {
    next();
    return;
  }

  if (!verifyCsrfProtection(req)) {
    res.status(403).json({ error: 'Request rejected by cross-origin protection.' });
    return;
  }

  const isRestrictedDownload =
    req.path === '/api/gmail-sync/extension.zip' ||
    req.path === '/api/gmail-sync/apps-script' ||
    req.path === '/api/integrations/wordpress/download';
  if (isRestrictedDownload) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
  }

  const resolved = resolveRequestAuth(req);
  if (!resolved) {
    if (isRestrictedDownload) {
      governanceStore.recordSecurityAlert({
        type: 'unauthorized_download_access',
        severity: 'high',
        message: `Unauthenticated download attempt blocked for ${req.method} ${req.path}.`,
        ip: getRequestIp(req),
        path: req.path,
        method: req.method,
      });
    }
    governanceStore.recordApiAuthFailure({
      statusCode: 401,
      ip: getRequestIp(req),
      path: req.path,
      method: req.method,
    });
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }

  (req as AuthenticatedRequest).authUser = resolved.user;
  (req as AuthenticatedRequest).authToken = resolved.token;

  if (isAdminOnlyConsoleRequest(req) && !isAdminRole(resolved.user.role)) {
    governanceStore.recordSecurityAlert({
      type: isRestrictedDownload ? 'unauthorized_download_access' : 'unauthorized_admin_access',
      severity: 'high',
      message: `${resolved.user.name} (${resolved.user.email}) attempted unauthorized access to Admin-only endpoint ${req.method} ${req.path}.`,
      actorUserId: resolved.user.id,
      actorEmail: resolved.user.email,
      actorName: resolved.user.name,
      ip: getRequestIp(req),
      path: req.path,
      method: req.method,
    });
    governanceStore.recordApiAuthFailure({
      statusCode: 403,
      actorUserId: resolved.user.id,
      actorEmail: resolved.user.email,
      actorName: resolved.user.name,
      ip: getRequestIp(req),
      path: req.path,
      method: req.method,
    });
    res.status(403).json({ error: 'Admin permission is required for this action.' });
    return;
  }

  next();
});

// Overview summary endpoint
app.get('/api/overview', (req: Request, res: Response) => {
  const user = getCallerUser(req);
  const role = getCallerRole(req);
  const isAdmin = isAdminRole(role);
  const salesSheet = state.pipelineSheets.sales;
  const visibleSalesSheet =
    salesSheet && user && canAccessPipeline(salesSheet, user) ? salesSheet : undefined;
  const metrics = computeSalesOverviewMetricsForRole(visibleSalesSheet, role);

  const summary: OverviewSummary = {
    totalAccounts: isAdmin ? state.accounts.length : 0,
    activeAccounts: isAdmin ? state.accounts.filter((a) => a.status === 'Active').length : 0,
    openPipelineValue: metrics.openPipelineValue,
    openPipelineCount: metrics.openPipelineCount,
    closedWonValue: metrics.closedWonValue,
    closedWonCount: metrics.closedWonCount,
    totalScripts: isAdmin ? state.scripts.length : 0,
    readyScripts: isAdmin ? state.scripts.filter((s) => s.status === 'Ready').length : 0,
    failedScripts: isAdmin ? state.scripts.filter((s) => s.status === 'Failed').length : 0,
    stageBreakdown: metrics.stageBreakdown,
    recentActivity: isAdmin ? state.activity : [],
  };

  res.json(summary);
});

// Accounts List endpoints
app.get('/api/accounts', (_req: Request, res: Response) => {
  res.json(state.accounts);
});

app.post('/api/accounts', (req: Request, res: Response) => {
  const { name, owner, tier, region, seats, status } = req.body as Partial<ManagedAccount>;
  if (!name?.trim() || !owner?.trim() || !region?.trim()) {
    res.status(400).json({ error: 'Account name, owner, and region are required.' });
    return;
  }

  const parsedSeats = Math.max(1, Number(seats ?? 10));
  if (Number.isNaN(parsedSeats)) {
    res.status(400).json({ error: 'Seats must be a valid number.' });
    return;
  }

  const validTiers: Array<ManagedAccount['tier']> = ['Enterprise', 'Growth', 'Standard'];
  const nextTier: ManagedAccount['tier'] =
    tier && validTiers.includes(tier) ? tier : 'Growth';

  const validStatuses: AccountStatus[] = ['Active', 'Onboarding', 'Paused'];
  const nextStatus: AccountStatus =
    status && validStatuses.includes(status) ? status : 'Onboarding';

  const nextCode = `ACC-${406 + state.accounts.length}`;

  const newAccount: ManagedAccount = {
    id: `acc_${Date.now().toString(36)}`,
    accountCode: nextCode,
    name: name.trim(),
    owner: owner.trim(),
    tier: nextTier,
    region: region.trim(),
    seats: parsedSeats,
    status: nextStatus,
    updatedAt: formatToday(),
  };

  state.accounts = [newAccount, ...state.accounts];
  recordActivity(
    'Added managed account',
    `${newAccount.accountCode} · ${newAccount.name}`,
    'Accounts List'
  );
  saveState(state);
  res.status(201).json(newAccount);
});

app.patch('/api/accounts/:id', (req: Request, res: Response) => {
  const { id } = req.params;
  const account = state.accounts.find((a) => a.id === id);
  if (!account) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }

  const { status } = req.body as Partial<ManagedAccount>;
  const validStatuses: AccountStatus[] = ['Active', 'Onboarding', 'Paused'];
  if (!status || !validStatuses.includes(status)) {
    res.status(400).json({ error: 'Valid account status is required.' });
    return;
  }

  account.status = status;
  account.updatedAt = formatToday();
  recordActivity(`Set account status to ${status}`, account.name, 'Accounts List');
  saveState(state);
  res.json(account);
});

app.delete('/api/accounts/:id', (req: Request, res: Response) => {
  const { id } = req.params;
  const existing = state.accounts.find((a) => a.id === id);
  if (!existing) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }
  state.accounts = state.accounts.filter((a) => a.id !== id);
  recordActivity('Removed account', existing.name, 'Accounts List');
  saveState(state);
  res.status(204).send();
});

function computeSheetCurrencyTotal(sheet: PipelineSheet): number | undefined {
  const currencyCols = sheet.columns.filter((col) => col.type === 'currency');
  if (currencyCols.length === 0) return undefined;
  let total = 0;
  for (const row of sheet.rows) {
    for (const col of currencyCols) {
      const raw = row.cells[col.id];
      if (!raw) continue;
      const cleaned = Number(String(raw).replace(/[^0-9.-]/g, ''));
      if (Number.isFinite(cleaned)) {
        total += cleaned;
      }
    }
  }
  return total;
}

function buildPipelineSummaries(): PipelineSheetSummary[] {
  return state.pipelineOrder
    .map((id) => state.pipelineSheets[id])
    .filter((sheet): sheet is PipelineSheet => Boolean(sheet))
    .map((sheet) => {
      const effectiveTag = sheet.tag || DEFAULT_PIPELINE_TAGS[sheet.id];
      const totalValue = computeSheetCurrencyTotal(sheet);
      return {
        id: sheet.id,
        name: sheet.name,
        description: sheet.description,
        ...(sheet.color ? { color: sheet.color } : {}),
        ...(sheet.icon ? { icon: sheet.icon } : {}),
        ...(effectiveTag ? { tag: effectiveTag } : {}),
        ...(sheet.tags?.length ? { tags: sheet.tags } : {}),
        pinned: Boolean(sheet.pinned),
        ...(totalValue !== undefined ? { totalValue } : {}),
        rowCount: sheet.rows.length,
        columnCount: sheet.columns.length,
        version: sheet.version ?? 1,
        ...(sheet.updatedAt ? { updatedAt: sheet.updatedAt } : {}),
      };
    });
}

function normalizeTabNameForMatch(name: string): string {
  return name.replace(/[\\/?*[\]:]/g, '').trim().slice(0, 31).toLowerCase();
}

function buildPipelineSummariesForUser(user: AuthSessionUser): PipelineSheetSummary[] {
  const role = user.role;
  return state.pipelineOrder
    .map((id) => state.pipelineSheets[id])
    .filter((sheet): sheet is PipelineSheet => Boolean(sheet) && canAccessPipeline(sheet, user))
    .map((sheet) => {
      const effectiveTag = sheet.tag || DEFAULT_PIPELINE_TAGS[sheet.id];
      const hiddenIds = getHiddenColumnIdSet(sheet, role);
      const totalValue = computeCurrencyTotalForRole(sheet, role);
      const summary: PipelineSheetSummary = {
        id: sheet.id,
        name: sheet.name,
        description: sheet.description,
        ...(sheet.color ? { color: sheet.color } : {}),
        ...(sheet.icon ? { icon: sheet.icon } : {}),
        ...(effectiveTag ? { tag: effectiveTag } : {}),
        ...(sheet.tags?.length ? { tags: sheet.tags } : {}),
        pinned: Boolean(sheet.pinned),
        ...(totalValue !== undefined ? { totalValue } : {}),
        rowCount: sheet.rows.length,
        columnCount: sheet.columns.length - hiddenIds.size,
        version: sheet.version ?? 1,
        ...(sheet.updatedAt ? { updatedAt: sheet.updatedAt } : {}),
        ...(sheet.createdAt ? { createdAt: sheet.createdAt } : {}),
        ...(sheet.createdByUserId ? { createdByUserId: sheet.createdByUserId } : {}),
        ...(sheet.createdByName ? { createdByName: sheet.createdByName } : {}),
        assignedUserIds: sheet.assignedUserIds ?? [],
        accessLevel: normalizePipelineAccessLevel(sheet.accessLevel),
      };
      return enrichPipelineMetadata(summary, role);
    });
}

// Pipeline Spreadsheet Endpoints
app.get('/api/pipeline/sheets', (req: Request, res: Response) => {
  const user = getCallerUser(req);
  if (!user) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  res.json(buildPipelineSummariesForUser(user));
});

app.get('/api/pipeline/export', (req: Request, res: Response) => {
  const user = getCallerUser(req);
  if (!user) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const role = user.role;
  const sheets = state.pipelineOrder
    .map((id) => state.pipelineSheets[id])
    .filter((sheet): sheet is PipelineSheet => Boolean(sheet) && canAccessPipeline(sheet, user))
    .map((sheet) => {
      const safe = sanitizeSheetForRole(sheet, role);
      const effectiveTag = safe.tag || DEFAULT_PIPELINE_TAGS[safe.id];
      return enrichPipelineMetadata(
        {
          ...safe,
          ...(effectiveTag ? { tag: effectiveTag } : {}),
        },
        role
      );
    });
  res.json({ sheets });
});

// Gmail Serverless Sync v2.1.1 — Encrypted Account Store, Strict RBAC & Downloads
function assertGmailOperatorRole(req: Request, res: Response): AppRole | null {
  const role = getCallerRole(req);
  if (!canEditPipelineRole(role)) {
    res.status(403).json({
      error: 'Viewer role has read-only access and cannot verify, push, or pull Gmail sync data.',
    });
    return null;
  }
  return role;
}

function assertAccountAssignedOrAdmin(req: Request, res: Response, accountId: string): boolean {
  const user = getCallerUser(req);
  if (!user) {
    res.status(401).json({ error: 'Authentication required.' });
    return false;
  }
  if (isAdminRole(user.role)) return true;
  if (gmailAccountStore.isUserAssigned(accountId, user.id)) return true;
  governanceStore.recordSecurityAlert({
    type: 'unauthorized_account_access',
    severity: 'high',
    message: `${user.name} (${user.email}) attempted to use unassigned Gmail account "${accountId}".`,
    actorUserId: user.id,
    actorEmail: user.email,
    actorName: user.name,
    ip: getRequestIp(req),
    path: req.path,
    method: req.method,
    targetId: accountId,
  });
  governanceStore.recordApiAuthFailure({
    statusCode: 403,
    actorUserId: user.id,
    actorEmail: user.email,
    actorName: user.name,
    ip: getRequestIp(req),
    path: req.path,
    method: req.method,
  });
  res.status(403).json({ error: 'You do not have access to this Gmail account.' });
  return false;
}

function resolveGmailTargetCredentials(
  input: {
    accountId?: string;
    url?: string;
    token?: string;
    email?: string;
  },
  caller?: AuthSessionUser | null
): {
  accountId?: string;
  email?: string;
  url: string;
  token: string;
} {
  if (typeof input.accountId === 'string' && input.accountId.trim()) {
    const cleanId = input.accountId.trim();
    const resolved = gmailAccountStore.getWithSecret(cleanId);
    if (!resolved) {
      throw new Error('Selected Gmail account was not found.');
    }
    if (!resolved.account.enabled) {
      throw new Error(`Account "${resolved.account.email}" is currently disabled.`);
    }
    return {
      accountId: resolved.account.id,
      email: resolved.account.email,
      url: resolved.account.url,
      token: resolved.token,
    };
  }
  // Only Admin users may supply ad-hoc raw Web App URLs or tokens
  if (caller && !isAdminRole(caller.role)) {
    throw new Error('Employees must select an assigned Gmail account.');
  }
  return {
    email: typeof input.email === 'string' ? input.email.trim() : undefined,
    url: String(input.url ?? ''),
    token: String(input.token ?? ''),
  };
}

app.get('/api/gmail-sync/apps-script', (_req: Request, res: Response) => {
  const scriptPath = path.resolve(__dirname, 'integrations/gmail-apps-script/Code.gs');
  if (!fs.existsSync(scriptPath)) {
    res.status(404).json({ error: 'Apps Script template not found.' });
    return;
  }
  const code = fs.readFileSync(scriptPath);
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Length', String(code.length));
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', 'attachment; filename="Code.gs"');
  res.end(code);
});

app.get('/api/gmail-sync/extension.zip', async (_req: Request, res: Response) => {
  try {
    const extDir = path.resolve(__dirname, 'integrations/gmail-chrome-extension');
    if (!fs.existsSync(extDir)) {
      res.status(404).json({ error: 'Chrome Extension folder not found.' });
      return;
    }
    const zipBuffer = await buildWindowsCompatibleZipBuffer(extDir, 'ledgerops-gmail-extension');
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Length', String(zipBuffer.length));
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'attachment; filename="ledgerops-gmail-extension.zip"');
    res.end(zipBuffer);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to build extension zip.' });
  }
});

// Encrypted account management endpoints
// Admins receive full metadata (masked tokens); employees receive ONLY assigned Account Name & Email + safe quota info.
app.get('/api/gmail-sync/accounts', (req: Request, res: Response) => {
  const user = getCallerUser(req);
  if (!user) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (!isAdminRole(user.role)) {
    res.json({
      ok: true,
      restricted: true,
      encryptionKeyConfigured: true,
      accounts: gmailAccountStore.listForEmployee(user.id),
    });
    return;
  }
  res.json({
    ok: true,
    restricted: false,
    encryptionKeyConfigured: isEncryptionKeyConfigured(),
    accounts: gmailAccountStore.list(),
  });
});

app.post('/api/gmail-sync/accounts', (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as {
      id?: string;
      name?: string;
      email?: string;
      url?: string;
      token?: string;
      group?: string;
      profile?: string;
      accountType?: GmailAccountType;
      dailyLimit?: number;
      assignedUserIds?: string[];
      enabled?: boolean;
      sheetUrl?: string;
      sheetName?: string;
      allowOverwrite?: boolean;
    };
    const result = gmailAccountStore.createOrUpdate({
      id: body.id,
      name: body.name,
      email: String(body.email ?? ''),
      url: String(body.url ?? ''),
      token: body.token,
      group: body.group,
      profile: body.profile,
      accountType: body.accountType,
      dailyLimit: body.dailyLimit,
      assignedUserIds: body.assignedUserIds,
      enabled: body.enabled,
      sheetUrl: body.sheetUrl,
      sheetName: body.sheetName,
      allowOverwrite: body.allowOverwrite,
    });
    emitNotificationFromReq(req, {
      event: result.created ? 'account_added' : 'account_modified',
      title: result.created ? 'Gmail account added' : 'Gmail account updated',
      message: `${result.record.name} (${result.record.email}) was ${result.created ? 'added' : 'updated'} (cap: ${result.record.dailyLimit}/day).`,
      severity: 'info',
      targetType: 'account',
      targetId: result.record.id,
      targetName: result.record.email,
    });
    res.status(result.created ? 201 : 200).json({
      ok: true,
      created: result.created,
      encryptionKeyConfigured: isEncryptionKeyConfigured(),
      account: result.record,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? redactSensitiveText(err.message) : 'Failed to save account.' });
  }
});

app.post('/api/gmail-sync/accounts/bulk-quota', (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as {
      ids?: string[];
      accountType?: GmailAccountType;
      dailyLimit?: number;
    };
    if (!Array.isArray(body.ids) || body.ids.length === 0) {
      res.status(400).json({ error: 'Select at least one account.' });
      return;
    }
    const updated = gmailAccountStore.bulkUpdateQuota({
      ids: body.ids,
      accountType: body.accountType,
      dailyLimit: body.dailyLimit,
    });
    emitNotificationFromReq(req, {
      event: 'config_changed',
      title: 'Account quotas updated',
      message: `Updated daily quota settings on ${updated.length} account(s)${body.dailyLimit ? ` to ${Math.floor(body.dailyLimit)}/day` : ''}.`,
      severity: 'info',
      targetType: 'config',
    });
    res.json({ ok: true, updatedCount: updated.length, accounts: updated });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? redactSensitiveText(err.message) : 'Bulk quota update failed.' });
  }
});

app.patch('/api/gmail-sync/accounts/:id', (req: Request, res: Response) => {
  try {
    const id = String(req.params.id ?? '').trim();
    const body = (req.body ?? {}) as {
      name?: string;
      email?: string;
      url?: string;
      token?: string;
      group?: string;
      profile?: string;
      accountType?: GmailAccountType;
      dailyLimit?: number;
      assignedUserIds?: string[];
      enabled?: boolean;
      sheetUrl?: string;
      sheetName?: string;
    };
    const updated = gmailAccountStore.updateMeta(id, body);
    emitNotificationFromReq(req, {
      event: 'account_modified',
      title: 'Gmail account updated',
      message: `Updated configuration for ${updated.name} (${updated.email}).`,
      severity: 'info',
      targetType: 'account',
      targetId: updated.id,
      targetName: updated.email,
    });
    res.json({ ok: true, account: updated });
  } catch (err) {
    const msg = err instanceof Error ? redactSensitiveText(err.message) : 'Failed to update account.';
    res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
  }
});

app.delete('/api/gmail-sync/accounts/:id', (req: Request, res: Response) => {
  const id = String(req.params.id ?? '').trim();
  const removed = gmailAccountStore.remove(id);
  if (!removed) {
    res.status(404).json({ error: 'Gmail account not found.' });
    return;
  }
  emitNotificationFromReq(req, {
    event: 'account_modified',
    title: 'Gmail account removed',
    message: `Removed Gmail account record (${id}).`,
    severity: 'warning',
    targetType: 'account',
    targetId: id,
  });
  res.json({ ok: true, removedId: id });
});

app.post('/api/gmail-sync/accounts/import', (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as {
      accounts?: unknown[];
      mode?: 'skip' | 'overwrite' | 'merge';
    };
    if (!Array.isArray(body.accounts) || body.accounts.length === 0) {
      res.status(400).json({ error: 'Provide a non-empty accounts array to import.' });
      return;
    }
    if (body.accounts.length > 500) {
      res.status(400).json({ error: 'Import limit is 500 accounts per request.' });
      return;
    }
    const mode =
      body.mode === 'overwrite' || body.mode === 'merge' ? body.mode : 'skip';
    const summary = gmailAccountStore.importAccounts(body.accounts, mode);
    res.json({
      ok: true,
      encryptionKeyConfigured: isEncryptionKeyConfigured(),
      ...summary,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? redactSensitiveText(err.message) : 'Import failed.' });
  }
});

app.get('/api/gmail-sync/accounts/export-bundle', (req: Request, res: Response) => {
  try {
    const idsParam = typeof req.query.ids === 'string' ? req.query.ids.trim() : '';
    const ids = idsParam
      ? idsParam
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;
    const bundle = gmailAccountStore.exportSyncBundle(ids);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'attachment; filename="ledgerops-gmail-sync-bundle.json"');
    res.json(bundle);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? redactSensitiveText(err.message) : 'Export failed.' });
  }
});

app.post('/api/gmail-sync/accounts/:id/verify', async (req: Request, res: Response) => {
  if (!assertGmailOperatorRole(req, res)) return;
  const id = String(req.params.id ?? '').trim();
  if (!assertAccountAssignedOrAdmin(req, res, id)) return;
  let secretToken: string | undefined;
  try {
    const resolved = gmailAccountStore.getWithSecret(id);
    if (!resolved) {
      res.status(404).json({ error: 'Gmail account not found.' });
      return;
    }
    secretToken = resolved.token;
    if (!resolved.account.enabled) {
      res.status(400).json({ error: 'Enable this account before verifying its connection.' });
      return;
    }
    const result = await callAppsScriptEndpoint(
      resolved.account.url,
      resolved.token,
      'ping',
      {},
      { expectedEmail: resolved.account.email }
    );
    const updated = await gmailAccountStore.recordVerificationSuccessAtomic(id, {
      verifiedEmail: typeof result.email === 'string' ? result.email : resolved.account.email,
      remainingQuota:
        typeof result.remainingQuota === 'number' ? result.remainingQuota : null,
      activeTriggers:
        typeof result.activeTriggers === 'number' ? result.activeTriggers : null,
      sheetUrl: typeof result.sheetUrl === 'string' ? result.sheetUrl : undefined,
      sheetName: typeof result.sheetName === 'string' ? result.sheetName : undefined,
      scriptVersion: typeof result.version === 'string' ? result.version : undefined,
    });
    const caller = getCallerUser(req);
    const safeAccount =
      caller && !isAdminRole(caller.role)
        ? gmailAccountStore.getEmployeeSafe(id)
        : updated;
    res.json({
      ok: true,
      account: safeAccount,
      ping: {
        ok: true,
        email: result.email,
        remainingQuota: result.remainingQuota,
        version: result.version,
        ...(caller && isAdminRole(caller.role) ? result : {}),
      },
    });
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code || '') : '';
    const classified = classifyAppsScriptError(err, { token: secretToken, rawCode: code });
    const updated = gmailAccountStore.recordVerificationFailure(id, {
      status: classified.status,
      error: classified.message,
    });
    emitNotificationFromReq(req, {
      event: 'sending_error',
      title: 'Gmail account verification failed',
      message: `${classified.status}: ${classified.message}`,
      severity: 'warning',
      targetType: 'account',
      targetId: id,
    });
    res.status(400).json({
      ok: false,
      code: classified.code,
      status: classified.status,
      error: classified.message,
      account: isAdminRole(getCallerRole(req)) ? updated : gmailAccountStore.getEmployeeSafe(id),
    });
  }
});

app.post('/api/gmail-sync/test', async (req: Request, res: Response) => {
  if (!assertGmailOperatorRole(req, res)) return;
  const caller = getCallerUser(req);
  let secretToken: string | undefined;
  try {
    const body = (req.body ?? {}) as {
      accountId?: string;
      url?: string;
      token?: string;
      expectedEmail?: string;
    };
    if (body.accountId && !assertAccountAssignedOrAdmin(req, res, String(body.accountId).trim())) return;
    const creds = resolveGmailTargetCredentials(body, caller);
    secretToken = creds.token;
    const expectedEmail = body.expectedEmail || creds.email;
    const result = await callAppsScriptEndpoint(
      creds.url,
      creds.token,
      'ping',
      {},
      expectedEmail ? { expectedEmail } : undefined
    );
    if (creds.accountId) {
      await gmailAccountStore.recordVerificationSuccessAtomic(creds.accountId, {
        verifiedEmail: typeof result.email === 'string' ? result.email : creds.email,
        remainingQuota: typeof result.remainingQuota === 'number' ? result.remainingQuota : null,
        activeTriggers: typeof result.activeTriggers === 'number' ? result.activeTriggers : null,
        sheetUrl: typeof result.sheetUrl === 'string' ? result.sheetUrl : undefined,
        sheetName: typeof result.sheetName === 'string' ? result.sheetName : undefined,
        scriptVersion: typeof result.version === 'string' ? result.version : undefined,
      });
    }
    res.json(
      caller && !isAdminRole(caller.role)
        ? { ok: true, email: result.email, remainingQuota: result.remainingQuota, version: result.version }
        : result
    );
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code || '') : '';
    const classified = classifyAppsScriptError(err, { token: secretToken, rawCode: code });
    res.status(400).json({ ok: false, code: classified.code, status: classified.status, error: classified.message });
  }
});

function serializeSheetForGmail(
  sheet: PipelineSheet,
  role: ReturnType<typeof getCallerRole>
): { safe: PipelineSheet; headers: string[]; rows: Array<{ id: string; cells: Record<string, string> }> } {
  const safe = sanitizeSheetForRole(sheet, role);
  const headers = safe.columns.map((c) => c.label.trim() || c.id);
  const rows = safe.rows.map((row) => {
    const cells: Record<string, string> = {};
    safe.columns.forEach((col, idx) => {
      cells[headers[idx]] = row.cells[col.id] ?? '';
    });
    return { id: row.id, cells };
  });
  return { safe, headers, rows };
}

app.post('/api/gmail-sync/push', async (req: Request, res: Response) => {
  const role = assertGmailOperatorRole(req, res);
  if (!role) return;
  const caller = getCallerUser(req);
  let secretToken: string | undefined;
  try {
    const body = (req.body ?? {}) as {
      accountId?: string;
      url?: string;
      token?: string;
      sheetId?: string;
      mode?: 'replace' | 'append';
      clientRequestId?: string;
    };
    if (body.accountId && !assertAccountAssignedOrAdmin(req, res, String(body.accountId).trim())) return;
    const creds = resolveGmailTargetCredentials(body, caller);
    secretToken = creds.token;
    const id = String(body.sheetId ?? '').trim();
    const sheet = state.pipelineSheets[id];
    if (!sheet) {
      res.status(404).json({ error: 'Pipeline sheet not found.' });
      return;
    }
    if (!assertPipelineAccess(req, res, sheet, 'push to Gmail')) return;
    const { safe, headers, rows } = serializeSheetForGmail(sheet, role);

    const result = await callAppsScriptEndpoint(
      creds.url,
      creds.token,
      'upsertPipeline',
      {
        pipelineId: safe.id,
        name: safe.name,
        description: safe.description || '',
        mode: body.mode === 'append' ? 'append' : 'replace',
        headers,
        rows,
      },
      {
        clientRequestId: body.clientRequestId,
        expectedEmail: creds.email,
      }
    );

    if (caller) {
      governanceStore.recordEmployeeActivity({
        userId: caller.id,
        userName: caller.name,
        userEmail: caller.email,
        action: 'Pushed pipeline to Gmail',
        target: `${safe.name} -> ${creds.email || 'account'}`,
        category: 'sync',
      });
    }

    const pushed = (result.pipeline ?? {}) as { id?: string; name?: string; rowCount?: number };
    const syncStats = (result.syncStats ?? {}) as {
      inserted?: number;
      updated?: number;
      skipped?: number;
      deleted?: number;
    };
    res.json({
      ok: true,
      pipelineId: pushed.id ?? safe.id,
      pipelineName: pushed.name ?? safe.name,
      rowCount: pushed.rowCount ?? rows.length,
      syncStats: {
        inserted: Number(syncStats.inserted ?? rows.length),
        updated: Number(syncStats.updated ?? 0),
        skipped: Number(syncStats.skipped ?? 0),
        deleted: Number(syncStats.deleted ?? 0),
      },
      ...(isAdminRole(role) && typeof result.sheetUrl === 'string' ? { sheetUrl: result.sheetUrl } : {}),
    });
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code || '') : '';
    const classified = classifyAppsScriptError(err, { token: secretToken, rawCode: code });
    emitNotificationFromReq(req, {
      event: 'sending_error',
      title: 'Pipeline push failed',
      message: classified.message,
      severity: 'warning',
      targetType: 'pipeline',
    });
    res.status(400).json({ ok: false, code: classified.code, error: classified.message });
  }
});

app.post('/api/gmail-sync/push-batch', async (req: Request, res: Response) => {
  const role = assertGmailOperatorRole(req, res);
  if (!role) return;
  const caller = getCallerUser(req);
  try {
    const body = (req.body ?? {}) as {
      accountIds?: string[];
      targets?: Array<{ email: string; url: string; token: string }>;
      sheetId?: string;
      sheetIds?: string[];
      mode?: 'replace' | 'append';
      distribution?: 'mirror' | 'split';
    };

    const resolvedTargets: Array<{
      accountId?: string;
      email: string;
      url: string;
      token: string;
    }> = [];

    if (Array.isArray(body.accountIds) && body.accountIds.length > 0) {
      for (const accId of body.accountIds) {
        const cleanId = String(accId || '').trim();
        if (!cleanId) continue;
        if (caller && !isAdminRole(caller.role) && !gmailAccountStore.isUserAssigned(cleanId, caller.id)) {
          governanceStore.recordSecurityAlert({
            type: 'unauthorized_account_access',
            severity: 'high',
            message: `${caller.name} (${caller.email}) attempted batch push to unassigned account "${cleanId}".`,
            actorUserId: caller.id,
            actorEmail: caller.email,
            actorName: caller.name,
            ip: getRequestIp(req),
            path: req.path,
            method: req.method,
            targetId: cleanId,
          });
          res.status(403).json({ error: 'One or more selected Gmail accounts are not assigned to you.' });
          return;
        }
        const found = gmailAccountStore.getWithSecret(cleanId);
        if (!found || !found.account.enabled) continue;
        resolvedTargets.push({
          accountId: found.account.id,
          email: found.account.email,
          url: found.account.url,
          token: found.token,
        });
      }
    } else if (Array.isArray(body.targets) && body.targets.length > 0) {
      if (!isAdminRole(role)) {
        res.status(403).json({ error: 'Employees must select assigned Gmail accounts.' });
        return;
      }
      for (const t of body.targets) {
        if (!t || typeof t.url !== 'string' || typeof t.token !== 'string') continue;
        resolvedTargets.push({
          email: String(t.email || '').trim(),
          url: t.url,
          token: t.token,
        });
      }
    }

    if (resolvedTargets.length === 0) {
      res.status(400).json({ error: 'Select at least one enabled Gmail account.' });
      return;
    }
    if (resolvedTargets.length > 200) {
      res.status(400).json({ error: 'Batch limit is 200 accounts per request.' });
      return;
    }

    const requestedSheetIds = Array.isArray(body.sheetIds) && body.sheetIds.length > 0
      ? Array.from(new Set(body.sheetIds.map((s) => String(s || '').trim()).filter(Boolean)))
      : body.sheetId
        ? [String(body.sheetId).trim()]
        : [];

    if (requestedSheetIds.length === 0) {
      res.status(400).json({ error: 'Select at least one pipeline sheet to push.' });
      return;
    }
    if (requestedSheetIds.length > 25) {
      res.status(400).json({ error: 'Batch limit is 25 pipeline sheets per push.' });
      return;
    }

    const sheetsToPush = requestedSheetIds
      .map((sid) => state.pipelineSheets[sid])
      .filter((s): s is PipelineSheet => Boolean(s));

    if (sheetsToPush.length === 0) {
      res.status(404).json({ error: 'Selected pipeline sheet(s) not found.' });
      return;
    }
    for (const s of sheetsToPush) {
      if (!assertPipelineAccess(req, res, s, 'batch-push to Gmail')) return;
    }

    const dist = body.distribution === 'split' ? 'split' : 'mirror';
    const syncMode = body.mode === 'append' ? 'append' : 'replace';

    const results: Array<{
      accountId?: string;
      email: string;
      pipelineId: string;
      pipelineName: string;
      ok: boolean;
      rowCount: number;
      inserted?: number;
      updated?: number;
      skipped?: number;
      deleted?: number;
      sheetUrl?: string;
      error?: string;
    }> = [];

    const jobs: Array<{
      targetIdx: number;
      target: (typeof resolvedTargets)[number];
      safe: PipelineSheet;
      headers: string[];
      slice: Array<{ id: string; cells: Record<string, string> }>;
    }> = [];

    for (const sheet of sheetsToPush) {
      const { safe, headers, rows } = serializeSheetForGmail(sheet, role);
      const buckets: Array<Array<{ id: string; cells: Record<string, string> }>> =
        resolvedTargets.map(() => []);
      if (dist === 'split') {
        rows.forEach((row, idx) => {
          buckets[idx % resolvedTargets.length].push(row);
        });
      } else {
        for (let i = 0; i < resolvedTargets.length; i += 1) {
          buckets[i] = rows;
        }
      }
      resolvedTargets.forEach((target, targetIdx) => {
        jobs.push({
          targetIdx,
          target,
          safe,
          headers,
          slice: buckets[targetIdx],
        });
      });
    }

    let cursor = 0;
    const concurrency = Math.min(5, jobs.length);
    const workers = Array.from({ length: concurrency }, async () => {
      while (cursor < jobs.length) {
        const job = jobs[cursor++];
        if (dist === 'split' && job.slice.length === 0) {
          results.push({
            accountId: job.target.accountId,
            email: job.target.email,
            pipelineId: job.safe.id,
            pipelineName: job.safe.name,
            ok: true,
            rowCount: 0,
            inserted: 0,
            updated: 0,
            skipped: 0,
            deleted: 0,
          });
          continue;
        }
        try {
          const upstream = await callAppsScriptEndpoint(
            job.target.url,
            job.target.token,
            'upsertPipeline',
            {
              pipelineId: job.safe.id,
              name: job.safe.name,
              description:
                dist === 'split'
                  ? `${job.safe.description || ''} (split batch ${job.targetIdx + 1}/${resolvedTargets.length})`.trim()
                  : job.safe.description || '',
              mode: syncMode,
              headers: job.headers,
              rows: job.slice,
            },
            { expectedEmail: job.target.email || undefined }
          );
          const syncStats = (upstream.syncStats ?? {}) as {
            inserted?: number;
            updated?: number;
            skipped?: number;
            deleted?: number;
          };
          if (job.target.accountId) {
            await gmailAccountStore.recordVerificationSuccessAtomic(job.target.accountId, {
              verifiedEmail: typeof upstream.email === 'string' ? upstream.email : job.target.email,
              sheetUrl: typeof upstream.sheetUrl === 'string' ? upstream.sheetUrl : undefined,
              scriptVersion: typeof upstream.version === 'string' ? upstream.version : undefined,
            });
          }
          results.push({
            accountId: job.target.accountId,
            email: job.target.email,
            pipelineId: job.safe.id,
            pipelineName: job.safe.name,
            ok: true,
            rowCount: job.slice.length,
            inserted: Number(syncStats.inserted ?? job.slice.length),
            updated: Number(syncStats.updated ?? 0),
            skipped: Number(syncStats.skipped ?? 0),
            deleted: Number(syncStats.deleted ?? 0),
            ...(isAdminRole(role) && typeof upstream.sheetUrl === 'string'
              ? { sheetUrl: upstream.sheetUrl }
              : {}),
          });
        } catch (err) {
          const code =
            err && typeof err === 'object' && 'code' in err
              ? String((err as { code?: unknown }).code || '')
              : '';
          const classified = classifyAppsScriptError(err, {
            token: job.target.token,
            rawCode: code,
          });
          if (job.target.accountId) {
            gmailAccountStore.recordVerificationFailure(job.target.accountId, {
              status: classified.status,
              error: classified.message,
            });
          }
          results.push({
            accountId: job.target.accountId,
            email: job.target.email,
            pipelineId: job.safe.id,
            pipelineName: job.safe.name,
            ok: false,
            rowCount: 0,
            error: classified.message,
          });
        }
      }
    });
    await Promise.all(workers);

    const failCount = results.filter((r) => !r.ok).length;
    if (failCount > 0) {
      emitNotificationFromReq(req, {
        event: 'sending_error',
        title: 'Batch push completed with errors',
        message: `${failCount} of ${results.length} push job(s) failed.`,
        severity: 'warning',
        targetType: 'pipeline',
      });
    }
    if (caller) {
      governanceStore.recordEmployeeActivity({
        userId: caller.id,
        userName: caller.name,
        userEmail: caller.email,
        action: 'Batch-pushed pipelines',
        target: `${sheetsToPush.length} pipeline(s) -> ${resolvedTargets.length} account(s)`,
        category: 'sync',
      });
    }

    const primary = sheetsToPush[0];
    res.json({
      ok: true,
      pipelineId: primary.id,
      pipelineName: primary.name,
      pipelineCount: sheetsToPush.length,
      distribution: dist,
      totalRows: sheetsToPush.reduce((acc, s) => acc + s.rows.length, 0),
      results,
    });
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: err instanceof Error ? redactSensitiveText(err.message) : 'Batch push failed.',
    });
  }
});

app.post('/api/gmail-sync/pull-results', async (req: Request, res: Response) => {
  if (!assertGmailOperatorRole(req, res)) return;
  const caller = getCallerUser(req);
  let secretToken: string | undefined;
  try {
    const body = (req.body ?? {}) as {
      accountId?: string;
      url?: string;
      token?: string;
      pipelineId?: string;
    };
    if (body.accountId && !assertAccountAssignedOrAdmin(req, res, String(body.accountId).trim())) return;
    const requestedPipelineId = String(body.pipelineId || '').trim();
    const isAdmin = Boolean(caller && isAdminRole(caller.role));
    if (requestedPipelineId) {
      const sheet = state.pipelineSheets[requestedPipelineId];
      if (!sheet) {
        if (!isAdmin) {
          governanceStore.recordSecurityAlert({
            type: 'unauthorized_pipeline_access',
            severity: 'medium',
            message: `${caller?.name || 'User'} (${caller?.email || 'unknown'}) attempted pull-results on unknown pipeline "${requestedPipelineId}".`,
            actorUserId: caller?.id,
            actorEmail: caller?.email,
            actorName: caller?.name,
            ip: getRequestIp(req),
            path: req.path,
            method: req.method,
            targetId: requestedPipelineId,
          });
          res.status(404).json({ error: 'Pipeline not found or not accessible.' });
          return;
        }
      } else if (!assertPipelineAccess(req, res, sheet, 'pull sync results from')) {
        return;
      }
    }
    const creds = resolveGmailTargetCredentials(body, caller);
    secretToken = creds.token;
    const result = await callAppsScriptEndpoint(
      creds.url,
      creds.token,
      'pullSyncResults',
      { pipelineId: requestedPipelineId },
      creds.email ? { expectedEmail: creds.email } : undefined
    );
    const rawRows = Array.isArray(result.results)
      ? (result.results as Array<Record<string, unknown>>)
      : [];
    if (creds.accountId) {
      await gmailAccountStore.recordVerificationSuccessAtomic(creds.accountId, {
        verifiedEmail: typeof result.email === 'string' ? result.email : creds.email,
        remainingQuota: typeof result.remainingQuota === 'number' ? result.remainingQuota : null,
        sheetUrl: typeof result.sheetUrl === 'string' ? result.sheetUrl : undefined,
        scriptVersion: typeof result.version === 'string' ? result.version : undefined,
      });
      // Sync campaign performance counts back to attributed employees (deduplicated monotonic max)
      const perCampaign = new Map<string, { sent: number; failed: number; replies: number }>();
      const seenResultKeys = new Set<string>();
      const flattenAddresses = (val: unknown): string[] => {
        if (typeof val === 'string' && val.trim()) return [val.trim()];
        if (Array.isArray(val)) {
          return val
            .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
            .map((v) => v.trim());
        }
        return [];
      };
      for (const r of rawRows) {
        const cid = String(r.campaignId || '').trim();
        if (!cid) continue;
        const dedupeId = String(r.messageId || r.id || r.rowId || r.recipientKey || '').trim();
        if (dedupeId) {
          const rowKey = `${cid}::${dedupeId}`;
          if (seenResultKeys.has(rowKey)) continue;
          seenResultKeys.add(rowKey);
        }
        const st = String(r.status || '').toUpperCase();
        const cur = perCampaign.get(cid) ?? { sent: 0, failed: 0, replies: 0 };
        const recipientCell = [
          ...flattenAddresses(r.to),
          ...flattenAddresses(r.email),
          ...flattenAddresses(r.recipient),
          ...flattenAddresses(r.cc),
          ...flattenAddresses(r.bcc),
        ].join(', ');
        const recipientCount = Math.max(1, recipientCell ? countEmailRecipients(recipientCell) : 1);
        if (st === 'SENT' || st === 'CONFIRMED_SENT') cur.sent += recipientCount;
        else if (st === 'FAILED') cur.failed += recipientCount;
        if (r.replied === true || st === 'REPLIED' || String(r.reconcileStatus || '').toUpperCase() === 'REPLIED') {
          cur.replies += 1;
        }
        perCampaign.set(cid, cur);
      }
      for (const [cid, counts] of perCampaign.entries()) {
        governanceStore.syncCampaignMetrics({
          accountId: creds.accountId,
          campaignId: cid,
          sentCount: counts.sent,
          failedCount: counts.failed,
          replyCount: counts.replies,
        });
        await gmailAccountStore.reconcileCampaignQuota(creds.accountId, cid, counts.sent);
      }
    }
    if (caller && !isAdmin) {
      const filteredRows = rawRows.filter((r) => {
        const cid = String(r.campaignId || '').trim();
        if (creds.accountId && cid) {
          const attr = governanceStore.getAttribution(creds.accountId, cid);
          if (attr && attr.userId === caller.id) return true;
        }
        const pid = String(r.pipelineId || '').trim();
        const sheet = pid ? state.pipelineSheets[pid] : undefined;
        return sheet ? canAccessPipeline(sheet, caller) : false;
      });
      res.json({
        ...result,
        results: filteredRows,
        sheetUrl: undefined,
      });
      return;
    }
    res.json(result);
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code || '') : '';
    const classified = classifyAppsScriptError(err, { token: secretToken, rawCode: code });
    res.status(400).json({ ok: false, code: classified.code, error: classified.message });
  }
});

// Server-side campaign proxy routes so employees NEVER see Web App URLs or secret tokens
app.post('/api/gmail-sync/campaigns/schedule', async (req: Request, res: Response) => {
  const role = assertGmailOperatorRole(req, res);
  if (!role) return;
  const caller = getCallerUser(req);
  if (!caller) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  let secretToken: string | undefined;
  try {
    const body = (req.body ?? {}) as {
      accountId?: string;
      pipelineId?: string;
      campaignName?: string;
      emailColumn?: string;
      subjectTemplate?: string;
      bodyTemplate?: string;
      isHtml?: boolean;
      senderName?: string;
      replyTo?: string;
      delaySeconds?: number;
      maxEmails?: number;
      startAt?: string;
      skipAlreadySent?: boolean;
      clientRequestId?: string;
    };
    const accountId = String(body.accountId || '').trim();
    const pipelineId = String(body.pipelineId || '').trim();
    if (!accountId) {
      res.status(400).json({ error: 'Select a Gmail account.' });
      return;
    }
    if (!assertAccountAssignedOrAdmin(req, res, accountId)) return;
    const sheet = state.pipelineSheets[pipelineId];
    if (!sheet) {
      res.status(404).json({ error: 'Pipeline not found.' });
      return;
    }
    if (!assertPipelineAccess(req, res, sheet, 'launch a campaign from')) return;

    const accPublic = gmailAccountStore.getPublic(accountId);
    const resolved = gmailAccountStore.getWithSecret(accountId);
    if (!accPublic || !resolved || !resolved.account.enabled) {
      res.status(400).json({ error: 'Selected Gmail account is disabled or unavailable.' });
      return;
    }
    secretToken = resolved.token;

    const { safe, rows } = serializeSheetForGmail(sheet, role);
    if (rows.length === 0) {
      res.status(400).json({ error: 'This pipeline has no recipient rows yet.' });
      return;
    }

    const emailCol =
      String(body.emailColumn || '').trim() ||
      safe.columns.find((c) => c.type === 'email')?.label ||
      safe.columns.find((c) => /email/i.test(c.label))?.label ||
      safe.columns[0]?.label ||
      'Email';

    const requestedMax = Math.max(1, Math.min(5000, Math.floor(Number(body.maxEmails) || 50)));
    const ccCol = safe.columns.find((c) => /^cc$/i.test(c.label.trim()))?.label;
    const bccCol = safe.columns.find((c) => /^bcc$/i.test(c.label.trim()))?.label;
    const estimatedRecipients = rows.slice(0, requestedMax).reduce((sum, r) => {
      const combined = [
        r.cells?.[emailCol] ?? '',
        ccCol ? r.cells?.[ccCol] ?? '' : '',
        bccCol ? r.cells?.[bccCol] ?? '' : '',
      ]
        .filter((v) => v.trim().length > 0)
        .join(', ');
      return sum + Math.max(1, countEmailRecipients(combined));
    }, 0);
    const desiredReserve = Math.max(1, Math.min(requestedMax, estimatedRecipients || rows.length));

    const campaignName = String(body.campaignName || `${safe.name} Campaign`).trim().slice(0, 120);
    const clientRequestId =
      String(body.clientRequestId || '').trim() ||
      `srv_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

    // Atomic concurrency-safe quota reservation BEFORE dispatching to Apps Script
    const reservation = await gmailAccountStore.reserveQuotaAtomic(
      accountId,
      clientRequestId,
      desiredReserve
    );
    if (!reservation.ok) {
      res.status(429).json({
        error: `${reservation.error} (Google remaining: ${accPublic.lastQuota ?? 'unknown'}).`,
      });
      return;
    }
    const cappedMax = reservation.reserved;

    let upstream: Record<string, unknown>;
    try {
      upstream = await callAppsScriptEndpoint(
        resolved.account.url,
        resolved.token,
        'scheduleCampaign',
        {
          clientRequestId,
          name: campaignName,
          pipelineId: safe.id,
          pipelineName: safe.name,
          emailColumn: emailCol,
          subjectTemplate: String(body.subjectTemplate || ''),
          bodyTemplate: String(body.bodyTemplate || ''),
          isHtml: Boolean(body.isHtml),
          senderName: String(body.senderName || ''),
          replyTo: String(body.replyTo || ''),
          delaySeconds: Number(body.delaySeconds) || 30,
          maxEmails: cappedMax,
          startAt: body.startAt || new Date(Date.now() + 15000).toISOString(),
          skipAlreadySent: body.skipAlreadySent !== false,
          rows,
        },
        { expectedEmail: resolved.account.email, clientRequestId }
      );
    } catch (upstreamErr) {
      const errCode =
        upstreamErr && typeof upstreamErr === 'object' && 'code' in upstreamErr
          ? String((upstreamErr as { code?: unknown }).code || '').toUpperCase()
          : '';
      const definitiveRejection =
        errCode === 'VALIDATION_ERROR' ||
        errCode === 'UNAUTHORIZED' ||
        errCode === 'BAD_REQUEST' ||
        errCode === 'QUOTA_EXCEEDED' ||
        errCode === 'ACCOUNT_MISMATCH' ||
        errCode === 'PIPELINE_NOT_FOUND';
      await gmailAccountStore.releaseQuotaReservation(
        accountId,
        clientRequestId,
        definitiveRejection ? 'RELEASED' : 'UNCERTAIN'
      );
      throw upstreamErr;
    }

    const campaignObj = (upstream.campaign ?? {}) as Record<string, unknown>;
    const campaignId = String(campaignObj.id || upstream.campaignId || clientRequestId);
    const queuedCount = Number(campaignObj.totalQueued ?? upstream.queuedCount ?? Math.min(rows.length, cappedMax));
    await gmailAccountStore.bindQuotaReservationCampaign(
      accountId,
      clientRequestId,
      campaignId,
      queuedCount
    );

    governanceStore.upsertCampaignAttribution({
      accountId,
      accountEmail: accPublic.email,
      campaignId,
      campaignName,
      pipelineId: safe.id,
      pipelineName: safe.name,
      userId: caller.id,
      userName: caller.name,
      userEmail: caller.email,
      status: String(campaignObj.status || 'SCHEDULED'),
    });
    governanceStore.recordEmployeeActivity({
      userId: caller.id,
      userName: caller.name,
      userEmail: caller.email,
      action: 'Started email campaign',
      target: `${campaignName} (${accPublic.email}, cap ${cappedMax})`,
      category: 'campaign',
    });
    emitNotificationFromReq(req, {
      event: 'campaign_started',
      title: 'Campaign scheduled',
      message: `${caller.name} scheduled "${campaignName}" on ${accPublic.name} (${accPublic.email}) using pipeline "${safe.name}" (max ${cappedMax}).`,
      severity: 'info',
      targetType: 'campaign',
      targetId: campaignId,
      targetName: campaignName,
    });

    res.json({
      ok: true,
      campaignId,
      queuedCount,
      appliedDailyCap: cappedMax,
      requestedCount: desiredReserve,
      reservedCount: cappedMax,
      partialReservation: cappedMax < desiredReserve,
      campaign: campaignObj,
    });
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code || '') : '';
    const classified = classifyAppsScriptError(err, { token: secretToken, rawCode: code });
    emitNotificationFromReq(req, {
      event: 'sending_error',
      title: 'Campaign scheduling failed',
      message: classified.message,
      severity: 'warning',
      targetType: 'campaign',
    });
    res.status(400).json({ ok: false, code: classified.code, error: classified.message });
  }
});

app.post('/api/gmail-sync/campaigns/list', async (req: Request, res: Response) => {
  if (!assertGmailOperatorRole(req, res)) return;
  const caller = getCallerUser(req);
  let secretToken: string | undefined;
  try {
    const body = (req.body ?? {}) as { accountId?: string };
    const accountId = String(body.accountId || '').trim();
    if (!accountId) {
      res.status(400).json({ error: 'accountId is required.' });
      return;
    }
    if (!assertAccountAssignedOrAdmin(req, res, accountId)) return;
    const resolved = gmailAccountStore.getWithSecret(accountId);
    if (!resolved) {
      res.status(404).json({ error: 'Gmail account not found.' });
      return;
    }
    secretToken = resolved.token;
    const result = await callAppsScriptEndpoint(
      resolved.account.url,
      resolved.token,
      'listCampaigns',
      {},
      { expectedEmail: resolved.account.email }
    );
    const campaigns = Array.isArray(result.campaigns)
      ? (result.campaigns as Array<Record<string, unknown>>)
      : [];
    // Sync metrics back to governance store cleanly
    for (const c of campaigns) {
      const cid = String(c.id || '');
      if (!cid) continue;
      governanceStore.syncCampaignMetrics({
        accountId,
        campaignId: cid,
        sentCount: Number(c.sentCount || 0),
        failedCount: Number(c.failedCount || 0),
        replyCount: Number(c.replyCount || 0),
        status: String(c.status || ''),
      });
      await gmailAccountStore.reconcileCampaignQuota(
        accountId,
        cid,
        Number(c.sentCount || 0),
        String(c.status || '')
      );
    }
    const visibleCampaigns =
      caller && !isAdminRole(caller.role)
        ? campaigns.filter((c) => {
            const attr = governanceStore.getAttribution(accountId, String(c.id || ''));
            if (attr && attr.userId === caller.id) return true;
            const pid = String(c.pipelineId || '');
            const sheet = pid ? state.pipelineSheets[pid] : undefined;
            return sheet ? canAccessPipeline(sheet, caller) : false;
          })
        : campaigns;
    res.json({
      ok: true,
      campaigns: visibleCampaigns,
      remainingQuota: result.remainingQuota ?? null,
    });
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code || '') : '';
    const classified = classifyAppsScriptError(err, { token: secretToken, rawCode: code });
    res.status(400).json({ ok: false, code: classified.code, error: classified.message });
  }
});

for (const [routeName, actionName] of [
  ['pause', 'pauseCampaign'],
  ['resume', 'resumeCampaign'],
  ['cancel', 'cancelCampaign'],
] as const) {
  app.post(`/api/gmail-sync/campaigns/${routeName}`, async (req: Request, res: Response) => {
    if (!assertGmailOperatorRole(req, res)) return;
    const caller = getCallerUser(req);
    let secretToken: string | undefined;
    try {
      const body = (req.body ?? {}) as { accountId?: string; campaignId?: string };
      const accountId = String(body.accountId || '').trim();
      const campaignId = String(body.campaignId || '').trim();
      if (!accountId || !campaignId) {
        res.status(400).json({ error: 'accountId and campaignId are required.' });
        return;
      }
      if (!assertAccountAssignedOrAdmin(req, res, accountId)) return;
      if (caller && !isAdminRole(caller.role)) {
        const attr = governanceStore.getAttribution(accountId, campaignId);
        const ownerMatch = Boolean(attr && attr.userId === caller.id);
        const pipeSheet = attr?.pipelineId ? state.pipelineSheets[attr.pipelineId] : undefined;
        const pipeAllowed = Boolean(pipeSheet && canAccessPipeline(pipeSheet, caller));
        if (!ownerMatch && !pipeAllowed) {
          governanceStore.recordSecurityAlert({
            type: 'unauthorized_pipeline_access',
            severity: 'high',
            message: `${caller.name} (${caller.email}) attempted to ${routeName} campaign "${campaignId}" without ownership or pipeline access.`,
            actorUserId: caller.id,
            actorEmail: caller.email,
            actorName: caller.name,
            ip: getRequestIp(req),
            path: req.path,
            method: req.method,
            targetId: campaignId,
          });
          res.status(403).json({ error: 'You do not have permission to control this campaign.' });
          return;
        }
      }
      const resolved = gmailAccountStore.getWithSecret(accountId);
      if (!resolved) {
        res.status(404).json({ error: 'Gmail account not found.' });
        return;
      }
      secretToken = resolved.token;
      const upstream = await callAppsScriptEndpoint(
        resolved.account.url,
        resolved.token,
        actionName,
        { campaignId },
        { expectedEmail: resolved.account.email }
      );
      if (routeName === 'cancel') {
        const upCampaign = (upstream.campaign ?? {}) as Record<string, unknown>;
        const reportedSent = Number(upCampaign.sentCount ?? upstream.sentCount ?? 0);
        await gmailAccountStore.reconcileCampaignQuota(
          accountId,
          campaignId,
          Number.isFinite(reportedSent) && reportedSent > 0 ? reportedSent : 0,
          'CANCELLED'
        );
      }
      if (caller) {
        governanceStore.recordEmployeeActivity({
          userId: caller.id,
          userName: caller.name,
          userEmail: caller.email,
          action: `${routeName[0].toUpperCase()}${routeName.slice(1)}d campaign`,
          target: `${campaignId} (${resolved.account.email})`,
          category: 'campaign',
        });
      }
      emitNotificationFromReq(req, {
        event: 'campaign_started',
        title: `Campaign ${routeName}d`,
        message: `Campaign "${campaignId}" on ${resolved.account.email} was ${routeName}d.`,
        severity: routeName === 'cancel' ? 'warning' : 'info',
        targetType: 'campaign',
        targetId: campaignId,
        targetName: campaignId,
      });
      res.json({ ok: true, result: upstream });
    } catch (err) {
      const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code || '') : '';
      const classified = classifyAppsScriptError(err, { token: secretToken, rawCode: code });
      res.status(400).json({ ok: false, code: classified.code, error: classified.message });
    }
  });
}

app.post('/api/pipeline/import', (req: Request, res: Response) => {
  const { mode, sheets } = req.body as {
    mode?: 'append' | 'replace';
    sheets?: Array<{
      targetSheetId?: string;
      name?: string;
      description?: string;
      headers?: string[];
      rows?: string[][];
    }>;
  };

  if (mode !== 'append' && mode !== 'replace') {
    res.status(400).json({ error: 'Import mode must be "append" or "replace".' });
    return;
  }

  if (!Array.isArray(sheets) || sheets.length === 0) {
    res.status(400).json({ error: 'At least one pipeline sheet is required to import.' });
    return;
  }

  const makeColId = (label: string, idx: number, used: Set<string>) => {
    const base =
      label
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/(^_|_$)/g, '') || `col_${idx + 1}`;
    let candidate = base;
    let suffix = 2;
    while (used.has(candidate)) {
      candidate = `${base}_${suffix}`;
      suffix += 1;
    }
    used.add(candidate);
    return candidate;
  };

  const timestamp = Date.now();
  let updatedCount = 0;
  let createdCount = 0;

  for (let sheetIdx = 0; sheetIdx < sheets.length; sheetIdx += 1) {
    const entry = sheets[sheetIdx];
    const rawHeaders = Array.isArray(entry.headers) ? entry.headers : [];
    const headers = rawHeaders.map((h, idx) => {
      const trimmed = typeof h === 'string' ? h.trim() : '';
      return trimmed || `Column ${idx + 1}`;
    });
    if (headers.length === 0) {
      continue;
    }

    const incomingRows = Array.isArray(entry.rows)
      ? entry.rows.map((r) =>
          Array.isArray(r) ? r.map((cell) => (cell == null ? '' : String(cell))) : []
        )
      : [];

    const trimmedName =
      typeof entry.name === 'string' && entry.name.trim()
        ? entry.name.trim().slice(0, 120)
        : `Imported Pipeline ${sheetIdx + 1}`;

    let existingSheet: PipelineSheet | undefined;
    if (
      typeof entry.targetSheetId === 'string' &&
      entry.targetSheetId &&
      state.pipelineSheets[entry.targetSheetId]
    ) {
      existingSheet = state.pipelineSheets[entry.targetSheetId];
    } else if (entry.targetSheetId !== '__new__') {
      const lowerName = trimmedName.toLowerCase();
      const normalizedTab = normalizeTabNameForMatch(trimmedName);
      existingSheet = state.pipelineOrder
        .map((id) => state.pipelineSheets[id])
        .filter((s): s is PipelineSheet => Boolean(s))
        .find(
          (s) =>
            s.name.trim().toLowerCase() === lowerName ||
            (normalizedTab.length > 0 &&
              normalizeTabNameForMatch(s.name) === normalizedTab)
        );
    }

    if (existingSheet) {
      if (mode === 'replace') {
        const existingByLabel = new Map<string, PipelineColumn>();
        for (const col of existingSheet.columns) {
          const key = col.label.trim().toLowerCase();
          if (!existingByLabel.has(key)) {
            existingByLabel.set(key, col);
          }
        }
        const usedIds = new Set<string>();
        const nextColumns: PipelineColumn[] = headers.map((header, idx) => {
          const matched = existingByLabel.get(header.trim().toLowerCase());
          if (matched && !usedIds.has(matched.id)) {
            usedIds.add(matched.id);
            return { ...matched, label: header };
          }
          return {
            id: makeColId(header, idx, usedIds),
            label: header,
            type: 'text',
          };
        });
        const nextRows: PipelineRow[] = incomingRows.map((values, rowIdx) => {
          const cells: Record<string, string> = {};
          nextColumns.forEach((col, colIdx) => {
            cells[col.id] = values[colIdx] ?? '';
          });
          return {
            id: `row-imp-${timestamp}-${sheetIdx}-${rowIdx + 1}`,
            cells,
          };
        });
        existingSheet.columns = nextColumns;
        existingSheet.rows = nextRows;
      } else {
        const usedIds = new Set(existingSheet.columns.map((c) => c.id));
        const nextColumns: PipelineColumn[] = existingSheet.columns.map((c) => ({
          ...c,
          options: c.options ? [...c.options] : undefined,
        }));
        const importColTargets: string[] = headers.map((header, idx) => {
          const normalized = header.trim().toLowerCase();
          const existingCol = nextColumns.find(
            (c) => c.label.trim().toLowerCase() === normalized
          );
          if (existingCol) return existingCol.id;
          const newCol: PipelineColumn = {
            id: makeColId(header, idx, usedIds),
            label: header,
            type: 'text',
          };
          nextColumns.push(newCol);
          return newCol.id;
        });

        for (const r of existingSheet.rows) {
          for (const col of nextColumns) {
            if (r.cells[col.id] === undefined) {
              r.cells[col.id] = '';
            }
          }
        }

        const appendedRows: PipelineRow[] = incomingRows.map((values, rowIdx) => {
          const cells: Record<string, string> = {};
          for (const col of nextColumns) {
            cells[col.id] = '';
          }
          importColTargets.forEach((colId, idx) => {
            cells[colId] = values[idx] ?? '';
          });
          return {
            id: `row-imp-${timestamp}-${sheetIdx}-${rowIdx + 1}`,
            cells,
          };
        });
        existingSheet.columns = nextColumns;
        existingSheet.rows = [...existingSheet.rows, ...appendedRows];
      }
      updatedCount += 1;
    } else {
      let id = `lead_${timestamp.toString(36)}_${sheetIdx}`;
      while (state.pipelineSheets[id]) {
        id = `${id}_x`;
      }
      const usedIds = new Set<string>();
      const newColumns: PipelineColumn[] = headers.map((header, idx) => ({
        id: makeColId(header, idx, usedIds),
        label: header,
        type: 'text',
      }));
      const newRows: PipelineRow[] = incomingRows.map((values, rowIdx) => {
        const cells: Record<string, string> = {};
        newColumns.forEach((col, colIdx) => {
          cells[col.id] = values[colIdx] ?? '';
        });
        return {
          id: `row-imp-${timestamp}-${sheetIdx}-${rowIdx + 1}`,
          cells,
        };
      });
      const newDescription =
        typeof entry.description === 'string' && entry.description.trim()
          ? entry.description.trim().slice(0, 400)
          : 'Imported pipeline workspace.';
      state.pipelineSheets[id] = {
        id,
        name: trimmedName,
        description: newDescription,
        tags: [
          {
            id: `tag_imp_${timestamp}_${sheetIdx}`,
            label: 'Imported',
            color: '#2563eb',
          },
        ],
        columns: newColumns,
        rows: newRows,
      };
      state.pipelineOrder = [...state.pipelineOrder, id];
      createdCount += 1;
    }
  }

  const totalAffected = updatedCount + createdCount;
  if (totalAffected === 0) {
    res.status(400).json({ error: 'No valid sheet columns or data found in import.' });
    return;
  }

  recordActivity(
    'Imported pipeline data',
    `${totalAffected} ${totalAffected === 1 ? 'box' : 'boxes'}`,
    'Pipeline'
  );
  saveState(state);
  res.json({
    summaries: buildPipelineSummaries(),
    updatedCount,
    createdCount,
  });
});

function sanitizeSheetIcon(icon: unknown): string | undefined | null {
  if (icon === null || icon === '') return null;
  if (typeof icon !== 'string') return undefined;
  const trimmed = icon.trim();
  if (!trimmed) return null;
  if (trimmed === 'none') return 'none';
  if (/^data:image\/[a-zA-Z0-9+.-]+;base64,[A-Za-z0-9+/=]+$/.test(trimmed)) {
    return trimmed.slice(0, 150_000);
  }
  if (/^[a-zA-Z0-9_-]{1,32}$/.test(trimmed)) {
    return trimmed;
  }
  return undefined;
}

function sanitizeLeadTags(rawTags: unknown): LeadTag[] {
  if (!Array.isArray(rawTags)) return [];
  const seenLabels = new Set<string>();
  const result: LeadTag[] = [];
  for (let i = 0; i < rawTags.length && result.length < 20; i += 1) {
    const item = rawTags[i] as Partial<LeadTag> | null;
    if (!item || typeof item !== 'object') continue;
    const label = typeof item.label === 'string' ? item.label.trim().slice(0, 32) : '';
    if (!label) continue;
    const lower = label.toLowerCase();
    if (seenLabels.has(lower)) continue;
    seenLabels.add(lower);
    const rawColor = typeof item.color === 'string' ? item.color.trim() : '';
    const color = /^#[0-9a-fA-F]{6}$/.test(rawColor) ? rawColor : '#2563eb';
    const id =
      typeof item.id === 'string' && item.id.trim()
        ? item.id.trim().slice(0, 64)
        : nextId('tag');
    result.push({ id, label, color });
  }
  return result;
}

function sanitizeCellComments(
  rawComments: unknown
): Record<string, CellComment[]> {
  if (!rawComments || typeof rawComments !== 'object' || Array.isArray(rawComments)) {
    return {};
  }
  const result: Record<string, CellComment[]> = {};
  for (const [colId, list] of Object.entries(
    rawComments as Record<string, unknown>
  )) {
    if (!colId.trim() || !Array.isArray(list)) continue;
    const cleaned: CellComment[] = [];
    for (let i = 0; i < list.length && cleaned.length < 30; i += 1) {
      const item = list[i] as Partial<CellComment> | null;
      if (!item || typeof item !== 'object') continue;
      const text =
        typeof item.text === 'string' ? item.text.trim().slice(0, 500) : '';
      if (!text) continue;
      cleaned.push({
        id:
          typeof item.id === 'string' && item.id.trim()
            ? item.id.trim().slice(0, 64)
            : nextId('cmt'),
        text,
        author:
          typeof item.author === 'string' && item.author.trim()
            ? item.author.trim().slice(0, 80)
            : state.profile.fullName,
        createdAt:
          typeof item.createdAt === 'string' && item.createdAt.trim()
            ? item.createdAt.trim().slice(0, 40)
            : formatNow(),
      });
    }
    if (cleaned.length > 0) {
      result[colId] = cleaned;
    }
  }
  return result;
}

function sanitizeCellWrapping(
  rawWrapping: unknown
): Record<string, CellWrapMode> {
  if (!rawWrapping || typeof rawWrapping !== 'object' || Array.isArray(rawWrapping)) {
    return {};
  }
  const result: Record<string, CellWrapMode> = {};
  for (const [colId, mode] of Object.entries(
    rawWrapping as Record<string, unknown>
  )) {
    if (!colId.trim()) continue;
    if (mode === 'overflow' || mode === 'wrap' || mode === 'clip') {
      result[colId] = mode;
    }
  }
  return result;
}

app.post('/api/pipeline/sheets', (req: Request, res: Response) => {
  const caller = getCallerUser(req);
  if (!caller || !canEditPipelineRole(caller.role)) {
    res.status(403).json({ error: 'Viewer role has read-only access.' });
    return;
  }
  const { name, description, color, icon, tag, tags, accessLevel, assignedUserIds } = req.body as {
    name?: string;
    description?: string;
    color?: string;
    icon?: string;
    tag?: string;
    tags?: LeadTag[];
    accessLevel?: 'Private' | 'Shared' | 'Company-wide';
    assignedUserIds?: string[];
  };
  if (!name?.trim() || !description?.trim()) {
    res.status(400).json({ error: 'Lead Name and Description are required.' });
    return;
  }

  const trimmedColor =
    typeof color === 'string' && color.trim() && color.trim() !== 'default'
      ? color.trim().slice(0, 32)
      : undefined;
  const sanitizedIcon = sanitizeSheetIcon(icon);
  const trimmedIcon = typeof sanitizedIcon === 'string' ? sanitizedIcon : undefined;
  const trimmedTag =
    typeof tag === 'string' && tag.trim() ? tag.trim().slice(0, 40) : undefined;
  let sanitizedTags = sanitizeLeadTags(tags);
  if (sanitizedTags.length === 0 && trimmedTag) {
    sanitizedTags = [
      {
        id: nextId('tag'),
        label: trimmedTag.slice(0, 32),
        color: '#2563eb',
      },
    ];
  }
  if (sanitizedTags.length === 0) {
    res.status(400).json({ error: 'At least one tag is required.' });
    return;
  }

  const resolvedAccessLevel =
    accessLevel === 'Private' || accessLevel === 'Shared' || accessLevel === 'Company-wide'
      ? accessLevel
      : 'Private';
  const validUserIds = new Set(
    state.workspaceSettings.users
      .filter((u) => u.enabled && u.status !== 'Disabled' && u.status !== 'Suspended')
      .map((u) => u.id)
  );
  const cleanAssignedIds = Array.isArray(assignedUserIds)
    ? Array.from(new Set(assignedUserIds.filter((uid) => typeof uid === 'string' && validUserIds.has(uid))))
    : [];

  const nowIso = new Date().toISOString();
  const id = nextId('lead');
  const newSheet: PipelineSheet = {
    id,
    name: name.trim(),
    description: description.trim(),
    version: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
    createdByUserId: caller.id,
    createdByName: caller.name,
    assignedUserIds: cleanAssignedIds,
    accessLevel: resolvedAccessLevel,
    ...(trimmedColor ? { color: trimmedColor } : {}),
    ...(trimmedIcon ? { icon: trimmedIcon } : {}),
    ...(trimmedTag ? { tag: trimmedTag } : {}),
    tags: sanitizedTags,
    columns: [
      { id: 'name', label: 'Name', type: 'text' },
      {
        id: 'stage',
        label: 'Stage',
        type: 'stage',
        options: ['Qualification', 'Proposal', 'Negotiation', 'Closed Won', 'At Risk'],
      },
      { id: 'contacts', label: 'Contacts and organizations', type: 'contact' },
      {
        id: 'leadSource',
        label: 'Lead Source',
        type: 'tag',
        options: ['Inbound Web', 'Partner Referral', 'Outbound', 'Direct'],
      },
      {
        id: 'priority',
        label: 'Priority',
        type: 'select',
        options: ['High', 'Medium', 'Low'],
      },
      { id: 'dealSize', label: 'Deal Size', type: 'currency' },
      { id: 'closeDate', label: 'Close Date', type: 'date' },
    ],
    rows: [],
  };

  state.pipelineSheets[id] = newSheet;
  state.pipelineOrder = [...state.pipelineOrder, id];
  recordActivity('Created new lead pipeline', newSheet.name, 'Pipeline');
  governanceStore.recordEmployeeActivity({
    userId: caller.id,
    userName: caller.name,
    userEmail: caller.email,
    action: 'Created pipeline',
    target: `${newSheet.name} (${resolvedAccessLevel})`,
    category: 'pipeline',
  });
  emitNotificationFromReq(req, {
    event: 'pipeline_created',
    title: 'New pipeline created',
    message: `${caller.name} created pipeline "${newSheet.name}" (${resolvedAccessLevel}).`,
    severity: 'info',
    targetType: 'pipeline',
    targetId: newSheet.id,
    targetName: newSheet.name,
  });
  saveState(state);
  res.status(201).json(enrichPipelineMetadata(newSheet, caller.role));
});

app.get('/api/pipeline/sheets/:sheetId', (req: Request, res: Response) => {
  const sheetId = req.params.sheetId as PipelineCategoryId;
  const sheet = state.pipelineSheets[sheetId];
  if (!sheet) {
    res.status(404).json({ error: 'Pipeline sheet not found.' });
    return;
  }
  if (!assertPipelineAccess(req, res, sheet, 'view')) return;
  const role = getCallerRole(req);
  const safeSheet = sanitizeSheetForRole(sheet, role);
  const effectiveTag = safeSheet.tag || DEFAULT_PIPELINE_TAGS[safeSheet.id];
  res.json(
    enrichPipelineMetadata(
      {
        ...safeSheet,
        version: safeSheet.version ?? 1,
        ...(effectiveTag ? { tag: effectiveTag } : {}),
      },
      role
    )
  );
});

app.patch('/api/pipeline/sheets/:sheetId/access', (req: Request, res: Response) => {
  const user = getCallerUser(req);
  if (!user) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const sheetId = req.params.sheetId as PipelineCategoryId;
  const sheet = state.pipelineSheets[sheetId];
  if (!sheet) {
    res.status(404).json({ error: 'Pipeline sheet not found.' });
    return;
  }
  if (!canManagePipelineAccess(sheet, user)) {
    governanceStore.recordSecurityAlert({
      type: 'unauthorized_pipeline_access',
      severity: 'high',
      message: `${user.name} (${user.email}) attempted to change sharing permissions on pipeline "${sheet.name}" (${sheet.id}).`,
      actorUserId: user.id,
      actorEmail: user.email,
      actorName: user.name,
      ip: getRequestIp(req),
      path: req.path,
      method: req.method,
      targetId: sheet.id,
    });
    res.status(403).json({ error: 'Only the pipeline creator or an Admin can update sharing permissions.' });
    return;
  }
  const body = (req.body ?? {}) as {
    accessLevel?: 'Private' | 'Shared' | 'Company-wide';
    assignedUserIds?: string[];
  };
  if (
    body.accessLevel !== undefined &&
    body.accessLevel !== 'Private' &&
    body.accessLevel !== 'Shared' &&
    body.accessLevel !== 'Company-wide'
  ) {
    res.status(400).json({ error: 'accessLevel must be Private, Shared, or Company-wide.' });
    return;
  }
  if (body.accessLevel !== undefined) {
    sheet.accessLevel = body.accessLevel;
  }
  if (body.assignedUserIds !== undefined) {
    const validIds = new Set(
      state.workspaceSettings.users
        .filter((u) => u.enabled && u.status !== 'Disabled' && u.status !== 'Suspended')
        .map((u) => u.id)
    );
    sheet.assignedUserIds = Array.from(
      new Set(
        (Array.isArray(body.assignedUserIds) ? body.assignedUserIds : []).filter(
          (id) => typeof id === 'string' && validIds.has(id)
        )
      )
    );
  }
  sheet.updatedAt = new Date().toISOString();
  recordActivity('Updated pipeline access permissions', sheet.name, 'Pipeline');
  emitNotificationFromReq(req, {
    event: 'config_changed',
    title: 'Pipeline sharing updated',
    message: `${user.name} set "${sheet.name}" to ${normalizePipelineAccessLevel(sheet.accessLevel)} (${(sheet.assignedUserIds ?? []).length} assigned user(s)).`,
    severity: 'info',
    targetType: 'pipeline',
    targetId: sheet.id,
    targetName: sheet.name,
  });
  saveState(state);
  res.json(enrichPipelineMetadata(sanitizeSheetForRole(sheet, user.role), user.role));
});

app.post(
  '/api/pipeline/sheets/:sheetId/commit',
  sheetCommitJsonParser,
  async (req: Request, res: Response) => {
    const sheetId = req.params.sheetId as PipelineCategoryId;
    if (!isValidSheetId(sheetId)) {
      res.status(400).json({ error: 'Invalid pipeline sheet ID.' });
      return;
    }
    const sheet = state.pipelineSheets[sheetId];
    if (!sheet) {
      res.status(404).json({ error: 'Pipeline sheet not found.' });
      return;
    }
    if (!assertPipelineAccess(req, res, sheet, 'edit')) return;

    const role = getCallerRole(req);
    const body = req.body as {
      baseVersion?: unknown;
      operations?: unknown;
      actionLabel?: unknown;
    };

    if (
      typeof body.baseVersion !== 'number' ||
      !Number.isInteger(body.baseVersion) ||
      body.baseVersion < 1
    ) {
      res.status(400).json({ error: 'A valid integer baseVersion is required.' });
      return;
    }

    if (!Array.isArray(body.operations) || body.operations.length === 0) {
      res.status(400).json({ error: 'At least one change operation is required.' });
      return;
    }

    try {
      // Enforce RBAC and column-level editable / readonly / hidden permissions before touching disk
      assertOperationsAllowedForRole(sheet, body.operations as Parameters<typeof assertOperationsAllowedForRole>[1], role);

      const committed = await storage.commitSheetOperations(
        sheet,
        body.baseVersion,
        body.operations,
        {
          updateLegacyState: (nextSheet) => {
            state.pipelineSheets[sheetId] = nextSheet;
          },
        }
      );

      if (typeof body.actionLabel === 'string' && body.actionLabel.trim()) {
        recordActivity(body.actionLabel.trim().slice(0, 140), committed.name, 'Pipeline');
      } else {
        recordActivity(
          `Saved ${body.operations.length} change${body.operations.length === 1 ? '' : 's'}`,
          committed.name,
          'Pipeline'
        );
      }

      if (state.schemaVersion === SCHEMA_VERSION_V5) {
        await storage.writeMainStateAtomic(state as unknown as Record<string, unknown>);
      }

      const safeCommitted = enrichPipelineMetadata(sanitizeSheetForRole(committed, role), role);
      const effectiveTag = safeCommitted.tag || DEFAULT_PIPELINE_TAGS[safeCommitted.id];
      res.json({
        ...safeCommitted,
        ...(effectiveTag ? { tag: effectiveTag } : {}),
      });
    } catch (err) {
      if (err instanceof PermissionError) {
        res.status(403).json({ error: err.message });
        return;
      }
      if (err instanceof StorageConflictError) {
        res.status(409).json({
          error: err.message,
          expectedVersion: err.expectedVersion,
          currentVersion: err.currentVersion,
        });
        return;
      }
      if (err instanceof StorageValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      console.error(`Failed committing sheet "${sheetId}":`, err);
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to save sheet changes to disk.',
      });
    }
  }
);

app.patch('/api/pipeline/sheets/:sheetId', (req: Request, res: Response) => {
  const sheetId = req.params.sheetId as PipelineCategoryId;
  const sheet = state.pipelineSheets[sheetId];
  if (!sheet) {
    res.status(404).json({ error: 'Pipeline sheet not found.' });
    return;
  }

  const { name, description, color, icon, tag, tags, pinned } = req.body as {
    name?: string;
    description?: string;
    color?: string | null;
    icon?: string | null;
    tag?: string | null;
    tags?: LeadTag[];
    pinned?: boolean;
  };

  let metadataUpdated = false;

  if (name !== undefined) {
    if (typeof name !== 'string' || !name.trim()) {
      res.status(400).json({ error: 'Pipeline box title cannot be empty.' });
      return;
    }
    sheet.name = name.trim().slice(0, 120);
    metadataUpdated = true;
  }

  if (description !== undefined) {
    if (typeof description !== 'string') {
      res.status(400).json({ error: 'A valid description is required.' });
      return;
    }
    sheet.description = description.trim().slice(0, 400);
    metadataUpdated = true;
  }

  if (color !== undefined) {
    if (color === null || color === '' || color === 'default') {
      delete sheet.color;
    } else if (typeof color === 'string' && color.trim()) {
      sheet.color = color.trim().slice(0, 32);
    } else {
      res.status(400).json({ error: 'A valid box color is required.' });
      return;
    }
  }

  if (icon !== undefined) {
    const sanitizedIcon = sanitizeSheetIcon(icon);
    if (sanitizedIcon === null) {
      delete sheet.icon;
    } else if (typeof sanitizedIcon === 'string') {
      sheet.icon = sanitizedIcon;
    }
  }

  if (tag !== undefined) {
    if (tag === null || tag.trim() === '') {
      delete sheet.tag;
    } else if (typeof tag === 'string' && tag.trim()) {
      sheet.tag = tag.trim().slice(0, 40);
    }
  }

  if (tags !== undefined) {
    const sanitizedTags = sanitizeLeadTags(tags);
    if (sanitizedTags.length === 0) {
      res.status(400).json({ error: 'At least one tag is required.' });
      return;
    }
    sheet.tags = sanitizedTags;
    metadataUpdated = true;
  }

  if (pinned !== undefined) {
    sheet.pinned = Boolean(pinned);
  }

  if (metadataUpdated) {
    recordActivity('Updated pipeline box', sheet.name, 'Pipeline');
  }
  saveState(state);
  res.json(sheet);
});

app.delete('/api/pipeline/sheets/:sheetId', (req: Request, res: Response) => {
  const sheetId = req.params.sheetId as PipelineCategoryId;
  const existing = state.pipelineSheets[sheetId];
  if (!existing) {
    res.status(404).json({ error: 'Pipeline sheet not found.' });
    return;
  }
  delete state.pipelineSheets[sheetId];
  state.pipelineOrder = state.pipelineOrder.filter((id) => id !== sheetId);
  recordActivity('Deleted pipeline box', existing.name, 'Pipeline');
  void storage.deleteSheetFile(sheetId).catch((err) => {
    console.error(`Failed deleting sheet file "${sheetId}":`, err);
  });
  saveState(state);
  res.status(204).send();
});

app.put('/api/pipeline/sheets/:sheetId', (req: Request, res: Response) => {
  const sheetId = req.params.sheetId as PipelineCategoryId;
  const sheet = state.pipelineSheets[sheetId];
  if (!sheet) {
    res.status(404).json({ error: 'Pipeline sheet not found.' });
    return;
  }
  if (!assertPipelineAccess(req, res, sheet, 'replace')) return;

  const { columns, rows, actionLabel } = req.body as {
    columns?: PipelineColumn[];
    rows?: PipelineRow[];
    actionLabel?: string;
  };

  if (!Array.isArray(columns) || columns.length === 0 || !Array.isArray(rows)) {
    res.status(400).json({ error: 'Valid columns and rows arrays are required.' });
    return;
  }

  const validTypes: Array<PipelineColumn['type']> = [
    'text',
    'stage',
    'contact',
    'tag',
    'select',
    'currency',
    'number',
    'date',
  ];

  const sanitizedColumns: PipelineColumn[] = columns.map((col, idx) => ({
    id: typeof col.id === 'string' && col.id.trim() ? col.id.trim() : nextId('col'),
    label: typeof col.label === 'string' && col.label.trim() ? col.label.trim() : `Column ${idx + 1}`,
    type: validTypes.includes(col.type) ? col.type : 'text',
    ...(Array.isArray(col.options)
      ? { options: col.options.filter((opt): opt is string => typeof opt === 'string') }
      : {}),
    ...(typeof col.width === 'number' && Number.isFinite(col.width) ? { width: col.width } : {}),
    ...(typeof col.hidden === 'boolean' ? { hidden: col.hidden } : {}),
    ...(typeof col.frozen === 'boolean' ? { frozen: col.frozen } : {}),
    ...(col.align === 'left' || col.align === 'center' || col.align === 'right'
      ? { align: col.align }
      : {}),
    ...(col.permission === 'editable' ||
    col.permission === 'readonly' ||
    col.permission === 'hidden'
      ? { permission: col.permission }
      : {}),
  }));

  const sanitizedRows: PipelineRow[] = rows.map((row) => {
    const cells: Record<string, string> = {};
    for (const col of sanitizedColumns) {
      const val = row.cells && typeof row.cells[col.id] === 'string' ? row.cells[col.id] : '';
      cells[col.id] = val;
    }
    const sanitizedTags = sanitizeLeadTags(row.tags);
    const sanitizedComments = sanitizeCellComments(row.comments);
    const sanitizedWrapping = sanitizeCellWrapping(row.wrapping);
    return {
      id: typeof row.id === 'string' && row.id.trim() ? row.id.trim() : nextId('row'),
      cells,
      ...(sanitizedTags.length > 0 ? { tags: sanitizedTags } : {}),
      ...(Object.keys(sanitizedComments).length > 0
        ? { comments: sanitizedComments }
        : {}),
      ...(Object.keys(sanitizedWrapping).length > 0
        ? { wrapping: sanitizedWrapping }
        : {}),
    };
  });

  const role = getCallerRole(req);
  if (!canEditPipelineRole(role)) {
    res.status(403).json({ error: 'Viewer role has read-only access.' });
    return;
  }
  const hiddenIds = getHiddenColumnIdSet(sheet, role);

  try {
    assertPutSheetAllowedForRole(sheet, sanitizedColumns, sanitizedRows, role);
  } catch (err) {
    if (err instanceof PermissionError) {
      res.status(403).json({ error: err.message });
      return;
    }
    throw err;
  }

  // Preserve hidden column definitions and cell/comment/wrapping values when a non-Admin saves.
  if (role !== 'Admin' && hiddenIds.size > 0) {
    const prevRowMap = new Map(sheet.rows.map((r) => [r.id, r]));
    sheet.rows = sanitizedRows.map((r) => {
      const prev = prevRowMap.get(r.id);
      if (!prev) return r;
      const mergedCells = { ...r.cells };
      const mergedComments = { ...(r.comments ?? {}) };
      const mergedWrap = { ...(r.wrapping ?? {}) };
      for (const hid of hiddenIds) {
        if (hid in prev.cells) mergedCells[hid] = prev.cells[hid];
        if (prev.comments?.[hid]) mergedComments[hid] = prev.comments[hid];
        if (prev.wrapping?.[hid]) mergedWrap[hid] = prev.wrapping[hid];
      }
      return {
        ...r,
        cells: mergedCells,
        ...(Object.keys(mergedComments).length > 0 ? { comments: mergedComments } : {}),
        ...(Object.keys(mergedWrap).length > 0 ? { wrapping: mergedWrap } : {}),
      };
    });
  } else {
    sheet.columns = sanitizedColumns;
    sheet.rows = sanitizedRows;
  }
  sheet.version = (sheet.version ?? 1) + 1;
  sheet.updatedAt = new Date().toISOString();

  if (actionLabel?.trim()) {
    recordActivity(actionLabel.trim(), sheet.name, 'Pipeline');
  }
  if (
    state.schemaVersion === SCHEMA_VERSION_V5 ||
    (isValidSheetId(sheetId) && fs.existsSync(resolveSheetFilePath(storage.sheetsDir, sheetId)))
  ) {
    storage.writeSheetAtomic(sheet).catch((err) => {
      console.error(`Failed syncing sheet file "${sheetId}":`, err);
    });
  }
  saveState(state);
  res.json(sanitizeSheetForRole(sheet, role));
});

app.post('/api/pipeline/sheets/:sheetId/rows', (req: Request, res: Response) => {
  const role = getCallerRole(req);
  if (!canEditPipelineRole(role)) {
    res.status(403).json({ error: 'Viewer role has read-only access.' });
    return;
  }
  const sheetId = req.params.sheetId as PipelineCategoryId;
  const sheet = state.pipelineSheets[sheetId];
  if (!sheet) {
    res.status(404).json({ error: 'Pipeline sheet not found.' });
    return;
  }
  if (!assertPipelineAccess(req, res, sheet, 'add a row to')) return;

  const readonlyIds = getReadOnlyColumnIdSet(sheet, role);
  const body = req.body as {
    cells?: Record<string, string>;
    insertIndex?: number;
    tags?: LeadTag[];
  };
  const incomingCells = body.cells ?? {};
  const cells: Record<string, string> = {};
  for (const col of sheet.columns) {
    const val = typeof incomingCells[col.id] === 'string' ? incomingCells[col.id] : '';
    if (readonlyIds.has(col.id) && val !== '') {
      res.status(403).json({ error: `Column "${col.label}" is read-only or restricted for your role.` });
      return;
    }
    cells[col.id] = readonlyIds.has(col.id) ? '' : val;
  }
  const sanitizedTags = sanitizeLeadTags(body.tags);

  const newRow: PipelineRow = {
    id: nextId('row'),
    cells,
    ...(sanitizedTags.length > 0 ? { tags: sanitizedTags } : {}),
  };

  if (
    typeof body.insertIndex === 'number' &&
    Number.isInteger(body.insertIndex) &&
    body.insertIndex >= 0 &&
    body.insertIndex <= sheet.rows.length
  ) {
    const nextRows = [...sheet.rows];
    nextRows.splice(body.insertIndex, 0, newRow);
    sheet.rows = nextRows;
  } else {
    sheet.rows = [...sheet.rows, newRow];
  }

  const label = cells[sheet.columns[0]?.id ?? 'name'] || 'New row';
  recordActivity(`Added row in ${sheet.name}`, label, 'Pipeline');
  saveState(state);
  res.status(201).json(sanitizeSheetForRole({ ...sheet, rows: [newRow] }, role).rows[0]);
});

app.patch('/api/pipeline/sheets/:sheetId/rows/:rowId', (req: Request, res: Response) => {
  const role = getCallerRole(req);
  if (!canEditPipelineRole(role)) {
    res.status(403).json({ error: 'Viewer role has read-only access.' });
    return;
  }
  const sheetId = req.params.sheetId as PipelineCategoryId;
  const { rowId } = req.params;
  const sheet = state.pipelineSheets[sheetId];
  if (!sheet) {
    res.status(404).json({ error: 'Pipeline sheet not found.' });
    return;
  }
  if (!assertPipelineAccess(req, res, sheet, 'edit a row in')) return;

  const row = sheet.rows.find((r) => r.id === rowId);
  if (!row) {
    res.status(404).json({ error: 'Row not found.' });
    return;
  }

  const readonlyIds = getReadOnlyColumnIdSet(sheet, role);
  const { cells: updates, tags, comments, wrapping } = req.body as {
    cells?: Record<string, string>;
    tags?: LeadTag[];
    comments?: Record<string, CellComment[]>;
    wrapping?: Record<string, CellWrapMode>;
  };
  if (
    (!updates || typeof updates !== 'object') &&
    tags === undefined &&
    comments === undefined &&
    wrapping === undefined
  ) {
    res.status(400).json({ error: 'Cell, tag, comment, or wrapping updates are required.' });
    return;
  }

  if (updates && typeof updates === 'object') {
    for (const colId of Object.keys(updates)) {
      if (readonlyIds.has(colId)) {
        res.status(403).json({ error: `Column "${colId}" is read-only or restricted for your role.` });
        return;
      }
    }
    for (const [colId, val] of Object.entries(updates)) {
      if (typeof val === 'string') {
        row.cells[colId] = val;
      }
    }
  }

  if (tags !== undefined) {
    const sanitizedTags = sanitizeLeadTags(tags);
    if (sanitizedTags.length === 0) {
      delete row.tags;
    } else {
      row.tags = sanitizedTags;
    }
  }

  if (comments !== undefined) {
    for (const colId of Object.keys(comments)) {
      if (readonlyIds.has(colId)) {
        res.status(403).json({ error: `Comments on column "${colId}" are restricted for your role.` });
        return;
      }
    }
    const mergedComments = {
      ...(row.comments ?? {}),
      ...comments,
    };
    const sanitizedComments = sanitizeCellComments(mergedComments);
    if (Object.keys(sanitizedComments).length === 0) {
      delete row.comments;
    } else {
      row.comments = sanitizedComments;
    }
  }

  if (wrapping !== undefined) {
    for (const colId of Object.keys(wrapping)) {
      if (readonlyIds.has(colId)) {
        res.status(403).json({ error: `Formatting on column "${colId}" is restricted for your role.` });
        return;
      }
    }
    const mergedWrapping = {
      ...(row.wrapping ?? {}),
      ...wrapping,
    };
    const sanitizedWrapping = sanitizeCellWrapping(mergedWrapping);
    if (Object.keys(sanitizedWrapping).length === 0) {
      delete row.wrapping;
    } else {
      row.wrapping = sanitizedWrapping;
    }
  }

  const label = row.cells[sheet.columns[0]?.id ?? 'name'] || row.id;
  recordActivity(
    tags !== undefined && (!updates || Object.keys(updates).length === 0)
      ? `Updated ${sheet.name} lead tags`
      : comments !== undefined && (!updates || Object.keys(updates).length === 0)
        ? `Updated ${sheet.name} cell comment`
        : wrapping !== undefined && (!updates || Object.keys(updates).length === 0)
          ? `Updated ${sheet.name} cell wrapping`
          : `Updated ${sheet.name} cell`,
    label,
    'Pipeline'
  );
  saveState(state);
  res.json(sanitizeSheetForRole({ ...sheet, rows: [row] }, role).rows[0]);
});

app.delete('/api/pipeline/sheets/:sheetId/rows/:rowId', (req: Request, res: Response) => {
  if (!canEditPipelineRole(getCallerRole(req))) {
    res.status(403).json({ error: 'Viewer role has read-only access.' });
    return;
  }
  const sheetId = req.params.sheetId as PipelineCategoryId;
  const { rowId } = req.params;
  const sheet = state.pipelineSheets[sheetId];
  if (!sheet) {
    res.status(404).json({ error: 'Pipeline sheet not found.' });
    return;
  }
  if (!assertPipelineAccess(req, res, sheet, 'delete a row from')) return;

  const existing = sheet.rows.find((r) => r.id === rowId);
  if (!existing) {
    res.status(404).json({ error: 'Row not found.' });
    return;
  }

  sheet.rows = sheet.rows.filter((r) => r.id !== rowId);
  const label = existing.cells[sheet.columns[0]?.id ?? 'name'] || rowId;
  recordActivity(`Deleted row from ${sheet.name}`, label, 'Pipeline');
  saveState(state);
  res.status(204).send();
});

app.post('/api/pipeline/sheets/:sheetId/columns', (req: Request, res: Response) => {
  const sheetId = req.params.sheetId as PipelineCategoryId;
  const sheet = state.pipelineSheets[sheetId];
  if (!sheet) {
    res.status(404).json({ error: 'Pipeline sheet not found.' });
    return;
  }

  const { label, type, insertIndex } = req.body as Partial<PipelineColumn> & {
    insertIndex?: number;
  };
  if (!label?.trim()) {
    res.status(400).json({ error: 'Column label is required.' });
    return;
  }

  const id = nextId('col');
  const validTypes: Array<PipelineColumn['type']> = [
    'text',
    'stage',
    'contact',
    'tag',
    'select',
    'currency',
    'number',
    'date',
  ];
  const nextType = type && validTypes.includes(type) ? type : 'text';

  const newColumn: PipelineColumn = {
    id,
    label: label.trim(),
    type: nextType,
  };

  if (
    typeof insertIndex === 'number' &&
    Number.isInteger(insertIndex) &&
    insertIndex >= 0 &&
    insertIndex <= sheet.columns.length
  ) {
    const nextCols = [...sheet.columns];
    nextCols.splice(insertIndex, 0, newColumn);
    sheet.columns = nextCols;
  } else {
    sheet.columns = [...sheet.columns, newColumn];
  }

  for (const row of sheet.rows) {
    row.cells[id] = '';
  }

  recordActivity(`Added column to ${sheet.name}`, newColumn.label, 'Pipeline');
  saveState(state);
  res.status(201).json(newColumn);
});

app.patch('/api/pipeline/sheets/:sheetId/columns/:colId', (req: Request, res: Response) => {
  const sheetId = req.params.sheetId as PipelineCategoryId;
  const { colId } = req.params;
  const sheet = state.pipelineSheets[sheetId];
  if (!sheet) {
    res.status(404).json({ error: 'Pipeline sheet not found.' });
    return;
  }

  const column = sheet.columns.find((c) => c.id === colId);
  if (!column) {
    res.status(404).json({ error: 'Column not found.' });
    return;
  }

  const { label, options, permission, hidden, width, frozen, align } = req.body as {
    label?: string;
    options?: string[] | null;
    permission?: PipelineColumn['permission'];
    hidden?: boolean;
    width?: number;
    frozen?: boolean;
    align?: PipelineColumn['align'];
  };
  if (
    label === undefined &&
    options === undefined &&
    permission === undefined &&
    hidden === undefined &&
    width === undefined &&
    frozen === undefined &&
    align === undefined
  ) {
    res.status(400).json({ error: 'Column heading, options, or permission updates are required.' });
    return;
  }

  if (label !== undefined) {
    if (!label.trim()) {
      res.status(400).json({ error: 'Column heading cannot be empty.' });
      return;
    }
    column.label = label.trim();
  }

  if (permission !== undefined) {
    if (permission === 'editable' || permission === 'readonly' || permission === 'hidden') {
      column.permission = permission;
      column.hidden = permission === 'hidden';
    } else {
      res.status(400).json({ error: 'Invalid column permission mode.' });
      return;
    }
  }
  if (typeof hidden === 'boolean') {
    column.hidden = hidden;
    if (hidden) column.permission = 'hidden';
    else if (column.permission === 'hidden') column.permission = 'editable';
  }
  if (typeof width === 'number' && Number.isFinite(width)) {
    column.width = Math.max(72, Math.min(640, Math.round(width)));
  }
  if (typeof frozen === 'boolean') {
    column.frozen = frozen;
  }
  if (align === 'left' || align === 'center' || align === 'right') {
    column.align = align;
  }

  if (options !== undefined) {
    if (options === null) {
      delete column.options;
    } else if (Array.isArray(options)) {
      const cleanedOpts = Array.from(
        new Set(
          options
            .filter((opt): opt is string => typeof opt === 'string')
            .map((opt) => opt.trim())
            .filter(Boolean)
        )
      ).slice(0, 50);
      if (cleanedOpts.length === 0) {
        delete column.options;
      } else {
        column.options = cleanedOpts;
      }
    }
  }

  sheet.version = (sheet.version ?? 1) + 1;
  sheet.updatedAt = new Date().toISOString();
  recordActivity(
    permission !== undefined
      ? `Updated column permission in ${sheet.name}`
      : options !== undefined && label === undefined
        ? `Updated dropdown options in ${sheet.name}`
        : `Renamed column in ${sheet.name}`,
    column.label,
    'Pipeline'
  );
  saveState(state);
  res.json(column);
});

app.delete('/api/pipeline/sheets/:sheetId/columns/:colId', (req: Request, res: Response) => {
  const sheetId = req.params.sheetId as PipelineCategoryId;
  const { colId } = req.params;
  const sheet = state.pipelineSheets[sheetId];
  if (!sheet) {
    res.status(404).json({ error: 'Pipeline sheet not found.' });
    return;
  }

  const existingCol = sheet.columns.find((c) => c.id === colId);
  if (!existingCol) {
    res.status(404).json({ error: 'Column not found.' });
    return;
  }

  if (sheet.columns.length <= 1) {
    res.status(400).json({ error: 'At least one column is required.' });
    return;
  }

  sheet.columns = sheet.columns.filter((c) => c.id !== colId);
  for (const row of sheet.rows) {
    delete row.cells[colId];
  }

  recordActivity(`Deleted column from ${sheet.name}`, existingCol.label, 'Pipeline');
  saveState(state);
  res.status(204).send();
});

function sanitizeScriptHtml(raw: string): string {
  return sanitizeScriptHtmlAllowlist(raw, 100_000);
}

function sanitizeScriptMessages(raw: unknown): ScriptMessageStep[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 16).map((item, idx) => {
    const obj = (item && typeof item === 'object' ? item : {}) as Partial<ScriptMessageStep>;
    const rawDelay = typeof obj.delayDays === 'number' && Number.isFinite(obj.delayDays)
      ? Math.max(idx === 0 ? 0 : 1, Math.min(365, Math.round(obj.delayDays)))
      : idx === 0
        ? 0
        : 3;
    const attachments: ScriptAttachment[] = Array.isArray(obj.attachments)
      ? obj.attachments.slice(0, 10).map((att, attIdx) => {
          const a = (att && typeof att === 'object' ? att : {}) as Partial<ScriptAttachment>;
          return {
            id: typeof a.id === 'string' && a.id.trim() ? a.id.trim() : `att_${idx}_${attIdx}`,
            name: typeof a.name === 'string' ? a.name.trim().slice(0, 160) : 'attachment',
            size: typeof a.size === 'number' && Number.isFinite(a.size) ? Math.max(0, a.size) : 0,
            type: typeof a.type === 'string' ? a.type.slice(0, 120) : 'application/octet-stream',
            ...(typeof a.dataUrl === 'string' && a.dataUrl.length <= 2_000_000
              ? { dataUrl: a.dataUrl }
              : {}),
          };
        })
      : [];
    const cleanSendTime =
      typeof obj.sendTime === 'string' && obj.sendTime.trim()
        ? obj.sendTime.trim().slice(0, 24)
        : undefined;
    return {
      id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : `msg_${Date.now().toString(36)}_${idx}`,
      order: idx,
      delayDays: idx === 0 ? 0 : rawDelay,
      ...(idx > 0 && cleanSendTime ? { sendTime: cleanSendTime } : {}),
      subject: typeof obj.subject === 'string' ? obj.subject.trim().slice(0, 240) : '',
      bodyHtml: typeof obj.bodyHtml === 'string' ? sanitizeScriptHtml(obj.bodyHtml) : '',
      bodyText: typeof obj.bodyText === 'string' ? obj.bodyText.slice(0, 50_000) : '',
      attachments,
      confidentialDays:
        typeof obj.confidentialDays === 'number' && Number.isFinite(obj.confidentialDays)
          ? Math.max(1, Math.min(365, Math.round(obj.confidentialDays)))
          : null,
      plainTextMode: Boolean(obj.plainTextMode),
    };
  });
}

function summarizeScriptSchedule(messages: ScriptMessageStep[], fallback?: string): string {
  if (messages.length <= 1) {
    return fallback?.trim() || 'Initial message only';
  }
  const followUps = messages.slice(1);
  const totalDays = followUps.reduce((acc, m) => acc + Math.max(1, m.delayDays), 0);
  return `${followUps.length} follow-up${followUps.length === 1 ? '' : 's'} · ${totalDays}d span`;
}

// Scripts endpoints
app.get('/api/scripts', (_req: Request, res: Response) => {
  res.json(state.scripts);
});

app.post('/api/scripts', (req: Request, res: Response) => {
  const { name, category, runtime, schedule, content, messages } =
    req.body as Partial<ManagedScript>;
  if (!name?.trim()) {
    res.status(400).json({ error: 'Script title is required.' });
    return;
  }

  const sanitizedMessages = sanitizeScriptMessages(messages);
  const fallbackContent =
    content?.trim() ||
    sanitizedMessages
      .map((m, idx) =>
        idx === 0
          ? `[Initial] ${m.subject ? `${m.subject}\n` : ''}${m.bodyText}`
          : `[Follow-up ${idx} · +${m.delayDays}d] ${m.subject ? `${m.subject}\n` : ''}${m.bodyText}`
      )
      .join('\n\n')
      .trim();

  const newScript: ManagedScript = {
    id: `scr_${Date.now().toString(36)}`,
    name: name.trim().slice(0, 160),
    category: category?.trim() || 'Email Sequence',
    runtime: runtime?.trim() || `${sanitizedMessages.length || 1} message${sanitizedMessages.length === 1 ? '' : 's'}`,
    schedule: summarizeScriptSchedule(sanitizedMessages, schedule),
    lastRun: 'Not sent yet',
    status: 'Ready',
    content: fallbackContent,
    ...(sanitizedMessages.length > 0 ? { messages: sanitizedMessages } : {}),
  };

  state.scripts = [newScript, ...state.scripts];
  recordActivity('Created script', newScript.name, 'Scripts');
  saveState(state);
  res.status(201).json(newScript);
});

app.post('/api/scripts/:id/run', (req: Request, res: Response) => {
  const { id } = req.params;
  const script = state.scripts.find((s) => s.id === id);
  if (!script) {
    res.status(404).json({ error: 'Script not found.' });
    return;
  }

  script.status = 'Ready';
  script.lastRun = formatNow();
  recordActivity('Executed script', script.name, 'Scripts');
  saveState(state);
  res.json(script);
});

app.patch('/api/scripts/:id', (req: Request, res: Response) => {
  const { id } = req.params;
  const script = state.scripts.find((s) => s.id === id);
  if (!script) {
    res.status(404).json({ error: 'Script not found.' });
    return;
  }

  const { name, status, content, schedule, messages } = req.body as Partial<ManagedScript>;
  const validStatuses: ScriptStatus[] = ['Ready', 'Running', 'Failed'];
  if (typeof name === 'string' && name.trim()) {
    script.name = name.trim().slice(0, 160);
  }
  if (status && validStatuses.includes(status)) {
    script.status = status;
  }
  if (Array.isArray(messages)) {
    const sanitizedMessages = sanitizeScriptMessages(messages);
    script.messages = sanitizedMessages;
    script.runtime = `${sanitizedMessages.length || 1} message${sanitizedMessages.length === 1 ? '' : 's'}`;
    script.schedule = summarizeScriptSchedule(sanitizedMessages, schedule);
    if (typeof content !== 'string') {
      script.content = sanitizedMessages
        .map((m, idx) =>
          idx === 0
            ? `[Initial] ${m.subject ? `${m.subject}\n` : ''}${m.bodyText}`
            : `[Follow-up ${idx} · +${m.delayDays}d] ${m.subject ? `${m.subject}\n` : ''}${m.bodyText}`
        )
        .join('\n\n')
        .trim();
    }
  }
  if (typeof content === 'string') {
    script.content = content;
  }
  if (typeof schedule === 'string' && schedule.trim() && !Array.isArray(messages)) {
    script.schedule = schedule.trim();
  }

  recordActivity('Updated script', script.name, 'Scripts');
  saveState(state);
  res.json(script);
});

app.delete('/api/scripts/:id', (req: Request, res: Response) => {
  const { id } = req.params;
  const existing = state.scripts.find((s) => s.id === id);
  if (!existing) {
    res.status(404).json({ error: 'Script not found.' });
    return;
  }
  state.scripts = state.scripts.filter((s) => s.id !== id);
  recordActivity('Removed script', existing.name, 'Scripts');
  saveState(state);
  res.status(204).send();
});

// Admin-only Gmail quota reservation inspection & manual resolution
app.get('/api/gmail-sync/accounts/:id/reservations', (req: Request, res: Response) => {
  const { id } = req.params;
  if (!gmailAccountStore.getPublic(id)) {
    res.status(404).json({ error: 'Gmail account not found.' });
    return;
  }
  const reservations = gmailAccountStore.listQuotaReservations(id);
  res.json({
    accountId: id,
    uncertainTtlHours: gmailAccountStore.getUncertainQuotaTtlHours(),
    uncertainCount: reservations.filter((r) => r.status === 'UNCERTAIN').length,
    staleUncertainCount: reservations.filter((r) => r.status === 'UNCERTAIN' && r.staleUncertain).length,
    reservations,
  });
});

app.post(
  '/api/gmail-sync/accounts/:id/reservations/:reservationId/resolve',
  async (req: Request, res: Response) => {
    const { id, reservationId } = req.params;
    const payload = (req.body ?? {}) as { status?: string; sentCount?: number };
    const rawStatus = String(payload.status || '').trim().toUpperCase();
    const status = rawStatus === 'COMPLETED' ? 'COMPLETED' : rawStatus === 'RELEASED' ? 'RELEASED' : null;
    if (!status) {
      res.status(400).json({ error: 'status must be RELEASED or COMPLETED.' });
      return;
    }
    const sentCount =
      typeof payload.sentCount === 'number' && Number.isFinite(payload.sentCount) && payload.sentCount >= 0
        ? Math.floor(payload.sentCount)
        : undefined;
    let updated;
    try {
      updated = await gmailAccountStore.resolveQuotaReservation(id, reservationId, status, {
        sentCount,
      });
    } catch (err) {
      const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code || '') : '';
      if (code === 'INVALID_TRANSITION') {
        res.status(409).json({
          error: err instanceof Error ? err.message : 'Invalid reservation status transition.',
        });
        return;
      }
      throw err;
    }
    if (!updated) {
      res.status(404).json({ error: 'Quota reservation not found.' });
      return;
    }
    const caller = getCallerUser(req);
    recordActivity(`Resolved quota reservation (${status})`, `${id}/${reservationId}`, 'Gmail Sync');
    governanceStore.recordSecurityAlert({
      type: 'quota_reservation_resolved',
      severity: 'low',
      message: `${caller?.name || 'Admin'} resolved quota reservation "${reservationId}" on account "${id}" as ${status}${sentCount !== undefined ? ` (sentCount=${sentCount})` : ''}.`,
      actorUserId: caller?.id,
      actorEmail: caller?.email,
      actorName: caller?.name,
      ip: getRequestIp(req),
      path: req.path,
      method: req.method,
      targetId: reservationId,
    });
    res.json({ ok: true, reservation: updated });
  }
);

// Profile management endpoints
function getAuthoritativeUserForProfile(req: Request): WorkspaceUser | undefined {
  const authUser = getCallerUser(req);
  if (authUser) {
    const matched = state.workspaceSettings.users.find((u) => u.id === authUser.id);
    if (matched) return matched;
  }
  return getPrimaryAdminUser();
}

function isSimpleValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

app.get('/api/profile', (req: Request, res: Response) => {
  const authUser = getCallerUser(req);
  const authRecord = authUser
    ? state.workspaceSettings.users.find((u) => u.id === authUser.id)
    : undefined;
  if (authUser && !isAdminRole(authUser.role)) {
    const safeProfile: UserProfile = {
      fullName: authRecord ? formatUserDisplayName(authRecord) : authUser.name,
      email: authRecord?.email || authUser.email,
      role: authUser.role,
      department: '',
      location: '',
      address: '',
      postalCode: '',
      timezone: 'UTC',
      phone: authRecord?.phone || '',
      bio: '',
      avatarUrl: '',
      profileUrls: [],
      emailDigest: false,
      securityAlerts: false,
      twoFactorEnabled: Boolean(authRecord?.twoFactorEnabled),
      updatedAt: '',
    };
    res.json(safeProfile);
    return;
  }
  const primaryRecord = authRecord ?? getPrimaryAdminUser();
  res.json({
    ...state.profile,
    email: primaryRecord?.email || state.profile.email,
    twoFactorEnabled: primaryRecord
      ? Boolean(primaryRecord.twoFactorEnabled)
      : Boolean(state.profile.twoFactorEnabled),
  });
});

app.put('/api/profile', (req: Request, res: Response) => {
  const body = req.body as Partial<UserProfile>;
  if (!body.fullName?.trim() || !body.email?.trim() || !body.role?.trim()) {
    res.status(400).json({ error: 'Full name, email, and role are required.' });
    return;
  }
  const nextEmail = body.email.trim().slice(0, 120);
  if (!isSimpleValidEmail(nextEmail)) {
    res.status(400).json({ error: 'Please enter a valid login email address.' });
    return;
  }

  const targetUser = getAuthoritativeUserForProfile(req);
  const prevEmail = targetUser?.email || state.profile.email;
  const emailChanged = nextEmail.toLowerCase() !== prevEmail.trim().toLowerCase();

  if (targetUser && emailChanged) {
    const conflict = state.workspaceSettings.users.some(
      (u) => u.id !== targetUser.id && u.email.trim().toLowerCase() === nextEmail.toLowerCase()
    );
    if (conflict) {
      res.status(409).json({ error: 'Another user account already uses that login email.' });
      return;
    }
    targetUser.email = nextEmail;
    sessionStore.syncUserSessionMetadata(targetUser);
    // Clear pending login challenges issued under the previous email
    pendingLoginChallenges.deleteForUser(targetUser.id);
  }

  const sanitizedUrls: ProfileUrlItem[] = Array.isArray(body.profileUrls)
    ? body.profileUrls
        .filter(
          (item): item is ProfileUrlItem =>
            Boolean(item && typeof item.url === 'string' && item.url.trim())
        )
        .slice(0, 12)
        .map((item, idx) => ({
          id: item.id?.trim() || `purl_${Date.now().toString(36)}_${idx}`,
          label: item.label?.trim().slice(0, 40) || 'Website',
          url: item.url.trim().slice(0, 240),
        }))
    : state.profile.profileUrls ?? [];

  // Never allow PUT /api/profile to blindly flip twoFactorEnabled without real TOTP verification.
  const authoritativeTwoFactor = targetUser
    ? Boolean(targetUser.twoFactorEnabled)
    : Boolean(state.profile.twoFactorEnabled);

  state.profile = {
    fullName: body.fullName.trim(),
    email: nextEmail,
    role: body.role.trim(),
    department: body.department?.trim() || state.profile.department,
    location: body.location?.trim() || '',
    address: body.address?.trim() || '',
    postalCode: body.postalCode?.trim() || '',
    timezone: body.timezone?.trim() || state.profile.timezone,
    phone: body.phone?.trim() || '',
    bio: body.bio?.trim() || '',
    avatarUrl: body.avatarUrl?.trim() || state.profile.avatarUrl,
    profileUrls: sanitizedUrls,
    emailDigest: Boolean(body.emailDigest),
    securityAlerts: Boolean(body.securityAlerts),
    twoFactorEnabled: authoritativeTwoFactor,
    updatedAt: formatNow(),
  };

  if (emailChanged) {
    recordActivity('Changed login email', `${prevEmail} → ${nextEmail}`, 'Profile Management');
    emitNotificationFromReq(req, {
      event: 'config_changed',
      title: 'Login email updated',
      message: `Primary login email changed from ${prevEmail} to ${nextEmail}.`,
      severity: 'warning',
      targetType: 'user',
      targetId: targetUser?.id,
      targetName: nextEmail,
    });
    governanceStore.recordSecurityAlert({
      type: 'login_email_changed',
      severity: 'medium',
      message: `Login email updated from "${prevEmail}" to "${nextEmail}".`,
      actorUserId: targetUser?.id,
      actorEmail: nextEmail,
      actorName: targetUser?.name || state.profile.fullName,
      ip: getRequestIp(req),
      path: req.path,
      method: req.method,
      targetId: targetUser?.id,
    });
  } else {
    recordActivity('Updated profile details', state.profile.fullName, 'Profile Management');
  }
  saveState(state);
  res.json(state.profile);
});

app.post('/api/profile/password', (req: Request, res: Response) => {
  const { currentPassword, newPassword } = req.body as {
    currentPassword?: string;
    newPassword?: string;
  };
  if (!currentPassword?.trim() || !newPassword?.trim()) {
    res.status(400).json({ error: 'Current password and new password are required.' });
    return;
  }
  if (newPassword.trim().length < 8) {
    res.status(400).json({ error: 'New password must be at least 8 characters.' });
    return;
  }
  const authUser = (req as AuthenticatedRequest).authUser;
  const userId = authUser?.id ?? getPrimaryAdminUser()?.id;
  if (!userId) {
    res.status(404).json({ error: 'User account not found.' });
    return;
  }
  const existingHash = state.userPasswordHashes?.[userId];
  const envPasscode = getEnvAdminPasscode();
  const currentValid =
    (existingHash && verifyPassword(currentPassword, existingHash)) ||
    (authUser?.role === 'Admin' && envPasscode && timingSafeEqualSecret(currentPassword, envPasscode));
  if (!currentValid) {
    res.status(403).json({ error: 'Current password is incorrect.' });
    return;
  }
  if (!state.userPasswordHashes) {
    state.userPasswordHashes = {};
  }
  state.userPasswordHashes[userId] = hashPassword(newPassword.trim());
  // Revoke other active sessions & pending 2FA login challenges for this user, then rotate cookie
  sessionStore.revokeAllSessionsForUser(userId);
  pendingLoginChallenges.deleteForUser(userId);
  if (authUser) {
    const { token } = sessionStore.createSession(authUser);
    setSessionCookie(req, res, token);
  }
  const targetEmail = authUser?.email ?? state.profile.email;
  recordActivity('Updated account password', targetEmail, 'Profile Management');
  emitNotificationFromReq(req, {
    event: 'config_changed',
    title: 'Account password changed',
    message: `Sign-in password was updated for ${targetEmail}. All other active sessions were revoked.`,
    severity: 'warning',
    targetType: 'user',
    targetId: userId,
    targetName: targetEmail,
  });
  governanceStore.recordSecurityAlert({
    type: 'password_changed',
    severity: 'medium',
    message: `Sign-in password changed for "${targetEmail}".`,
    actorUserId: userId,
    actorEmail: targetEmail,
    actorName: authUser?.name || state.profile.fullName,
    ip: getRequestIp(req),
    path: req.path,
    method: req.method,
    targetId: userId,
  });
  saveState(state);
  res.json({ updatedAt: formatNow(), message: 'Password updated.' });
});

// Self-service 2FA enrollment, verification, and disable endpoints (scoped strictly to caller)
app.post('/api/profile/2fa/setup', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  cleanupExpiredTwoFactorSessions();
  const targetUser = getAuthoritativeUserForProfile(req);
  if (!targetUser) {
    res.status(404).json({ error: 'Authenticated user account not found.' });
    return;
  }
  const issuer =
    state.workspaceSettings.brandAssets.companyDisplayName?.trim().slice(0, 60) ||
    'LedgerOps';
  const accountLabel = targetUser.email || state.profile.email || 'user@workspace';
  const secretBase32 = encodeBase32(crypto.randomBytes(20));
  const otpauthUri = `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(accountLabel)}?secret=${secretBase32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
  try {
    const qrDataUrl = await QRCode.toDataURL(otpauthUri, {
      errorCorrectionLevel: 'M',
      margin: 1,
      width: 240,
      color: { dark: '#0f172a', light: '#ffffff' },
    });
    const setupId = `2fa_${crypto.randomUUID()}`;
    pendingTwoFactorSessions.set(setupId, {
      setupId,
      secretBase32,
      issuer,
      accountLabel,
      userId: targetUser.id,
      verified: false,
      attempts: 0,
      createdAt: Date.now(),
    });
    const manualKey = secretBase32.replace(/(.{4})/g, '$1 ').trim();
    res.json({ setupId, qrDataUrl, manualKey, otpauthUri, issuer, accountLabel });
  } catch {
    res.status(500).json({ error: 'Unable to generate authenticator QR code.' });
  }
});

app.post('/api/profile/2fa/verify', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  cleanupExpiredTwoFactorSessions();
  const targetUser = getAuthoritativeUserForProfile(req);
  if (!targetUser) {
    res.status(404).json({ error: 'Authenticated user account not found.' });
    return;
  }
  const { setupId, code } = req.body as { setupId?: string; code?: string };
  if (!setupId || typeof setupId !== 'string') {
    res.status(400).json({ error: 'Authenticator setup session is missing. Please restart 2FA setup.' });
    return;
  }
  const session = pendingTwoFactorSessions.get(setupId);
  if (!session || session.userId !== targetUser.id) {
    res.status(400).json({ error: 'This 2FA setup session expired or does not match your account. Please start again.' });
    return;
  }
  if (session.verified) {
    res.status(409).json({ error: 'This 2FA setup session was already verified.' });
    return;
  }
  const cleanCode = typeof code === 'string' ? code.replace(/\s+/g, '') : '';
  if (!/^\d{6}$/.test(cleanCode)) {
    session.attempts = (session.attempts || 0) + 1;
    if (session.attempts >= TWO_FACTOR_SETUP_MAX_ATTEMPTS) {
      pendingTwoFactorSessions.delete(setupId);
      res.status(401).json({ error: 'Too many invalid verification codes. Please restart 2FA setup.' });
      return;
    }
    res.status(400).json({ error: 'Please enter the full 6-digit code from your authenticator app.' });
    return;
  }
  const matchedCounter = verifyTotpCodeWithCounter(session.secretBase32, cleanCode, 1);
  if (matchedCounter === null) {
    session.attempts = (session.attempts || 0) + 1;
    if (session.attempts >= TWO_FACTOR_SETUP_MAX_ATTEMPTS) {
      pendingTwoFactorSessions.delete(setupId);
      res.status(401).json({ error: 'Too many invalid verification codes. Please restart 2FA setup.' });
      return;
    }
    res.status(400).json({ error: 'Invalid verification code. Please check your authenticator app and try again.' });
    return;
  }

  if (!state.userTwoFactorSecrets) state.userTwoFactorSecrets = {};
  session.verified = true;
  session.verifiedCounter = matchedCounter;
  targetUser.twoFactorEnabled = true;
  state.userTwoFactorSecrets[targetUser.id] = encryptTotpSecret(session.secretBase32);
  if (targetUser.id === getPrimaryAdminUser()?.id || isAdminRole(normalizeAppRole(targetUser.role))) {
    state.profile.twoFactorEnabled = true;
  }
  pendingTwoFactorSessions.delete(setupId);
  pendingLoginChallenges.deleteForUser(targetUser.id);
  await twoFactorReplayGuard.clearUser(targetUser.id);
  await twoFactorReplayGuard.claimCounterAtomic(targetUser.id, matchedCounter);
  recordActivity('Enabled 2FA authenticator', targetUser.email, 'Profile Management');
  emitNotificationFromReq(req, {
    event: 'config_changed',
    title: 'Two-factor authentication enabled',
    message: `TOTP authenticator verification was enabled for ${targetUser.email}.`,
    severity: 'info',
    targetType: 'user',
    targetId: targetUser.id,
    targetName: targetUser.email,
  });
  governanceStore.recordSecurityAlert({
    type: 'two_factor_enabled',
    severity: 'low',
    message: `Two-factor authentication enabled for "${targetUser.email}".`,
    actorUserId: targetUser.id,
    actorEmail: targetUser.email,
    actorName: targetUser.name,
    ip: getRequestIp(req),
    path: req.path,
    method: req.method,
    targetId: targetUser.id,
  });
  saveState(state);
  res.json({ verified: true, twoFactorEnabled: true, user: targetUser });
});

app.post('/api/profile/2fa/disable', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  const targetUser = getAuthoritativeUserForProfile(req);
  if (!targetUser) {
    res.status(404).json({ error: 'Authenticated user account not found.' });
    return;
  }
  const { currentPassword, code } = (req.body ?? {}) as { currentPassword?: string; code?: string };
  let authorized = false;

  if (typeof currentPassword === 'string' && currentPassword.trim().length > 0) {
    const existingHash = state.userPasswordHashes?.[targetUser.id];
    const envPasscode = getEnvAdminPasscode();
    const isAdmin = isAdminRole(normalizeAppRole(targetUser.role));
    authorized = Boolean(
      (existingHash && verifyPassword(currentPassword, existingHash)) ||
        (isAdmin && envPasscode && timingSafeEqualSecret(currentPassword, envPasscode))
    );
  }
  if (!authorized && typeof code === 'string' && /^\d{6}$/.test(code.replace(/\s+/g, ''))) {
    const decrypted = readDecryptedTotpSecret(state.userTwoFactorSecrets?.[targetUser.id]);
    if (decrypted.ok) {
      const matched = verifyTotpCodeWithCounter(decrypted.secret, code.replace(/\s+/g, ''), 1);
      if (matched !== null) {
        const claimed = await twoFactorReplayGuard.claimCounterAtomic(targetUser.id, matched);
        authorized = claimed.accepted;
      }
    }
  }
  if (!authorized) {
    governanceStore.recordSecurityAlert({
      type: 'two_factor_failure',
      severity: 'medium',
      message: `Failed attempt to disable 2FA for "${targetUser.email}" (invalid password or OTP).`,
      actorUserId: targetUser.id,
      actorEmail: targetUser.email,
      actorName: targetUser.name,
      ip: getRequestIp(req),
      path: req.path,
      method: req.method,
      targetId: targetUser.id,
    });
    res.status(403).json({
      error: 'Enter your current password or a valid 6-digit authenticator code to disable 2FA.',
    });
    return;
  }

  targetUser.twoFactorEnabled = false;
  if (state.userTwoFactorSecrets) {
    delete state.userTwoFactorSecrets[targetUser.id];
  }
  if (targetUser.id === getPrimaryAdminUser()?.id || isAdminRole(normalizeAppRole(targetUser.role))) {
    state.profile.twoFactorEnabled = false;
  }
  pendingLoginChallenges.deleteForUser(targetUser.id);
  await twoFactorReplayGuard.clearUser(targetUser.id);
  recordActivity('Disabled 2FA authenticator', targetUser.email, 'Profile Management');
  emitNotificationFromReq(req, {
    event: 'config_changed',
    title: 'Two-factor authentication disabled',
    message: `TOTP authenticator verification was disabled for ${targetUser.email}.`,
    severity: 'warning',
    targetType: 'user',
    targetId: targetUser.id,
    targetName: targetUser.email,
  });
  governanceStore.recordSecurityAlert({
    type: 'two_factor_disabled',
    severity: 'high',
    message: `Two-factor authentication was disabled for "${targetUser.email}".`,
    actorUserId: targetUser.id,
    actorEmail: targetUser.email,
    actorName: targetUser.name,
    ip: getRequestIp(req),
    path: req.path,
    method: req.method,
    targetId: targetUser.id,
  });
  saveState(state);
  res.json({ ok: true, twoFactorEnabled: false, user: targetUser });
});

function sanitizeApiTokenForResponse(tok: ApiAccessToken): Omit<ApiAccessToken, 'tokenValue' | 'tokenHash'> {
  const { tokenValue: _raw, tokenHash: _hash, ...safe } = tok;
  return safe;
}

function sanitizeWorkspaceSettingsForResponse(ws: WorkspaceAdminSettings): WorkspaceAdminSettings {
  return {
    ...ws,
    apiTokens: Array.isArray(ws.apiTokens)
      ? ws.apiTokens.map((t) => sanitizeApiTokenForResponse(t))
      : [],
  };
}

// Workspace Admin Settings endpoints
app.get('/api/workspace-settings', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.json(sanitizeWorkspaceSettingsForResponse(state.workspaceSettings));
});

app.put('/api/workspace-settings/general', (req: Request, res: Response) => {
  const body = req.body as Partial<WorkspaceGeneralSettings>;
  if (!body.workspaceName?.trim() || !body.supportEmail?.trim()) {
    res.status(400).json({ error: 'Workspace name and support email are required.' });
    return;
  }
  const currencies: Array<WorkspaceGeneralSettings['defaultCurrency']> = ['USD', 'EUR', 'GBP', 'CAD'];
  const dateFormats: Array<WorkspaceGeneralSettings['dateFormat']> = ['YYYY-MM-DD', 'MM/DD/YYYY', 'DD/MM/YYYY'];
  const fiscalMonths: Array<WorkspaceGeneralSettings['fiscalYearStart']> = ['January', 'April', 'July', 'October'];

  state.workspaceSettings.general = {
    workspaceName: body.workspaceName.trim().slice(0, 100),
    supportEmail: body.supportEmail.trim().slice(0, 120),
    defaultCurrency: body.defaultCurrency && currencies.includes(body.defaultCurrency) ? body.defaultCurrency : 'USD',
    dateFormat: body.dateFormat && dateFormats.includes(body.dateFormat) ? body.dateFormat : 'YYYY-MM-DD',
    fiscalYearStart: body.fiscalYearStart && fiscalMonths.includes(body.fiscalYearStart) ? body.fiscalYearStart : 'January',
    updatedAt: formatNow(),
  };
  recordActivity('Updated general settings', state.workspaceSettings.general.workspaceName, 'Profile Management');
  saveState(state);
  res.json(state.workspaceSettings.general);
});

app.put('/api/workspace-settings/brand-assets', (req: Request, res: Response) => {
  const body = req.body as Partial<WorkspaceBrandAssets>;
  if (!body.companyDisplayName?.trim()) {
    res.status(400).json({ error: 'Company name is required.' });
    return;
  }
  const hexRegex = /^#[0-9a-fA-F]{6}$/;
  const sanitizeImg = (val: unknown) => {
    if (typeof val !== 'string' || !val.trim()) return '';
    if (/^data:image\/[a-zA-Z0-9+.-]+;base64,[A-Za-z0-9+/=]+$/.test(val.trim())) {
      return val.trim().slice(0, 300_000);
    }
    return '';
  };
  const sanitizedSocials: BrandSocialLink[] = Array.isArray(body.socialLinks)
    ? body.socialLinks
        .filter(
          (item): item is BrandSocialLink =>
            Boolean(item && typeof item.url === 'string' && item.url.trim())
        )
        .slice(0, 12)
        .map((item, idx) => ({
          id: item.id?.trim() || `soc_${Date.now().toString(36)}_${idx}`,
          platform: item.platform?.trim().slice(0, 40) || 'Website',
          url: item.url.trim().slice(0, 240),
        }))
    : state.workspaceSettings.brandAssets.socialLinks ?? [];

  state.workspaceSettings.brandAssets = {
    companyDisplayName: body.companyDisplayName.trim().slice(0, 100),
    primaryColor: body.primaryColor && hexRegex.test(body.primaryColor) ? body.primaryColor : '#0f172a',
    accentColor: body.accentColor && hexRegex.test(body.accentColor) ? body.accentColor : '#2563eb',
    logoDataUrl: body.logoDataUrl !== undefined ? sanitizeImg(body.logoDataUrl) : state.workspaceSettings.brandAssets.logoDataUrl,
    faviconDataUrl: body.faviconDataUrl !== undefined ? sanitizeImg(body.faviconDataUrl) : state.workspaceSettings.brandAssets.faviconDataUrl,
    emailFooterText: typeof body.emailFooterText === 'string' ? body.emailFooterText.trim().slice(0, 200) : '',
    socialLinks: sanitizedSocials,
    updatedAt: formatNow(),
  };
  recordActivity('Updated brand assets', state.workspaceSettings.brandAssets.companyDisplayName, 'Profile Management');
  saveState(state);
  res.json(state.workspaceSettings.brandAssets);
});

app.post('/api/workspace-settings/email-accounts', (req: Request, res: Response) => {
  const { provider, displayName, email, syncScope } = req.body as {
    provider?: EmailAccountProvider;
    displayName?: string;
    email?: string;
    syncScope?: string;
  };
  if (!displayName?.trim() || !email?.trim()) {
    res.status(400).json({ error: 'Account name and email address are required.' });
    return;
  }
  const cleanEmail = email.trim().toLowerCase();
  if (
    state.workspaceSettings.connectedEmailAccounts.some(
      (a) => a.email.toLowerCase() === cleanEmail && a.provider === provider
    )
  ) {
    res.status(400).json({ error: 'This email account is already connected for that provider.' });
    return;
  }
  const validProviders: EmailAccountProvider[] = ['Gmail', 'Google Workspace', 'Outlook'];
  const account: ConnectedEmailAccount = {
    id: `mail_${Date.now().toString(36)}`,
    provider: provider && validProviders.includes(provider) ? provider : 'Gmail',
    displayName: displayName.trim().slice(0, 80),
    email: email.trim().slice(0, 120),
    syncScope: syncScope?.trim().slice(0, 60) || 'Inbox & Sent',
    status: 'Connected',
    connectedAt: formatToday(),
    lastSyncAt: formatNow(),
  };
  state.workspaceSettings.connectedEmailAccounts = [
    account,
    ...state.workspaceSettings.connectedEmailAccounts,
  ];
  recordActivity(`Connected ${account.provider} account`, account.email, 'Profile Management');
  saveState(state);
  res.status(201).json(account);
});

app.patch('/api/workspace-settings/email-accounts/:id', (req: Request, res: Response) => {
  const account = state.workspaceSettings.connectedEmailAccounts.find((a) => a.id === req.params.id);
  if (!account) {
    res.status(404).json({ error: 'Connected account not found.' });
    return;
  }
  const { status, syncNow, syncScope } = req.body as {
    status?: EmailAccountStatus;
    syncNow?: boolean;
    syncScope?: string;
  };
  const validStatuses: EmailAccountStatus[] = ['Connected', 'Needs Reauth', 'Paused'];
  if (status && validStatuses.includes(status)) {
    account.status = status;
  }
  if (typeof syncScope === 'string' && syncScope.trim()) {
    account.syncScope = syncScope.trim().slice(0, 60);
  }
  if (syncNow) {
    account.lastSyncAt = formatNow();
    account.status = 'Connected';
  }
  saveState(state);
  res.json(account);
});

app.delete('/api/workspace-settings/email-accounts/:id', (req: Request, res: Response) => {
  const existing = state.workspaceSettings.connectedEmailAccounts.find((a) => a.id === req.params.id);
  if (!existing) {
    res.status(404).json({ error: 'Connected account not found.' });
    return;
  }
  state.workspaceSettings.connectedEmailAccounts = state.workspaceSettings.connectedEmailAccounts.filter(
    (a) => a.id !== req.params.id
  );
  recordActivity(`Disconnected ${existing.provider} account`, existing.email, 'Profile Management');
  saveState(state);
  res.status(204).send();
});

// RFC 4648 Base32 & RFC 6238 TOTP helpers are provided by ./server/twoFactor.ts
interface PendingTwoFactorSession {
  setupId: string;
  secretBase32: string;
  issuer: string;
  accountLabel: string;
  userId?: string;
  verified: boolean;
  verifiedCounter?: number;
  attempts: number;
  createdAt: number;
}

const pendingTwoFactorSessions = new Map<string, PendingTwoFactorSession>();
const TWO_FACTOR_SESSION_TTL_MS = 15 * 60 * 1000;
const TWO_FACTOR_SETUP_MAX_ATTEMPTS = 5;

function cleanupExpiredTwoFactorSessions(): void {
  const cutoff = Date.now() - TWO_FACTOR_SESSION_TTL_MS;
  for (const [id, session] of pendingTwoFactorSessions.entries()) {
    if (session.createdAt < cutoff) {
      pendingTwoFactorSessions.delete(id);
    }
  }
}

app.post('/api/workspace-settings/users/2fa/setup', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  cleanupExpiredTwoFactorSessions();
  const { userId, email, accountName } = req.body as {
    userId?: string;
    email?: string;
    accountName?: string;
  };
  if (userId !== undefined && userId !== null && String(userId).trim() !== '') {
    const cleanUid = String(userId).trim();
    const target = state.workspaceSettings.users.find((u) => u.id === cleanUid);
    if (!target) {
      res.status(404).json({ error: 'Target user not found for 2FA setup.' });
      return;
    }
  }
  const existingUser = userId
    ? state.workspaceSettings.users.find((u) => u.id === userId)
    : undefined;
  const issuer =
    state.workspaceSettings.brandAssets.companyDisplayName?.trim().slice(0, 60) ||
    'LedgerOps';
  const accountLabel =
    email?.trim() ||
    existingUser?.email ||
    accountName?.trim() ||
    'user@workspace';
  const secretBase32 = encodeBase32(crypto.randomBytes(20));
  const otpauthUri = `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(accountLabel)}?secret=${secretBase32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;

  try {
    const qrDataUrl = await QRCode.toDataURL(otpauthUri, {
      errorCorrectionLevel: 'M',
      margin: 1,
      width: 240,
      color: {
        dark: '#0f172a',
        light: '#ffffff',
      },
    });
    const setupId = `2fa_${crypto.randomUUID()}`;
    pendingTwoFactorSessions.set(setupId, {
      setupId,
      secretBase32,
      issuer,
      accountLabel,
      userId: existingUser?.id,
      verified: false,
      attempts: 0,
      createdAt: Date.now(),
    });
    const manualKey = secretBase32.replace(/(.{4})/g, '$1 ').trim();
    res.json({
      setupId,
      qrDataUrl,
      manualKey,
      otpauthUri,
      issuer,
      accountLabel,
    });
  } catch {
    res.status(500).json({ error: 'Unable to generate authenticator QR code.' });
  }
});

app.post('/api/workspace-settings/users/2fa/verify', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  cleanupExpiredTwoFactorSessions();
  const { setupId, code } = req.body as {
    setupId?: string;
    code?: string;
  };
  if (!setupId || typeof setupId !== 'string') {
    res.status(400).json({ error: 'Authenticator setup session is missing. Please restart 2FA setup.' });
    return;
  }
  const session = pendingTwoFactorSessions.get(setupId);
  if (!session) {
    res.status(400).json({ error: 'This 2FA setup session expired. Please toggle 2FA again to generate a new QR code.' });
    return;
  }
  if (session.verified) {
    res.status(409).json({ error: 'This 2FA setup session was already verified.' });
    return;
  }
  const cleanCode = typeof code === 'string' ? code.replace(/\s+/g, '') : '';
  if (!/^\d{6}$/.test(cleanCode)) {
    session.attempts = (session.attempts || 0) + 1;
    if (session.attempts >= TWO_FACTOR_SETUP_MAX_ATTEMPTS) {
      pendingTwoFactorSessions.delete(setupId);
      res.status(401).json({
        error: 'Too many invalid verification codes. Please restart 2FA setup.',
      });
      return;
    }
    res.status(400).json({ error: 'Please enter the full 6-digit code from Google Authenticator.' });
    return;
  }
  const matchedCounter = verifyTotpCodeWithCounter(session.secretBase32, cleanCode, 1);
  if (matchedCounter === null) {
    session.attempts = (session.attempts || 0) + 1;
    if (session.attempts >= TWO_FACTOR_SETUP_MAX_ATTEMPTS) {
      pendingTwoFactorSessions.delete(setupId);
      res.status(401).json({
        error: 'Too many invalid verification codes. Please restart 2FA setup.',
      });
      return;
    }
    res.status(400).json({
      error: 'Invalid verification code. Please check Google Authenticator and try again.',
    });
    return;
  }

  session.verified = true;
  session.verifiedCounter = matchedCounter;
  if (!state.userTwoFactorSecrets) {
    state.userTwoFactorSecrets = {};
  }

  if (session.userId) {
    const user = state.workspaceSettings.users.find((u) => u.id === session.userId);
    if (!user) {
      pendingTwoFactorSessions.delete(setupId);
      res.status(404).json({ error: 'Target user no longer exists for 2FA setup.' });
      return;
    }
    user.twoFactorEnabled = true;
    state.userTwoFactorSecrets[user.id] = encryptTotpSecret(session.secretBase32);
    if (user.id === getPrimaryAdminUser()?.id || user.id === getCallerUser(req)?.id) {
      state.profile.twoFactorEnabled = true;
    }
    pendingTwoFactorSessions.delete(setupId);
    pendingLoginChallenges.deleteForUser(user.id);
    // Record the enrollment verification counter so the setup code cannot be replayed on first login
    await twoFactorReplayGuard.clearUser(user.id);
    await twoFactorReplayGuard.claimCounterAtomic(user.id, matchedCounter);
    recordActivity('Connected 2FA authenticator', user.email, 'Profile Management');
    emitNotificationFromReq(req, {
      event: 'config_changed',
      title: 'Two-factor authentication enabled',
      message: `TOTP authenticator verification was enabled for ${user.email}.`,
      severity: 'info',
      targetType: 'user',
      targetId: user.id,
      targetName: user.email,
    });
    saveState(state);
    res.json({ verified: true, setupId, user });
    return;
  }

  res.json({ verified: true, setupId });
});

app.post('/api/workspace-settings/users', async (req: Request, res: Response) => {
  const { name, surname, email, phone, role, password, enabled, status, twoFactorEnabled, twoFactorSetupId } = req.body as {
    name?: string;
    surname?: string;
    email?: string;
    phone?: string;
    role?: WorkspaceUserRole;
    password?: string;
    enabled?: boolean;
    status?: WorkspaceUserStatus;
    twoFactorEnabled?: boolean;
    twoFactorSetupId?: string;
  };
  if (!name?.trim() || !email?.trim()) {
    res.status(400).json({ error: 'Name and email address are required.' });
    return;
  }
  if (password && password.trim().length > 0 && password.trim().length < 6) {
    res.status(400).json({ error: 'Password must be at least 6 characters.' });
    return;
  }
  const cleanEmail = email.trim().toLowerCase();
  if (state.workspaceSettings.users.some((u) => u.email.toLowerCase() === cleanEmail)) {
    res.status(400).json({ error: 'A user with this email already exists.' });
    return;
  }
  const validRoles: WorkspaceUserRole[] = ['Administrator', 'Owner', 'Admin', 'Editor', 'Viewer'];
  const validStatuses: WorkspaceUserStatus[] = ['Active', 'Invited', 'Suspended', 'Disabled'];
  const resolvedStatus: WorkspaceUserStatus =
    status && validStatuses.includes(status)
      ? status
      : enabled === false
        ? 'Disabled'
        : 'Active';
  const isEnabled =
    enabled !== undefined
      ? Boolean(enabled) && resolvedStatus !== 'Disabled' && resolvedStatus !== 'Suspended'
      : resolvedStatus !== 'Disabled' && resolvedStatus !== 'Suspended';
  const userId = `usr_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`;

  let resolvedTwoFactor = false;
  if (twoFactorSetupId) {
    const setupSession = pendingTwoFactorSessions.get(twoFactorSetupId);
    if (!setupSession || !setupSession.verified || setupSession.userId) {
      res.status(400).json({
        error: 'Invalid, expired, or mismatched 2FA setup session for this new user.',
      });
      return;
    }
    if (!state.userTwoFactorSecrets) {
      state.userTwoFactorSecrets = {};
    }
    state.userTwoFactorSecrets[userId] = encryptTotpSecret(setupSession.secretBase32);
    pendingTwoFactorSessions.delete(twoFactorSetupId);
    await twoFactorReplayGuard.clearUser(userId);
    if (typeof setupSession.verifiedCounter === 'number') {
      await twoFactorReplayGuard.claimCounterAtomic(userId, setupSession.verifiedCounter);
    }
    resolvedTwoFactor = true;
  } else if (twoFactorEnabled) {
    res.status(400).json({
      error: 'Complete authenticator setup verification before enabling 2FA.',
    });
    return;
  }

  const user: WorkspaceUser = {
    id: userId,
    name: name.trim().slice(0, 60),
    surname: surname?.trim().slice(0, 60) || '',
    email: email.trim().slice(0, 120),
    phone: phone?.trim().slice(0, 40) || '',
    role: role && validRoles.includes(role) ? role : 'Editor',
    status: resolvedStatus,
    enabled: isEnabled,
    twoFactorEnabled: resolvedTwoFactor,
    addedAt: formatToday(),
    createdAt: formatNowWithSeconds(),
  };
  state.workspaceSettings.users = [user, ...state.workspaceSettings.users];
  if (password && password.trim().length >= 6) {
    if (!state.userPasswordHashes) state.userPasswordHashes = {};
    state.userPasswordHashes[userId] = hashPassword(password.trim());
  }
  recordActivity('Added workspace user', user.email, 'Profile Management');
  saveState(state);
  res.status(201).json(user);
});

function isActiveAdminUser(u: WorkspaceUser): boolean {
  return Boolean(
    u.enabled && u.status !== 'Disabled' && u.status !== 'Suspended' && isAdminRole(normalizeAppRole(u.role))
  );
}

function countActiveAdminUsers(excludeUserId?: string): number {
  return state.workspaceSettings.users.filter(
    (u) => (!excludeUserId || u.id !== excludeUserId) && isActiveAdminUser(u)
  ).length;
}

app.patch('/api/workspace-settings/users/:id', async (req: Request, res: Response) => {
  const user = state.workspaceSettings.users.find((u) => u.id === req.params.id);
  if (!user) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  const caller = getCallerUser(req);
  const { name, surname, email, phone, role, status, enabled, twoFactorEnabled, twoFactorSetupId, password } = req.body as {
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
  };
  if (password && password.trim().length > 0 && password.trim().length < 6) {
    res.status(400).json({ error: 'Password must be at least 6 characters.' });
    return;
  }
  const validRoles: WorkspaceUserRole[] = ['Administrator', 'Owner', 'Admin', 'Editor', 'Viewer'];
  const validStatuses: WorkspaceUserStatus[] = ['Active', 'Invited', 'Suspended', 'Disabled'];
  const nextRole = role && validRoles.includes(role) ? role : user.role;
  let nextEnabled = user.enabled;
  let nextStatus = user.status;
  if (typeof enabled === 'boolean') {
    nextEnabled = enabled;
    nextStatus = enabled ? 'Active' : 'Disabled';
  } else if (status && validStatuses.includes(status)) {
    nextStatus = status;
    nextEnabled = status !== 'Disabled' && status !== 'Suspended';
  }

  const nextIsActive = nextEnabled && nextStatus !== 'Disabled' && nextStatus !== 'Suspended';
  const nextIsAdmin = isAdminRole(normalizeAppRole(nextRole));
  const isSelf = Boolean(caller && caller.id === user.id);

  if (isSelf && (!nextIsActive || !nextIsAdmin)) {
    res.status(400).json({
      error: 'You cannot disable, suspend, or demote your own active Admin account.',
    });
    return;
  }
  if (isActiveAdminUser(user) && (!nextIsActive || !nextIsAdmin) && countActiveAdminUsers(user.id) === 0) {
    res.status(400).json({
      error: 'Cannot disable, suspend, or demote the last active Admin account.',
    });
    return;
  }

  if (typeof name === 'string' && name.trim()) user.name = name.trim().slice(0, 60);
  if (typeof surname === 'string') user.surname = surname.trim().slice(0, 60);
  if (typeof email === 'string' && email.trim()) {
    const cleanEmail = email.trim().toLowerCase();
    if (
      state.workspaceSettings.users.some(
        (u) => u.id !== user.id && u.email.toLowerCase() === cleanEmail
      )
    ) {
      res.status(400).json({ error: 'Another user already uses that email address.' });
      return;
    }
    user.email = email.trim().slice(0, 120);
  }
  if (typeof phone === 'string') user.phone = phone.trim().slice(0, 40);
  const prevRole = user.role;
  const prevEnabled = user.enabled;
  const prevStatus = user.status;
  user.role = nextRole;
  user.enabled = nextEnabled;
  user.status = nextStatus;
  if (password && password.trim().length >= 6) {
    if (!state.userPasswordHashes) state.userPasswordHashes = {};
    state.userPasswordHashes[user.id] = hashPassword(password.trim());
    sessionStore.revokeAllSessionsForUser(user.id);
    pendingLoginChallenges.deleteForUser(user.id);
  }
  if (!user.enabled || user.status === 'Disabled' || user.status === 'Suspended') {
    sessionStore.revokeAllSessionsForUser(user.id);
    pendingLoginChallenges.deleteForUser(user.id);
  }
  if (twoFactorSetupId) {
    const setupSession = pendingTwoFactorSessions.get(twoFactorSetupId);
    if (!setupSession || !setupSession.verified || setupSession.userId !== user.id) {
      res.status(400).json({
        error: 'Invalid, expired, or mismatched 2FA setup session for this user.',
      });
      return;
    }
    if (!state.userTwoFactorSecrets) {
      state.userTwoFactorSecrets = {};
    }
    state.userTwoFactorSecrets[user.id] = encryptTotpSecret(setupSession.secretBase32);
    pendingTwoFactorSessions.delete(twoFactorSetupId);
    user.twoFactorEnabled = true;
    pendingLoginChallenges.deleteForUser(user.id);
    await twoFactorReplayGuard.clearUser(user.id);
    if (typeof setupSession.verifiedCounter === 'number') {
      await twoFactorReplayGuard.claimCounterAtomic(user.id, setupSession.verifiedCounter);
    }
  } else if (typeof twoFactorEnabled === 'boolean') {
    if (twoFactorEnabled) {
      const existingCheck = readDecryptedTotpSecret(state.userTwoFactorSecrets?.[user.id]);
      if (!existingCheck.ok) {
        res.status(400).json({
          error:
            existingCheck.reason === 'undecryptable'
              ? 'Stored authenticator secret cannot be decrypted with the current encryption key. Re-enroll 2FA before enabling.'
              : 'Complete authenticator setup verification before enabling 2FA.',
        });
        return;
      }
    }
    user.twoFactorEnabled = twoFactorEnabled;
    if (user.id === getPrimaryAdminUser()?.id || user.id === caller?.id) {
      state.profile.twoFactorEnabled = twoFactorEnabled;
    }
    if (!twoFactorEnabled) {
      pendingLoginChallenges.deleteForUser(user.id);
      if (state.userTwoFactorSecrets) {
        delete state.userTwoFactorSecrets[user.id];
      }
      await twoFactorReplayGuard.clearUser(user.id);
      emitNotificationFromReq(req, {
        event: 'config_changed',
        title: 'Two-factor authentication disabled',
        message: `TOTP authenticator verification was disabled for ${user.email}.`,
        severity: 'warning',
        targetType: 'user',
        targetId: user.id,
        targetName: user.email,
      });
      governanceStore.recordSecurityAlert({
        type: 'two_factor_disabled',
        severity: 'high',
        message: `Two-factor authentication was disabled for "${user.email}".`,
        actorUserId: caller?.id,
        actorEmail: caller?.email,
        actorName: caller?.name,
        ip: getRequestIp(req),
        path: req.path,
        method: req.method,
        targetId: user.id,
      });
    }
  }
  sessionStore.syncUserSessionMetadata(user);
  recordActivity('Updated workspace user', user.email, 'Profile Management');
  if (prevRole !== user.role || prevEnabled !== user.enabled || prevStatus !== user.status) {
    emitNotificationFromReq(req, {
      event: 'config_changed',
      title: 'Workspace user permissions changed',
      message: `${user.name} (${user.email}) updated: role ${prevRole} → ${user.role}, status ${prevStatus} → ${user.status}.`,
      severity: 'info',
      targetType: 'user',
      targetId: user.id,
      targetName: user.email,
    });
  }
  saveState(state);
  res.json(user);
});

app.delete('/api/workspace-settings/users/:id', async (req: Request, res: Response) => {
  const existing = state.workspaceSettings.users.find((u) => u.id === req.params.id);
  if (!existing) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  const caller = getCallerUser(req);
  if (caller && caller.id === existing.id) {
    res.status(400).json({ error: 'You cannot delete your own active Admin account.' });
    return;
  }
  if (isActiveAdminUser(existing) && countActiveAdminUsers(existing.id) === 0) {
    res.status(400).json({ error: 'Cannot delete the last active Admin account.' });
    return;
  }
  state.workspaceSettings.users = state.workspaceSettings.users.filter((u) => u.id !== req.params.id);
  if (state.userTwoFactorSecrets) {
    delete state.userTwoFactorSecrets[existing.id];
  }
  pendingLoginChallenges.deleteForUser(existing.id);
  await twoFactorReplayGuard.clearUser(existing.id);
  if (state.userPasswordHashes) {
    delete state.userPasswordHashes[existing.id];
  }
  sessionStore.revokeAllSessionsForUser(existing.id);
  gmailAccountStore.removeUserFromAllAccounts(existing.id);
  recordActivity('Removed workspace user', existing.email, 'Profile Management');
  saveState(state);
  res.status(204).send();
});

// Safe employee directory for sharing pipelines (exposes only active name, email, role)
app.get('/api/workspace-settings/users/directory', (_req: Request, res: Response) => {
  const users = state.workspaceSettings.users
    .filter((u) => u.enabled && u.status !== 'Disabled' && u.status !== 'Suspended')
    .map((u) => ({
      id: u.id,
      name: formatUserDisplayName(u),
      email: u.email,
      role: u.role,
    }));
  res.json({ ok: true, users });
});

// Employee Offboarding: disables account, revokes ALL sessions & pending 2FA challenges immediately,
// handles active in-flight campaigns (default: pause), transfers Private pipeline ownership while
// preserving originalCreator attribution, and preserves 100% of leads, campaign history & metrics.
app.post('/api/workspace-settings/users/:id/offboard', async (req: Request, res: Response) => {
  const user = state.workspaceSettings.users.find((u) => u.id === req.params.id);
  if (!user) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  const caller = getCallerUser(req);
  if (caller && caller.id === user.id) {
    res.status(400).json({ error: 'You cannot offboard your own active Admin account.' });
    return;
  }
  if (isActiveAdminUser(user) && countActiveAdminUsers(user.id) === 0) {
    res.status(400).json({ error: 'Cannot offboard the last active Admin account.' });
    return;
  }
  const body = (req.body ?? {}) as {
    reason?: string;
    reassignToUserId?: string;
    campaignAction?: 'pause' | 'cancel' | 'flag';
  };
  const campaignAction: 'pause' | 'cancel' | 'flag' =
    body.campaignAction === 'cancel' || body.campaignAction === 'flag' ? body.campaignAction : 'pause';

  let reassignTo: WorkspaceUser | undefined;
  if (typeof body.reassignToUserId === 'string' && body.reassignToUserId.trim()) {
    const targetId = body.reassignToUserId.trim();
    reassignTo = state.workspaceSettings.users.find(
      (u) =>
        u.id === targetId &&
        u.id !== user.id &&
        u.enabled &&
        u.status !== 'Disabled' &&
        u.status !== 'Suspended'
    );
    if (!reassignTo) {
      res.status(400).json({
        error: 'Reassignment target must be a different active (non-disabled, non-suspended) user.',
      });
      return;
    }
  }

  user.enabled = false;
  user.status = 'Disabled';
  user.offboardedAt = new Date().toISOString();
  if (typeof body.reason === 'string' && body.reason.trim()) {
    user.offboardedReason = body.reason.trim().slice(0, 300);
  }
  const revokedSessions = sessionStore.revokeAllSessionsForUser(user.id);
  pendingLoginChallenges.deleteForUser(user.id);
  const updatedAccounts = gmailAccountStore.removeUserFromAllAccounts(user.id, reassignTo?.id);

  let updatedPipelines = 0;
  let transferredPrivatePipelines = 0;
  for (const sheet of Object.values(state.pipelineSheets)) {
    let touched = false;
    if (Array.isArray(sheet.assignedUserIds) && sheet.assignedUserIds.includes(user.id)) {
      const next = sheet.assignedUserIds.filter((id) => id !== user.id);
      if (reassignTo && !next.includes(reassignTo.id)) {
        next.push(reassignTo.id);
      }
      sheet.assignedUserIds = next;
      touched = true;
    }
    const level = normalizePipelineAccessLevel(sheet.accessLevel);
    if (level === 'Private' && sheet.createdByUserId === user.id && reassignTo) {
      sheet.originalCreatorUserId = sheet.originalCreatorUserId || sheet.createdByUserId;
      sheet.originalCreatorName = sheet.originalCreatorName || sheet.createdByName;
      sheet.createdByUserId = reassignTo.id;
      sheet.createdByName = formatUserDisplayName(reassignTo);
      transferredPrivatePipelines += 1;
      touched = true;
    }
    if (touched) {
      sheet.updatedAt = new Date().toISOString();
      updatedPipelines += 1;
    }
  }

  // Handle active/queued campaigns attributed to this employee (best-effort; never deletes history)
  const TERMINAL_CAMPAIGN_STATUSES = new Set(['COMPLETED', 'CANCELLED', 'CANCELED', 'FAILED', 'SENT']);
  const userAttributions = governanceStore.listAttributionsForUser(user.id);
  const activeCampaigns = userAttributions.filter(
    (attr) => !TERMINAL_CAMPAIGN_STATUSES.has(String(attr.status || '').toUpperCase())
  );
  const campaignsProcessed: Array<{ accountId: string; campaignId: string; action: string }> = [];
  const campaignsFlagged: Array<{ accountId: string; campaignId: string; reason: string }> = [];
  const campaignsUnreachable: Array<{ accountId: string; campaignId: string; error: string }> = [];

  for (const attr of activeCampaigns) {
    if (campaignAction === 'flag') {
      campaignsFlagged.push({
        accountId: attr.accountId,
        campaignId: attr.campaignId,
        reason: 'Flagged for Admin review on offboarding',
      });
      continue;
    }
    const resolved = gmailAccountStore.getWithSecret(attr.accountId);
    if (!resolved) {
      campaignsUnreachable.push({
        accountId: attr.accountId,
        campaignId: attr.campaignId,
        error: 'Gmail account not found or token unavailable',
      });
      campaignsFlagged.push({
        accountId: attr.accountId,
        campaignId: attr.campaignId,
        reason: 'Manual review required (account unavailable)',
      });
      continue;
    }
    const actionName = campaignAction === 'cancel' ? 'cancelCampaign' : 'pauseCampaign';
    try {
      const upstream = await callAppsScriptEndpoint(
        resolved.account.url,
        resolved.token,
        actionName,
        { campaignId: attr.campaignId },
        { expectedEmail: resolved.account.email }
      );
      if (campaignAction === 'cancel') {
        const upCampaign = (upstream.campaign ?? {}) as Record<string, unknown>;
        const reportedSent = Number(upCampaign.sentCount ?? upstream.sentCount ?? 0);
        await gmailAccountStore.reconcileCampaignQuota(
          attr.accountId,
          attr.campaignId,
          Number.isFinite(reportedSent) && reportedSent > 0 ? reportedSent : 0,
          'CANCELLED'
        );
        governanceStore.syncCampaignMetrics({
          accountId: attr.accountId,
          campaignId: attr.campaignId,
          status: 'CANCELLED',
        });
      } else {
        governanceStore.syncCampaignMetrics({
          accountId: attr.accountId,
          campaignId: attr.campaignId,
          status: 'PAUSED',
        });
      }
      campaignsProcessed.push({
        accountId: attr.accountId,
        campaignId: attr.campaignId,
        action: campaignAction,
      });
    } catch (err) {
      const safeMsg = err instanceof Error ? redactSensitiveText(err.message) : 'Endpoint unreachable';
      campaignsUnreachable.push({
        accountId: attr.accountId,
        campaignId: attr.campaignId,
        error: safeMsg,
      });
      campaignsFlagged.push({
        accountId: attr.accountId,
        campaignId: attr.campaignId,
        reason: `Automatic ${campaignAction} failed; requires Admin review`,
      });
    }
  }

  recordActivity('Offboarded employee', user.email, 'Security');
  emitNotificationFromReq(req, {
    event: 'employee_offboarded',
    title: 'Employee offboarded',
    message: `${formatUserDisplayName(user)} (${user.email}) was disabled. Revoked ${revokedSessions} session(s), updated ${updatedAccounts} Gmail account assignment(s), updated ${updatedPipelines} pipeline(s) (${transferredPrivatePipelines} private transferred), campaigns: ${campaignsProcessed.length} ${campaignAction}(d), ${campaignsFlagged.length} flagged, ${campaignsUnreachable.length} unreachable${reassignTo ? ` (reassigned to ${reassignTo.email})` : ''}. Work and campaign history preserved.`,
    severity: campaignsUnreachable.length > 0 || campaignsFlagged.length > 0 ? 'critical' : 'warning',
    targetType: 'user',
    targetId: user.id,
    targetName: user.email,
  });
  saveState(state);
  res.json({
    ok: true,
    user,
    revokedSessions,
    updatedAccounts,
    updatedPipelines,
    transferredPrivatePipelines,
    campaignAction,
    campaignsProcessed,
    campaignsFlagged,
    campaignsUnreachable,
    reassignedTo: reassignTo ? { id: reassignTo.id, name: formatUserDisplayName(reassignTo), email: reassignTo.email } : null,
  });
});

// Governance, Performance, Owner Notifications & Security Alerts (Admin-only via isAdminOnlyConsoleRequest)
app.get('/api/governance/summary', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    unreadNotifications: governanceStore.getUnreadNotificationCount(),
    unresolvedAlerts: governanceStore.getUnresolvedAlertCount(),
  });
});

app.get('/api/governance/performance', (req: Request, res: Response) => {
  const sinceIso = typeof req.query.since === 'string' && req.query.since.trim() ? req.query.since.trim() : undefined;
  const untilIso = typeof req.query.until === 'string' && req.query.until.trim() ? req.query.until.trim() : undefined;
  const userId = typeof req.query.userId === 'string' && req.query.userId.trim() ? req.query.userId.trim() : undefined;
  const performance = governanceStore.computeEmployeePerformance({
    users: state.workspaceSettings.users,
    pipelines: Object.values(state.pipelineSheets).map((p) => ({
      id: p.id,
      createdByUserId: p.createdByUserId,
      originalCreatorUserId: p.originalCreatorUserId,
      createdByName: p.createdByName,
      createdAt: p.createdAt,
    })),
    sinceIso,
    untilIso,
    userId,
  });
  res.json({ ok: true, employees: performance });
});

app.get('/api/governance/notifications', (req: Request, res: Response) => {
  const unreadOnly = req.query.unreadOnly === 'true';
  const event = typeof req.query.event === 'string' ? req.query.event : undefined;
  const notifications = governanceStore.listNotifications({ unreadOnly, event, limit: 200 });
  res.json({
    ok: true,
    unreadCount: governanceStore.getUnreadNotificationCount(),
    settings: governanceStore.getNotificationSettings(),
    notifications,
  });
});

app.patch('/api/governance/notifications/settings', (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const settings = governanceStore.updateNotificationSettings(body);
  const caller = getCallerUser(req);
  emitNotificationFromReq(req, {
    event: 'config_changed',
    title: 'Notification settings updated',
    message: `In-app alerts: ${settings.inAppEnabled ? 'On' : 'Off'} · Email alerts: ${settings.emailEnabled ? 'On' : 'Off'}.`,
    severity: 'info',
    targetType: 'config',
    targetName: 'Owner Notifications',
  });
  governanceStore.recordSecurityAlert({
    type: 'notification_settings_changed',
    severity: 'low',
    message: `Owner notification settings updated (in-app: ${settings.inAppEnabled ? 'enabled' : 'disabled'}, email: ${settings.emailEnabled ? 'enabled' : 'disabled'}).`,
    actorUserId: caller?.id,
    actorEmail: caller?.email,
    actorName: caller?.name,
    ip: getRequestIp(req),
    path: req.path,
    method: req.method,
  });
  res.json({ ok: true, settings });
});

app.post('/api/governance/notifications/test-email', async (req: Request, res: Response) => {
  try {
    const settings = governanceStore.getNotificationSettings();
    if (!settings.senderAccountId || !settings.recipientEmail) {
      res.status(400).json({ error: 'Select a sender Gmail account and enter a recipient email first.' });
      return;
    }
    await dispatchOwnerEmailAlert({
      senderAccountId: settings.senderAccountId,
      recipientEmail: settings.recipientEmail,
      subject: '[LedgerOps Alert] Test Notification',
      body: 'This is a test owner alert email from your LedgerOps console.',
    });
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? redactSensitiveText(err.message) : 'Test email failed.' });
  }
});

app.post('/api/governance/notifications/:id/read', (req: Request, res: Response) => {
  const updated = governanceStore.markNotificationRead(String(req.params.id || ''));
  if (!updated) {
    res.status(404).json({ error: 'Notification not found.' });
    return;
  }
  res.json({ ok: true, notification: updated });
});

app.post('/api/governance/notifications/read-all', (_req: Request, res: Response) => {
  const updated = governanceStore.markAllNotificationsRead();
  res.json({ ok: true, updated });
});

app.get('/api/governance/security-alerts', (req: Request, res: Response) => {
  const unresolvedOnly = req.query.unresolvedOnly === 'true';
  const severity = typeof req.query.severity === 'string' ? req.query.severity : undefined;
  const type = typeof req.query.type === 'string' ? req.query.type : undefined;
  const alerts = governanceStore.listSecurityAlerts({ unresolvedOnly, severity, type, limit: 200 });
  res.json({
    ok: true,
    unresolvedCount: governanceStore.getUnresolvedAlertCount(),
    alerts,
  });
});

app.post('/api/governance/security-alerts/:id/resolve', (req: Request, res: Response) => {
  const updated = governanceStore.resolveSecurityAlert(String(req.params.id || ''));
  if (!updated) {
    res.status(404).json({ error: 'Security alert not found.' });
    return;
  }
  res.json({ ok: true, alert: updated });
});

app.post('/api/governance/security-alerts/resolve-all', (_req: Request, res: Response) => {
  const updated = governanceStore.resolveAllSecurityAlerts();
  res.json({ ok: true, updated });
});

function computeExpirationLabel(validity: TokenValidityOption): string {
  if (validity === 'Forever') return 'Never';
  const days = validity === '30 days' ? 30 : validity === '7 days' ? 7 : 1;
  const date = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

app.post('/api/workspace-settings/tokens', (req: Request, res: Response) => {
  const { name, validity, scopes } = req.body as {
    name?: string;
    validity?: TokenValidityOption;
    scopes?: string[];
  };
  const validOptions: TokenValidityOption[] = ['Forever', '30 days', '7 days', '1 day'];
  const chosenValidity: TokenValidityOption =
    validity && validOptions.includes(validity) ? validity : 'Forever';

  const rawHex = crypto.randomBytes(20).toString('hex');
  const plainToken = `lops_live_${rawHex}`;
  const prefix = `lops_live_${rawHex.slice(0, 4)}...${rawHex.slice(-4)}`;
  const cleanedScopes = Array.isArray(scopes)
    ? scopes.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 10)
    : ['pipeline:read', 'pipeline:write'];

  const today = formatToday();
  const effectiveName = name?.trim()
    ? name.trim().slice(0, 80)
    : `Token created at ${today}`;

  const token: ApiAccessToken = {
    id: `tok_${Date.now().toString(36)}`,
    name: effectiveName,
    prefix,
    tokenHash: hashSecret(plainToken),
    validity: chosenValidity,
    expirationLabel: computeExpirationLabel(chosenValidity),
    scopes: cleanedScopes.length > 0 ? cleanedScopes : ['pipeline:read'],
    createdAt: today,
    lastUsedAt: 'Never used',
    status: 'Active',
  };
  state.workspaceSettings.apiTokens = [token, ...state.workspaceSettings.apiTokens];
  recordActivity('Generated API access token', token.name, 'Profile Management');
  saveState(state);
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.status(201).json({ token: sanitizeApiTokenForResponse(token), plainToken });
});

app.patch('/api/workspace-settings/tokens/:id', (req: Request, res: Response) => {
  const token = state.workspaceSettings.apiTokens.find((t) => t.id === req.params.id);
  if (!token) {
    res.status(404).json({ error: 'API token not found.' });
    return;
  }
  const { name, status } = req.body as { name?: string; status?: 'Active' | 'Revoked' };
  if (typeof name === 'string' && name.trim()) {
    token.name = name.trim().slice(0, 80);
  }
  if (status === 'Active' || status === 'Revoked') {
    token.status = status;
  }
  saveState(state);
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.json(sanitizeApiTokenForResponse(token));
});

app.post('/api/workspace-settings/tokens/:id/revoke', (req: Request, res: Response) => {
  const token = state.workspaceSettings.apiTokens.find((t) => t.id === req.params.id);
  if (!token) {
    res.status(404).json({ error: 'API token not found.' });
    return;
  }
  token.status = 'Revoked';
  recordActivity('Revoked API access token', token.name, 'Profile Management');
  saveState(state);
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.json(sanitizeApiTokenForResponse(token));
});

app.delete('/api/workspace-settings/tokens/:id', (req: Request, res: Response) => {
  const existing = state.workspaceSettings.apiTokens.find((t) => t.id === req.params.id);
  if (!existing) {
    res.status(404).json({ error: 'API token not found.' });
    return;
  }
  state.workspaceSettings.apiTokens = state.workspaceSettings.apiTokens.filter((t) => t.id !== req.params.id);
  recordActivity('Deleted API access token', existing.name, 'Profile Management');
  saveState(state);
  res.status(204).send();
});

app.post('/api/workspace-settings/events', (req: Request, res: Response) => {
  const { name, key, category, description } = req.body as Partial<CustomEventDefinition>;
  if (!name?.trim() || !key?.trim()) {
    res.status(400).json({ error: 'Event name and event key are required.' });
    return;
  }
  const cleanKey = key.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '_').slice(0, 80);
  if (state.workspaceSettings.customEvents.some((e) => e.key === cleanKey)) {
    res.status(400).json({ error: 'An event with this key already exists.' });
    return;
  }
  const event: CustomEventDefinition = {
    id: `evt_${Date.now().toString(36)}`,
    name: name.trim().slice(0, 80),
    key: cleanKey,
    category: category?.trim().slice(0, 40) || 'Custom',
    description: description?.trim().slice(0, 240) || '',
    enabled: true,
    updatedAt: formatToday(),
  };
  state.workspaceSettings.customEvents = [event, ...state.workspaceSettings.customEvents];
  recordActivity('Created custom event', event.key, 'Profile Management');
  saveState(state);
  res.status(201).json(event);
});

app.patch('/api/workspace-settings/events/:id', (req: Request, res: Response) => {
  const event = state.workspaceSettings.customEvents.find((e) => e.id === req.params.id);
  if (!event) {
    res.status(404).json({ error: 'Custom event not found.' });
    return;
  }
  const { enabled, name, description } = req.body as Partial<CustomEventDefinition>;
  if (typeof enabled === 'boolean') event.enabled = enabled;
  if (typeof name === 'string' && name.trim()) event.name = name.trim().slice(0, 80);
  if (typeof description === 'string') event.description = description.trim().slice(0, 240);
  event.updatedAt = formatToday();
  saveState(state);
  res.json(event);
});

app.delete('/api/workspace-settings/events/:id', (req: Request, res: Response) => {
  const existing = state.workspaceSettings.customEvents.find((e) => e.id === req.params.id);
  if (!existing) {
    res.status(404).json({ error: 'Custom event not found.' });
    return;
  }
  state.workspaceSettings.customEvents = state.workspaceSettings.customEvents.filter((e) => e.id !== req.params.id);
  recordActivity('Deleted custom event', existing.key, 'Profile Management');
  saveState(state);
  res.status(204).send();
});

app.post('/api/workspace-settings/webhooks', async (req: Request, res: Response) => {
  const { name, url, events } = req.body as Partial<WebhookEndpoint>;
  if (!name?.trim() || !url?.trim()) {
    res.status(400).json({ error: 'Webhook name and endpoint URL are required.' });
    return;
  }
  const validation = await validateWebhookUrlWithDns(url.trim(), { allowLocalInDev: false });
  if (!validation.valid || !validation.url) {
    res.status(400).json({ error: validation.error || 'Webhook URL is not permitted.' });
    return;
  }
  const parsedUrl = validation.url;
  const secretSuffix = crypto.randomBytes(2).toString('hex');
  const webhook: WebhookEndpoint = {
    id: `wh_${Date.now().toString(36)}`,
    name: name.trim().slice(0, 80),
    url: parsedUrl.toString(),
    events: Array.isArray(events) && events.length > 0 ? events.slice(0, 15) : ['*'],
    active: true,
    secretMask: `whsec_••••${secretSuffix}`,
    updatedAt: formatToday(),
  };
  state.workspaceSettings.webhooks = [webhook, ...state.workspaceSettings.webhooks];
  recordActivity('Added webhook endpoint', webhook.name, 'Profile Management');
  saveState(state);
  res.status(201).json(webhook);
});

app.patch('/api/workspace-settings/webhooks/:id', (req: Request, res: Response) => {
  const webhook = state.workspaceSettings.webhooks.find((w) => w.id === req.params.id);
  if (!webhook) {
    res.status(404).json({ error: 'Webhook not found.' });
    return;
  }
  const { active, events } = req.body as Partial<WebhookEndpoint>;
  if (typeof active === 'boolean') webhook.active = active;
  if (Array.isArray(events) && events.length > 0) webhook.events = events.slice(0, 15);
  webhook.updatedAt = formatToday();
  saveState(state);
  res.json(webhook);
});

app.delete('/api/workspace-settings/webhooks/:id', (req: Request, res: Response) => {
  const existing = state.workspaceSettings.webhooks.find((w) => w.id === req.params.id);
  if (!existing) {
    res.status(404).json({ error: 'Webhook not found.' });
    return;
  }
  state.workspaceSettings.webhooks = state.workspaceSettings.webhooks.filter((w) => w.id !== req.params.id);
  recordActivity('Deleted webhook endpoint', existing.name, 'Profile Management');
  saveState(state);
  res.status(204).send();
});

app.put('/api/workspace-settings/connected-store', (req: Request, res: Response) => {
  const body = req.body as Partial<ConnectedStoreSettings> & { syncNow?: boolean };
  const validProviders: Array<ConnectedStoreSettings['provider']> = [
    'Shopify',
    'WooCommerce',
    'Stripe Commerce',
    'Custom Storefront',
  ];
  if (!body.storeName?.trim() || !body.storeDomain?.trim()) {
    res.status(400).json({ error: 'Store name and domain are required.' });
    return;
  }
  state.workspaceSettings.connectedStore = {
    provider: body.provider && validProviders.includes(body.provider) ? body.provider : 'Shopify',
    storeName: body.storeName.trim().slice(0, 100),
    storeDomain: body.storeDomain.trim().slice(0, 150),
    syncInventory: Boolean(body.syncInventory),
    syncOrders: Boolean(body.syncOrders),
    connected: Boolean(body.connected),
    lastSyncedAt: body.syncNow ? formatNow() : state.workspaceSettings.connectedStore.lastSyncedAt,
  };
  recordActivity('Updated connected store', state.workspaceSettings.connectedStore.storeName, 'Profile Management');
  saveState(state);
  res.json(state.workspaceSettings.connectedStore);
});

async function prebuildWordPressPluginZip(): Promise<void> {
  try {
    const wpPluginDir = path.resolve(__dirname, 'integrations', 'wordpress-plugin', 'ledgerops-connector');
    const wpPluginZipOut = path.resolve(__dirname, 'integrations', 'wordpress-plugin', 'ledgerops-connector.zip');
    if (fs.existsSync(wpPluginDir)) {
      await writeDirectoryZipFiles(wpPluginDir, 'ledgerops-connector', [wpPluginZipOut]);
    }
  } catch (zipErr) {
    console.warn('Unable to pre-build WordPress plugin ZIP:', zipErr);
  }
}
void prebuildWordPressPluginZip();

app.use(
  createIntegrationsRouter(
    {
      getStore: () => {
        if (!state.integrationEngine) {
          state.integrationEngine = createDefaultIntegrationState();
        }
        return state.integrationEngine;
      },
      getAccounts: () => state.accounts,
      setAccounts: (next) => {
        state.accounts = next;
      },
      getPipelineSheet: (sheetId) => state.pipelineSheets[sheetId],
      getAllPipelineSheets: () => Object.values(state.pipelineSheets),
      getCustomEvents: () => state.workspaceSettings.customEvents,
      setCustomEvents: (next) => {
        state.workspaceSettings.customEvents = next;
      },
      getApiTokens: () => state.workspaceSettings.apiTokens,
      markApiTokenUsed: (tokenId) => {
        const tok = state.workspaceSettings.apiTokens.find((t) => t.id === tokenId);
        if (tok) {
          tok.lastUsedAt = formatNow();
        }
      },
      recordWorkspaceActivity: recordActivity,
      saveAll: () => saveState(state),
    },
    __dirname
  )
);

// Security (P0-1): Hard-block all direct requests to /downloads/* BEFORE Vite/static middleware
// so restricted ZIP files can never be served without auth or from cached static copies.
app.use('/downloads', (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  const resolved = resolveRequestAuth(req);
  if (!resolved) {
    governanceStore.recordSecurityAlert({
      type: 'unauthorized_download_access',
      severity: 'high',
      message: `Unauthenticated download attempt blocked for ${req.method} ${req.originalUrl.split('?')[0]}.`,
      ip: getRequestIp(req),
      path: req.originalUrl.split('?')[0],
      method: req.method,
    });
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }

  if (!isAdminRole(resolved.user.role)) {
    governanceStore.recordSecurityAlert({
      type: 'unauthorized_download_access',
      severity: 'high',
      message: `${resolved.user.name} (${resolved.user.email}) attempted unauthorized static download ${req.method} ${req.originalUrl.split('?')[0]}.`,
      actorUserId: resolved.user.id,
      actorEmail: resolved.user.email,
      actorName: resolved.user.name,
      ip: getRequestIp(req),
      path: req.originalUrl.split('?')[0],
      method: req.method,
    });
    res.status(403).json({ error: 'Admin permission is required to download this archive.' });
    return;
  }

  res.status(404).json({
    error: 'Direct static downloads are disabled. Use the authenticated API download endpoints.',
  });
});

function auditAndMigrateEncryptedSecretsOnStartup(): void {
  // 1. Migrate legacy plaintext TOTP secrets to AES-256-GCM without deleting/overwriting undecryptable values
  let migratedTotp = 0;
  let unreadableTotp = 0;
  if (state.userTwoFactorSecrets && typeof state.userTwoFactorSecrets === 'object') {
    for (const [uid, entry] of Object.entries(state.userTwoFactorSecrets)) {
      const check = readDecryptedTotpSecret(entry);
      if (check.ok && check.wasPlaintext) {
        const encrypted = encryptTotpSecret(check.secret);
        const verifyBack = readDecryptedTotpSecret(encrypted);
        if (verifyBack.ok && verifyBack.secret === check.secret) {
          state.userTwoFactorSecrets[uid] = encrypted;
          migratedTotp += 1;
        }
      } else if (!check.ok && check.reason === 'undecryptable') {
        unreadableTotp += 1;
      }
    }
    if (migratedTotp > 0) {
      saveState(state);
      console.log(`[Security] Migrated ${migratedTotp} legacy TOTP secret(s) to AES-256-GCM encryption.`);
    }
    if (unreadableTotp > 0) {
      console.warn(
        `[Security] WARNING: ${unreadableTotp} stored TOTP secret(s) could not be decrypted with the current INTEGRATIONS_ENCRYPTION_KEY. Existing records were preserved; affected users must re-enroll 2FA or restore the original key.`
      );
    }
  }

  // 2. Check existing Gmail encrypted tokens (read-only; preserves unreadable records intact)
  const gmailAccounts = gmailAccountStore.list();
  const unreadableGmail = gmailAccounts.filter((a) => !a.hasToken).length;
  if (unreadableGmail > 0) {
    console.warn(
      `[Security] WARNING: ${unreadableGmail} stored Gmail account token(s) could not be decrypted with the current INTEGRATIONS_ENCRYPTION_KEY. Existing records were preserved; re-enter SECRET_TOKEN or restore the original key.`
    );
  }

  // 3. Check WordPress & webhook encrypted secrets (read-only; preserves unreadable records intact)
  const wpSecret = state.integrationEngine?.wordpress?.encryptedSigningSecret;
  if (wpSecret?.ciphertext && decryptSecret(wpSecret) === null) {
    console.warn(
      '[Security] WARNING: Stored WordPress signing secret could not be decrypted with the current INTEGRATIONS_ENCRYPTION_KEY. Existing record was preserved; re-pair WordPress or restore the original key.'
    );
  }
  const unreadableWebhooks = (state.integrationEngine?.webhookSubscriptions ?? []).filter(
    (s) => s?.encryptedSigningSecret?.ciphertext && decryptSecret(s.encryptedSigningSecret) === null
  ).length;
  if (unreadableWebhooks > 0) {
    console.warn(
      `[Security] WARNING: ${unreadableWebhooks} webhook signing secret(s) could not be decrypted with the current INTEGRATIONS_ENCRYPTION_KEY. Existing records were preserved; recreate affected subscriptions or restore the original key.`
    );
  }

  // 4. Migrate legacy plaintext workspace API tokens to SHA-256 hash-only storage (P1-2)
  // without deleting or overwriting records that already lack plaintext values.
  let migratedTokens = 0;
  let scrubbedDuplicateTokens = 0;
  if (Array.isArray(state.workspaceSettings?.apiTokens)) {
    for (const tok of state.workspaceSettings.apiTokens) {
      if (tok && typeof tok.tokenValue === 'string' && tok.tokenValue.length > 0) {
        const computedHash = hashSecret(tok.tokenValue);
        if (!tok.tokenHash) {
          tok.tokenHash = computedHash;
          if (hashSecret(tok.tokenValue) === tok.tokenHash) {
            delete tok.tokenValue;
            migratedTokens += 1;
          }
        } else if (tok.tokenHash === computedHash) {
          delete tok.tokenValue;
          scrubbedDuplicateTokens += 1;
        }
      }
    }
    if (migratedTokens > 0 || scrubbedDuplicateTokens > 0) {
      saveState(state);
      console.log(
        `[Security] Migrated ${migratedTokens} legacy workspace API token(s) to hash-only storage` +
          (scrubbedDuplicateTokens > 0 ? ` and removed ${scrubbedDuplicateTokens} redundant plaintext copy(s).` : '.')
      );
    }
  }
}

async function startServer(): Promise<void> {
  // Load workspace-local .env if present without overriding platform/environment secrets.
  dotenv.config({ path: path.resolve(__dirname, '.env'), override: false, quiet: true });

  // Security (P0-3): Strictly require a valid persistent 32-byte encryption key in BOTH
  // development and production before serving requests or mutating encrypted stores.
  assertEncryptionKeyReady();
  auditAndMigrateEncryptedSecretsOnStartup();

  const isProduction = process.env.NODE_ENV === 'production';

  if (!isProduction) {
    const vitePromise = import('vite').then(({ createServer: createViteServer }) =>
      createViteServer({
        server: { middlewareMode: true },
        appType: 'spa',
      })
    );

    vitePromise.catch((err) => {
      console.error('Failed to initialize Vite middleware:', err);
      process.exit(1);
    });

    app.use(async (req, res, next) => {
      try {
        const vite = await vitePromise;
        vite.middlewares(req, res, next);
      } catch (err) {
        next(err);
      }
    });
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const envPort = Number(process.env.PORT);
  const nginxPort = Number(process.env.NGINX_PORT);
  const port =
    Number.isFinite(envPort) && envPort > 0 && envPort !== nginxPort
      ? envPort
      : Number(process.env.DEFAULT_APP_PORT) || 3000;

  app.listen(port, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err instanceof Error ? err.message : 'Unknown error');
  process.exit(1);
});
