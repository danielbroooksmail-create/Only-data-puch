import type { Bundle, ZObject } from 'zapier-platform-core';
import { getBaseUrl } from '../authentication';

export const createLeadAction = {
  key: 'createLead',
  noun: 'Lead',
  display: {
    label: 'Create Lead',
    description: 'Creates a new lead in the LedgerOps sales pipeline.',
  },
  operation: {
    inputFields: [
      { key: 'name', label: 'Lead Name', type: 'string', required: true },
      { key: 'email', label: 'Contact Email', type: 'string', required: false },
      { key: 'stage', label: 'Stage', type: 'string', default: 'Qualification' },
      { key: 'source', label: 'Lead Source', type: 'string', default: 'Zapier' },
      { key: 'priority', label: 'Priority', type: 'string', choices: ['Low', 'Medium', 'High'] },
      { key: 'dealSize', label: 'Deal Size', type: 'string' },
      { key: 'targetSheet', label: 'Target Pipeline Sheet', type: 'string', default: 'sales' },
    ],
    perform: async (z: ZObject, bundle: Bundle) => {
      const response = await z.request({
        url: `${getBaseUrl(bundle)}/api/integrations/v1/leads`,
        method: 'POST',
        body: bundle.inputData,
      });
      response.throwForStatus();
      return response.data;
    },
    sample: { id: 'row_123', name: 'Acme Corp', stage: 'Qualification' },
  },
};

export const updateLeadAction = {
  key: 'updateLead',
  noun: 'Lead',
  display: {
    label: 'Update Lead',
    description: 'Updates an existing lead record by ID.',
  },
  operation: {
    inputFields: [
      { key: 'id', label: 'Lead ID', type: 'string', required: true },
      { key: 'name', label: 'Lead Name', type: 'string' },
      { key: 'stage', label: 'Stage', type: 'string' },
      { key: 'contacts', label: 'Contacts', type: 'string' },
      { key: 'priority', label: 'Priority', type: 'string' },
      { key: 'dealSize', label: 'Deal Size', type: 'string' },
    ],
    perform: async (z: ZObject, bundle: Bundle) => {
      const { id, ...fields } = bundle.inputData;
      const response = await z.request({
        url: `${getBaseUrl(bundle)}/api/integrations/v1/leads/${encodeURIComponent(String(id))}`,
        method: 'PATCH',
        body: fields,
      });
      response.throwForStatus();
      return response.data;
    },
    sample: { id: 'row_123', stage: 'Proposal' },
  },
};

export const deleteLeadAction = {
  key: 'deleteLead',
  noun: 'Lead',
  display: {
    label: 'Delete Lead',
    description: 'Removes a lead row from the sales pipeline.',
  },
  operation: {
    inputFields: [{ key: 'id', label: 'Lead ID', type: 'string', required: true }],
    perform: async (z: ZObject, bundle: Bundle) => {
      const response = await z.request({
        url: `${getBaseUrl(bundle)}/api/integrations/v1/leads/${encodeURIComponent(String(bundle.inputData.id))}`,
        method: 'DELETE',
      });
      response.throwForStatus();
      return { deleted: true, id: bundle.inputData.id };
    },
    sample: { deleted: true, id: 'row_123' },
  },
};

export const createAccountAction = {
  key: 'createAccount',
  noun: 'Account',
  display: {
    label: 'Create Account',
    description: 'Creates a new managed account in LedgerOps Console.',
  },
  operation: {
    inputFields: [
      { key: 'name', label: 'Account Name', type: 'string', required: true },
      { key: 'owner', label: 'Account Owner', type: 'string' },
      { key: 'tier', label: 'Tier', type: 'string', choices: ['Enterprise', 'Growth', 'Standard'], default: 'Standard' },
      { key: 'region', label: 'Region', type: 'string', default: 'US-East' },
      { key: 'seats', label: 'Seats', type: 'integer', default: '5' },
    ],
    perform: async (z: ZObject, bundle: Bundle) => {
      const response = await z.request({
        url: `${getBaseUrl(bundle)}/api/integrations/v1/accounts`,
        method: 'POST',
        body: bundle.inputData,
      });
      response.throwForStatus();
      return response.data;
    },
    sample: { id: 'acc_123', name: 'Northstar Logistics', tier: 'Growth' },
  },
};

export const createPipelineRecordAction = {
  key: 'createPipelineRecord',
  noun: 'Pipeline Record',
  display: {
    label: 'Create Pipeline Record',
    description: 'Adds a new record to any LedgerOps pipeline sheet.',
  },
  operation: {
    inputFields: [
      { key: 'sheetId', label: 'Pipeline Sheet ID', type: 'string', required: true, default: 'sales' },
      { key: 'name', label: 'Record Name', type: 'string', required: true },
      { key: 'stage', label: 'Stage', type: 'string' },
      { key: 'contacts', label: 'Contacts', type: 'string' },
      { key: 'source', label: 'Source', type: 'string', default: 'Zapier' },
      { key: 'dealSize', label: 'Value / Deal Size', type: 'string' },
    ],
    perform: async (z: ZObject, bundle: Bundle) => {
      const response = await z.request({
        url: `${getBaseUrl(bundle)}/api/integrations/v1/pipeline-records`,
        method: 'POST',
        body: bundle.inputData,
      });
      response.throwForStatus();
      return response.data;
    },
    sample: { id: 'row_456', sheetId: 'sales', name: 'Enterprise Deal' },
  },
};

export const updatePipelineRecordAction = {
  key: 'updatePipelineRecord',
  noun: 'Pipeline Record',
  display: {
    label: 'Update Pipeline Record',
    description: 'Updates fields on an existing pipeline sheet record.',
  },
  operation: {
    inputFields: [
      { key: 'id', label: 'Record ID', type: 'string', required: true },
      { key: 'sheetId', label: 'Pipeline Sheet ID', type: 'string', required: true, default: 'sales' },
      { key: 'name', label: 'Record Name', type: 'string' },
      { key: 'stage', label: 'Stage', type: 'string' },
      { key: 'contacts', label: 'Contacts', type: 'string' },
      { key: 'dealSize', label: 'Deal Size', type: 'string' },
    ],
    perform: async (z: ZObject, bundle: Bundle) => {
      const { id, ...fields } = bundle.inputData;
      const response = await z.request({
        url: `${getBaseUrl(bundle)}/api/integrations/v1/pipeline-records/${encodeURIComponent(String(id))}`,
        method: 'PATCH',
        body: fields,
      });
      response.throwForStatus();
      return response.data;
    },
    sample: { id: 'row_456', sheetId: 'sales', stage: 'Closed Won' },
  },
};

export const createCustomEventAction = {
  key: 'createCustomEvent',
  noun: 'Custom Event',
  display: {
    label: 'Send Custom Event',
    description: 'Logs a custom event in LedgerOps Console.',
  },
  operation: {
    inputFields: [
      { key: 'name', label: 'Event Name', type: 'string', required: true },
      { key: 'email', label: 'Email', type: 'string' },
      { key: 'details', label: 'Details', type: 'string' },
    ],
    perform: async (z: ZObject, bundle: Bundle) => {
      const response = await z.request({
        url: `${getBaseUrl(bundle)}/api/integrations/v1/custom-events`,
        method: 'POST',
        body: bundle.inputData,
      });
      response.throwForStatus();
      return response.data;
    },
    sample: { eventId: 'evt_789', timestamp: '2026-01-01T12:00:00.000Z' },
  },
};
