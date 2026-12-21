import type { Bundle, ZObject } from 'zapier-platform-core';
import { getBaseUrl } from '../authentication';

interface HookTriggerConfig {
  key: string;
  noun: string;
  label: string;
  description: string;
  event: string;
  listEndpoint: string;
  sample: Record<string, unknown>;
}

function createHookTrigger(config: HookTriggerConfig) {
  return {
    key: config.key,
    noun: config.noun,
    display: {
      label: config.label,
      description: config.description,
    },
    operation: {
      type: 'hook' as const,
      performSubscribe: async (z: ZObject, bundle: Bundle) => {
        const baseUrl = getBaseUrl(bundle);
        const response = await z.request({
          url: `${baseUrl}/api/integrations/v1/webhooks/subscribe`,
          method: 'POST',
          body: {
            targetUrl: bundle.targetUrl,
            event: config.event,
          },
        });
        response.throwForStatus();
        return response.data;
      },
      performUnsubscribe: async (z: ZObject, bundle: Bundle) => {
        const hookId = bundle.subscribeData?.id;
        if (!hookId) return {};
        const baseUrl = getBaseUrl(bundle);
        const response = await z.request({
          url: `${baseUrl}/api/integrations/v1/webhooks/subscribe/${encodeURIComponent(String(hookId))}`,
          method: 'DELETE',
        });
        response.throwForStatus();
        return {};
      },
      perform: async (_z: ZObject, bundle: Bundle) => {
        return [bundle.cleanedRequest];
      },
      performList: async (z: ZObject, bundle: Bundle) => {
        const baseUrl = getBaseUrl(bundle);
        const response = await z.request({
          url: `${baseUrl}${config.listEndpoint}`,
          method: 'GET',
        });
        response.throwForStatus();
        return Array.isArray(response.data) ? response.data : [config.sample];
      },
      sample: config.sample,
    },
  };
}

export const newLeadTrigger = createHookTrigger({
  key: 'newLead',
  noun: 'Lead',
  label: 'New Lead',
  description: 'Triggers instantly when a new lead is added in LedgerOps Console.',
  event: 'lead.created',
  listEndpoint: '/api/integrations/v1/leads',
  sample: {
    id: 'evt_sample_lead',
    event: 'lead.created',
    source: 'zapier',
    timestamp: '2026-01-01T12:00:00.000Z',
    data: { name: 'Acme Corp', email: 'leads@acme.example', stage: 'Qualification' },
  },
});

export const updatedLeadTrigger = createHookTrigger({
  key: 'updatedLead',
  noun: 'Lead',
  label: 'Updated Lead',
  description: 'Triggers instantly when an existing lead is updated.',
  event: 'lead.updated',
  listEndpoint: '/api/integrations/v1/leads',
  sample: {
    id: 'evt_sample_lead_upd',
    event: 'lead.updated',
    timestamp: '2026-01-01T12:05:00.000Z',
    data: { id: 'row_1', stage: 'Proposal' },
  },
});

export const newAccountTrigger = createHookTrigger({
  key: 'newAccount',
  noun: 'Account',
  label: 'New Account',
  description: 'Triggers instantly when a new managed account is created.',
  event: 'account.created',
  listEndpoint: '/api/integrations/v1/accounts',
  sample: {
    id: 'evt_sample_acc',
    event: 'account.created',
    timestamp: '2026-01-01T12:00:00.000Z',
    data: { name: 'Northstar Logistics', owner: 'Ops Team', tier: 'Growth' },
  },
});

export const newPipelineRecordTrigger = createHookTrigger({
  key: 'newPipelineRecord',
  noun: 'Pipeline Record',
  label: 'New Pipeline Record',
  description: 'Triggers instantly when a record is created in a pipeline sheet.',
  event: 'pipeline.record_created',
  listEndpoint: '/api/integrations/v1/pipeline-records',
  sample: {
    id: 'evt_sample_rec',
    event: 'pipeline.record_created',
    timestamp: '2026-01-01T12:00:00.000Z',
    data: { name: 'Q1 Renewal', stage: 'Active' },
  },
});

export const updatedPipelineRecordTrigger = createHookTrigger({
  key: 'updatedPipelineRecord',
  noun: 'Pipeline Record',
  label: 'Updated Pipeline Record',
  description: 'Triggers instantly when a pipeline record is modified.',
  event: 'pipeline.record_updated',
  listEndpoint: '/api/integrations/v1/pipeline-records',
  sample: {
    id: 'evt_sample_rec_upd',
    event: 'pipeline.record_updated',
    timestamp: '2026-01-01T12:05:00.000Z',
    data: { id: 'row_1', stage: 'Closed Won' },
  },
});

export const newFormSubmissionTrigger = createHookTrigger({
  key: 'newFormSubmission',
  noun: 'Form Submission',
  label: 'New Form Submission',
  description: 'Triggers instantly when WordPress or GTM receives a form submission.',
  event: 'form.submitted',
  listEndpoint: '/api/integrations/v1/leads',
  sample: {
    id: 'evt_sample_form',
    event: 'form.submitted',
    source: 'wordpress',
    timestamp: '2026-01-01T12:00:00.000Z',
    data: { name: 'Jordan Lee', email: 'jordan@example.com', plugin: 'contact-form-7' },
  },
});

export const newCustomEventTrigger = createHookTrigger({
  key: 'newCustomEvent',
  noun: 'Custom Event',
  label: 'New Custom Event',
  description: 'Triggers instantly when a custom event arrives in LedgerOps.',
  event: 'custom.event',
  listEndpoint: '/api/integrations/v1/leads',
  sample: {
    id: 'evt_sample_custom',
    event: 'custom.event',
    timestamp: '2026-01-01T12:00:00.000Z',
    data: { name: 'trial_activated', email: 'user@example.com' },
  },
});
