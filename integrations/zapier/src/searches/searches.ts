import type { Bundle, ZObject } from 'zapier-platform-core';
import { getBaseUrl } from '../authentication';

export const findLeadSearch = {
  key: 'findLead',
  noun: 'Lead',
  display: {
    label: 'Find Lead',
    description: 'Searches leads in the LedgerOps sales pipeline.',
  },
  operation: {
    inputFields: [
      { key: 'query', label: 'Search Query', type: 'string', required: false },
    ],
    perform: async (z: ZObject, bundle: Bundle) => {
      const response = await z.request({
        url: `${getBaseUrl(bundle)}/api/integrations/v1/leads`,
        method: 'GET',
        params: { q: bundle.inputData.query || '' },
      });
      response.throwForStatus();
      return Array.isArray(response.data) ? response.data : [];
    },
    sample: { id: 'row_1', name: 'Acme Corp', stage: 'Qualification' },
  },
};

export const findAccountSearch = {
  key: 'findAccount',
  noun: 'Account',
  display: {
    label: 'Find Account',
    description: 'Searches managed accounts by name, code, or owner.',
  },
  operation: {
    inputFields: [
      { key: 'query', label: 'Search Query', type: 'string', required: false },
    ],
    perform: async (z: ZObject, bundle: Bundle) => {
      const response = await z.request({
        url: `${getBaseUrl(bundle)}/api/integrations/v1/accounts`,
        method: 'GET',
        params: { q: bundle.inputData.query || '' },
      });
      response.throwForStatus();
      return Array.isArray(response.data) ? response.data : [];
    },
    sample: { id: 'acc_1', accountCode: 'ACC-1001', name: 'Northstar Logistics' },
  },
};

export const findPipelineRecordSearch = {
  key: 'findPipelineRecord',
  noun: 'Pipeline Record',
  display: {
    label: 'Find Pipeline Record',
    description: 'Searches records in a specified LedgerOps pipeline sheet.',
  },
  operation: {
    inputFields: [
      { key: 'sheetId', label: 'Pipeline Sheet ID', type: 'string', required: true, default: 'sales' },
      { key: 'query', label: 'Search Query', type: 'string', required: false },
    ],
    perform: async (z: ZObject, bundle: Bundle) => {
      const response = await z.request({
        url: `${getBaseUrl(bundle)}/api/integrations/v1/pipeline-records`,
        method: 'GET',
        params: {
          sheetId: bundle.inputData.sheetId || 'sales',
          q: bundle.inputData.query || '',
        },
      });
      response.throwForStatus();
      return Array.isArray(response.data) ? response.data : [];
    },
    sample: { id: 'row_1', sheetId: 'sales', name: 'Acme Renewal' },
  },
};
