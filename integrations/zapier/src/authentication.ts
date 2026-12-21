import type { ZObject, Bundle } from 'zapier-platform-core';

export function getBaseUrl(bundle?: Pick<Bundle, 'authData'>): string {
  const fromAuth =
    typeof bundle?.authData?.baseUrl === 'string'
      ? bundle.authData.baseUrl.trim()
      : '';
  const fromEnv =
    typeof process.env.LEDGEROPS_BASE_URL === 'string'
      ? process.env.LEDGEROPS_BASE_URL.trim()
      : '';
  const raw = fromAuth || fromEnv || 'https://app.yourcompany.com';
  return raw.replace(/\/+$/, '');
}

export const authentication = {
  type: 'oauth2',
  fields: [
    {
      key: 'baseUrl',
      label: 'LedgerOps Application URL',
      type: 'string',
      required: true,
      default: 'https://app.yourcompany.com',
      helpText: 'Public HTTPS URL of your LedgerOps Console deployment.',
    },
  ],
  oauth2Config: {
    authorizeUrl: {
      url: '{{bundle.authData.baseUrl}}/api/oauth/authorize',
      params: {
        client_id: '{{process.env.CLIENT_ID}}',
        state: '{{bundle.inputData.state}}',
        redirect_uri: '{{bundle.inputData.redirect_uri}}',
        response_type: 'code',
        scope:
          'leads:read leads:write accounts:read accounts:write pipeline:read pipeline:write events:write webhooks:manage',
      },
    },
    getAccessToken: async (z: ZObject, bundle: Bundle) => {
      const baseUrl = getBaseUrl(bundle);
      const response = await z.request({
        url: `${baseUrl}/api/oauth/token`,
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: {
          grant_type: 'authorization_code',
          code: bundle.inputData.code,
          client_id: process.env.CLIENT_ID || '',
          client_secret: process.env.CLIENT_SECRET || '',
          redirect_uri: bundle.inputData.redirect_uri,
        },
      });
      response.throwForStatus();
      return {
        access_token: response.data.access_token,
        refresh_token: response.data.refresh_token,
      };
    },
    refreshAccessToken: async (z: ZObject, bundle: Bundle) => {
      const baseUrl = getBaseUrl(bundle);
      const response = await z.request({
        url: `${baseUrl}/api/oauth/token`,
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: {
          grant_type: 'refresh_token',
          refresh_token: bundle.authData.refresh_token,
          client_id: process.env.CLIENT_ID || '',
          client_secret: process.env.CLIENT_SECRET || '',
        },
      });
      response.throwForStatus();
      return {
        access_token: response.data.access_token,
        refresh_token: response.data.refresh_token,
      };
    },
    autoRefresh: true,
    scope:
      'leads:read leads:write accounts:read accounts:write pipeline:read pipeline:write events:write webhooks:manage',
  },
  test: async (z: ZObject, bundle: Bundle) => {
    const baseUrl = getBaseUrl(bundle);
    const response = await z.request({
      url: `${baseUrl}/api/integrations/oauth/me`,
      method: 'GET',
    });
    response.throwForStatus();
    return response.data;
  },
  connectionLabel: '{{workspace}} ({{provider}})',
};
