import type {
  AccountStatus,
  ApiAccessToken,
  CustomEventDefinition,
  ManagedAccount,
  PipelineRow,
  PipelineSheet,
} from '../types/management.ts';
import { postSignedWebhookWithRetry } from './api-client.ts';
import { recordIntegrationAudit, recordIntegrationEvent } from './event-log.ts';
import type {
  IntegrationStateStore,
  InternalIntegrationEvent,
} from './types.ts';
import { sanitizeEventProperties } from './validation.ts';

export interface HostAppContext {
  getStore: () => IntegrationStateStore;
  getAccounts: () => ManagedAccount[];
  setAccounts: (next: ManagedAccount[]) => void;
  getPipelineSheet: (sheetId: string) => PipelineSheet | undefined;
  getAllPipelineSheets: () => PipelineSheet[];
  getCustomEvents: () => CustomEventDefinition[];
  setCustomEvents: (next: CustomEventDefinition[]) => void;
  getApiTokens?: () => ApiAccessToken[];
  markApiTokenUsed?: (tokenId: string) => void;
  recordWorkspaceActivity: (action: string, target: string, dashboard: string) => void;
  saveAll: () => void;
}

function formatToday(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function buildLeadRowFromData(
  sheet: PipelineSheet,
  data: Record<string, unknown>,
  sourceLabel: string
): PipelineRow {
  const name =
    (typeof data.name === 'string' && data.name.trim()) ||
    (typeof data.fullName === 'string' && data.fullName.trim()) ||
    (typeof data.title === 'string' && data.title.trim()) ||
    (typeof data.form_name === 'string' && `${data.form_name.trim()} Lead`) ||
    (typeof data.email === 'string' && data.email.trim()) ||
    'Inbound Integration Lead';

  const email = typeof data.email === 'string' ? data.email.trim() : '';
  const company = typeof data.company === 'string' ? data.company.trim() : '';
  const phone = typeof data.phone === 'string' ? data.phone.trim() : '';
  const contactParts = [name, email, phone, company].filter(Boolean);
  const contactStr = contactParts.join(' · ');

  const stageOptions = sheet.columns.find((c) => c.id === 'stage')?.options ?? [];
  const requestedStage =
    typeof data.stage === 'string' ? data.stage.trim() : '';
  const stage =
    requestedStage && (stageOptions.length === 0 || stageOptions.includes(requestedStage))
      ? requestedStage
      : stageOptions[0] ?? 'Qualification';

  const cells: Record<string, string> = {};
  for (const col of sheet.columns) {
    if (col.id === 'name') {
      cells[col.id] = company ? `${name} (${company})` : name;
    } else if (col.id === 'stage') {
      cells[col.id] = stage;
    } else if (col.id === 'contacts' || col.id === 'contact' || col.id === 'requester') {
      cells[col.id] = contactStr;
    } else if (col.id === 'leadSource' || col.id === 'source') {
      cells[col.id] =
        (typeof data.source === 'string' && data.source.trim()) || sourceLabel;
    } else if (col.id === 'priority') {
      cells[col.id] =
        typeof data.priority === 'string' && data.priority.trim()
          ? data.priority.trim()
          : 'Medium';
    } else if (col.id === 'dealSize' || col.id === 'value' || col.id === 'amount') {
      const numeric = Number(data.value ?? data.dealSize ?? 0);
      cells[col.id] = Number.isFinite(numeric) && numeric > 0 ? String(numeric) : '';
    } else if (col.id === 'closeDate' || col.id === 'appliedDate') {
      cells[col.id] =
        typeof data.closeDate === 'string' && data.closeDate.trim()
          ? data.closeDate.trim()
          : formatToday();
    } else if (typeof data[col.id] === 'string' || typeof data[col.id] === 'number') {
      cells[col.id] = String(data[col.id]);
    } else {
      cells[col.id] = '';
    }
  }

  return {
    id: `row_int_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    cells,
  };
}

export function createCanonicalEvent(params: {
  event: string;
  source: InternalIntegrationEvent['source'];
  siteId: string;
  data: Record<string, unknown>;
  signatureVerified?: boolean;
}): InternalIntegrationEvent {
  return {
    id: `evt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    event: params.event.trim().slice(0, 80),
    source: params.source,
    siteId: params.siteId.trim().slice(0, 120),
    timestamp: new Date().toISOString(),
    data: sanitizeEventProperties(params.data),
    ...(params.signatureVerified !== undefined
      ? { signatureVerified: params.signatureVerified }
      : {}),
    deliveryStatus: 'processed',
  };
}

export function triggerOutboundSubscriptions(
  ctx: HostAppContext,
  event: InternalIntegrationEvent
): void {
  const store = ctx.getStore();
  const matchingSubs = store.webhookSubscriptions.filter(
    (sub) =>
      sub.active &&
      (sub.event === '*' ||
        sub.event === event.event ||
        (sub.event === 'lead.created' && event.event === 'form.submitted'))
  );

  for (const sub of matchingSubs) {
    void postSignedWebhookWithRetry(store, sub, event, ctx.saveAll);
  }
}

export function dispatchIntegrationEvent(
  ctx: HostAppContext,
  event: InternalIntegrationEvent,
  options?: { targetSheetId?: string }
): { processed: boolean; createdRowId?: string; createdAccountId?: string } {
  const store = ctx.getStore();
  const sourceLabel =
    event.source === 'wordpress'
      ? 'WordPress'
      : event.source === 'google-tag-manager'
        ? 'Google Tag Manager'
        : event.source === 'make'
          ? 'Make'
          : 'Zapier';

  let createdRowId: string | undefined;
  let createdAccountId: string | undefined;

  if (
    event.event === 'lead.created' ||
    event.event === 'form.submitted' ||
    event.event === 'contact_form.submitted' ||
    event.event === 'conversion.completed' ||
    event.event === 'pipeline.record_created' ||
    event.event === 'woocommerce.order_created' ||
    event.event === 'woocommerce.purchase'
  ) {
    const isWooEvent =
      event.event === 'woocommerce.order_created' ||
      event.event === 'woocommerce.purchase';
    const targetSheetId =
      (isWooEvent && ctx.getPipelineSheet('orders') ? 'orders' : undefined) ||
      options?.targetSheetId ||
      (typeof event.data.targetSheet === 'string' && event.data.targetSheet) ||
      'sales';
    const sheet =
      ctx.getPipelineSheet(targetSheetId) ?? ctx.getPipelineSheet('sales');
    if (sheet) {
      const row = buildLeadRowFromData(sheet, event.data, sourceLabel);
      sheet.rows = [row, ...sheet.rows];
      createdRowId = row.id;
      ctx.recordWorkspaceActivity(
        `Synced ${event.event} from ${sourceLabel}`,
        row.cells.name || sheet.name,
        'Pipeline'
      );
    }
  } else if (event.event === 'user.registered') {
    const label =
      (typeof event.data.email === 'string' && event.data.email.trim()) ||
      (typeof event.data.name === 'string' && event.data.name.trim()) ||
      event.siteId;
    ctx.recordWorkspaceActivity(
      `WordPress user registered (${label})`,
      event.siteId,
      'Profile Management'
    );
  } else if (event.event === 'account.created') {
    const name =
      (typeof event.data.name === 'string' && event.data.name.trim()) || '';
    if (name) {
      const accounts = ctx.getAccounts();
      const nextCode = `ACC-${406 + accounts.length}`;
      const newAcc: ManagedAccount = {
        id: `acc_${Date.now().toString(36)}`,
        accountCode: nextCode,
        name: name.slice(0, 120),
        owner:
          (typeof event.data.owner === 'string' && event.data.owner.trim()) ||
          'Integration Sync',
        tier:
          event.data.tier === 'Enterprise' ||
          event.data.tier === 'Growth' ||
          event.data.tier === 'Standard'
            ? event.data.tier
            : 'Growth',
        region:
          (typeof event.data.region === 'string' && event.data.region.trim()) ||
          'US-West',
        seats: Math.max(1, Number(event.data.seats ?? 5) || 5),
        status: (['Active', 'Onboarding', 'Paused'].includes(
          String(event.data.status)
        )
          ? event.data.status
          : 'Onboarding') as AccountStatus,
        updatedAt: formatToday(),
      };
      ctx.setAccounts([newAcc, ...accounts]);
      createdAccountId = newAcc.id;
      ctx.recordWorkspaceActivity(
        `Created account via ${sourceLabel}`,
        `${newAcc.accountCode} · ${newAcc.name}`,
        'Accounts List'
      );
    }
  } else if (event.event === 'custom.event') {
    const key =
      (typeof event.data.key === 'string' &&
        event.data.key.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '_')) ||
      '';
    const name =
      (typeof event.data.name === 'string' && event.data.name.trim()) || key;
    if (key) {
      const current = ctx.getCustomEvents();
      if (!current.some((e) => e.key === key)) {
        const created: CustomEventDefinition = {
          id: `evt_${Date.now().toString(36)}`,
          name: name.slice(0, 80),
          key: key.slice(0, 80),
          category: sourceLabel,
          description:
            typeof event.data.description === 'string'
              ? event.data.description.slice(0, 240)
              : `Received from ${sourceLabel}`,
          enabled: true,
          updatedAt: formatToday(),
        };
        ctx.setCustomEvents([created, ...current]);
      }
    }
  }

  recordIntegrationEvent(store, event);
  recordIntegrationAudit(store, {
    provider: event.source,
    action: `event.${event.event}`,
    status: 'success',
    message: `Processed ${event.event} from ${sourceLabel} (${event.siteId}).`,
  });
  ctx.saveAll();

  // Fan out to subscribed Make / Zapier instant webhook endpoints
  triggerOutboundSubscriptions(ctx, event);

  return { processed: true, createdRowId, createdAccountId };
}
