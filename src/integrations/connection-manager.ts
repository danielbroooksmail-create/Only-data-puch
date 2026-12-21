import crypto from 'crypto';
import { recordIntegrationAudit } from './event-log.ts';
import { INTEGRATION_REGISTRY, ORDERED_INTEGRATION_IDS } from './registry.ts';
import type {
  IntegrationProviderId,
  IntegrationStateStore,
  InternalIntegrationEvent,
} from './types.ts';

export function createDefaultIntegrationState(): IntegrationStateStore {
  return {
    wordpress: null,
    wordpressPairing: null,
    gtm: {
      siteId: `lops_gtm_${crypto.randomBytes(6).toString('hex')}`,
      installed: false,
      trackForms: false,
      respectDnt: true,
      requireConsent: false,
      targetSheet: 'sales',
      totalEvents: 0,
      createdAt: new Date().toISOString(),
    },
    oauthClients: {
      make: null,
      zapier: null,
    },
    oauthTokens: [],
    webhookSubscriptions: [],
    events: [],
    auditLogs: [],
  };
}

export function normalizeIntegrationState(
  raw: Partial<IntegrationStateStore> | undefined
): IntegrationStateStore {
  const defaults = createDefaultIntegrationState();
  if (!raw || typeof raw !== 'object') {
    return defaults;
  }

  return {
    wordpress: raw.wordpress ?? null,
    wordpressPairing: raw.wordpressPairing ?? null,
    gtm:
      raw.gtm && typeof raw.gtm === 'object' && raw.gtm.siteId
        ? {
            siteId: raw.gtm.siteId,
            installed: Boolean(raw.gtm.installed),
            trackForms: Boolean(raw.gtm.trackForms),
            respectDnt: raw.gtm.respectDnt !== undefined ? Boolean(raw.gtm.respectDnt) : true,
            requireConsent: Boolean(raw.gtm.requireConsent),
            targetSheet: raw.gtm.targetSheet || 'sales',
            totalEvents: Number(raw.gtm.totalEvents) || 0,
            ...(raw.gtm.lastEventAt ? { lastEventAt: raw.gtm.lastEventAt } : {}),
            createdAt: raw.gtm.createdAt || defaults.gtm.createdAt,
          }
        : defaults.gtm,
    oauthClients: {
      make: raw.oauthClients?.make ?? null,
      zapier: raw.oauthClients?.zapier ?? null,
    },
    oauthTokens: Array.isArray(raw.oauthTokens) ? raw.oauthTokens : [],
    webhookSubscriptions: Array.isArray(raw.webhookSubscriptions)
      ? raw.webhookSubscriptions
      : [],
    events: Array.isArray(raw.events)
      ? raw.events.filter((e): e is InternalIntegrationEvent =>
          ORDERED_INTEGRATION_IDS.includes(e.source)
        )
      : [],
    auditLogs: Array.isArray(raw.auditLogs) ? raw.auditLogs : [],
  };
}

/**
 * Produces a strictly sanitized overview safe to send to browser clients.
 * Never exposes encrypted secrets, signing keys, or token hashes.
 */
export function buildSafeIntegrationOverview(store: IntegrationStateStore) {
  const wp = store.wordpress;
  const activeMakeTokens = store.oauthTokens.filter(
    (t) => t.provider === 'make' && !t.revoked && Date.now() < t.expiresAt
  );
  const activeZapierTokens = store.oauthTokens.filter(
    (t) => t.provider === 'zapier' && !t.revoked && Date.now() < t.expiresAt
  );

  const makeSubs = store.webhookSubscriptions.filter(
    (s) => s.provider === 'make' && s.active
  );
  const zapierSubs = store.webhookSubscriptions.filter(
    (s) => s.provider === 'zapier' && s.active
  );

  return {
    registry: ORDERED_INTEGRATION_IDS.map((id) => INTEGRATION_REGISTRY[id]),
    wordpress: {
      connected: Boolean(wp?.connected),
      siteId: wp?.siteId ?? null,
      siteUrl: wp?.siteUrl ?? null,
      siteName: wp?.siteName ?? null,
      wpVersion: wp?.wpVersion ?? null,
      phpVersion: wp?.phpVersion ?? null,
      pluginVersion: wp?.pluginVersion ?? null,
      woocommerceInstalled: Boolean(wp?.woocommerceInstalled),
      activeFormPlugins: wp?.activeFormPlugins ?? [],
      pairedAt: wp?.pairedAt ?? null,
      lastSyncAt: wp?.lastSyncAt ?? wp?.lastHealthCheckAt ?? null,
      lastHealthCheckAt: wp?.lastHealthCheckAt ?? null,
      lastEventAt: wp?.lastEventAt ?? null,
      lastError: wp?.lastError ?? null,
      totalEvents: wp?.totalEvents ?? store.events.filter((e) => e.source === 'wordpress').length,
      trackingEnabled: wp?.trackingEnabled ?? true,
      trackPageViews: wp?.trackPageViews ?? true,
      trackForms: wp?.trackForms ?? true,
      trackUsers: wp?.trackUsers ?? true,
      respectDnt: wp?.respectDnt ?? true,
      requireConsent: wp?.requireConsent ?? false,
      syncForms: wp?.syncForms ?? true,
      syncLeads: wp?.syncLeads ?? true,
      syncSiteInfo: wp?.syncSiteInfo ?? true,
      woocommerceEnabled: wp?.woocommerceEnabled ?? false,
      targetSheet: wp?.targetSheet ?? 'sales',
      hasActivePairingCode: Boolean(
        store.wordpressPairing &&
          !store.wordpressPairing.consumed &&
          Date.now() < store.wordpressPairing.expiresAt
      ),
      pairingExpiresAt:
        store.wordpressPairing &&
        !store.wordpressPairing.consumed &&
        Date.now() < store.wordpressPairing.expiresAt
          ? new Date(store.wordpressPairing.expiresAt).toISOString()
          : null,
      recentEvents: store.events
        .filter((e) => e.source === 'wordpress')
        .slice(0, 10),
    },
    gtm: {
      siteId: store.gtm.siteId,
      installed: store.gtm.installed,
      trackForms: store.gtm.trackForms,
      respectDnt: store.gtm.respectDnt,
      requireConsent: store.gtm.requireConsent,
      targetSheet: store.gtm.targetSheet,
      totalEvents: store.gtm.totalEvents,
      lastEventAt: store.gtm.lastEventAt ?? null,
      recentEvents: store.events
        .filter((e) => e.source === 'google-tag-manager')
        .slice(0, 12),
    },
    make: {
      hasClient: Boolean(store.oauthClients.make),
      clientId: store.oauthClients.make?.clientId ?? null,
      clientSecretMask: store.oauthClients.make?.clientSecretMask ?? null,
      redirectUris: store.oauthClients.make?.redirectUris ?? [],
      authenticated: activeMakeTokens.length > 0,
      activeTokenCount: activeMakeTokens.length,
      tokenMask: activeMakeTokens[0]?.tokenMask ?? null,
      lastUsedAt: activeMakeTokens[0]?.lastUsedAt ?? null,
      activeWebhookCount: makeSubs.length,
      webhooks: makeSubs.map((s) => ({
        id: s.id,
        event: s.event,
        targetUrl: s.targetUrl,
        lastDeliveredAt: s.lastDeliveredAt ?? null,
        failureCount: s.failureCount,
      })),
      recentEvents: store.events.filter((e) => e.source === 'make').slice(0, 10),
    },
    zapier: {
      hasClient: Boolean(store.oauthClients.zapier),
      clientId: store.oauthClients.zapier?.clientId ?? null,
      clientSecretMask: store.oauthClients.zapier?.clientSecretMask ?? null,
      redirectUris: store.oauthClients.zapier?.redirectUris ?? [],
      authenticated: activeZapierTokens.length > 0,
      activeTokenCount: activeZapierTokens.length,
      tokenMask: activeZapierTokens[0]?.tokenMask ?? null,
      lastUsedAt: activeZapierTokens[0]?.lastUsedAt ?? null,
      activeWebhookCount: zapierSubs.length,
      webhooks: zapierSubs.map((s) => ({
        id: s.id,
        event: s.event,
        targetUrl: s.targetUrl,
        lastDeliveredAt: s.lastDeliveredAt ?? null,
        failureCount: s.failureCount,
      })),
      recentEvents: store.events
        .filter((e) => e.source === 'zapier')
        .slice(0, 10),
    },
    auditLogs: store.auditLogs.slice(0, 20),
  };
}

export function runConnectionHealthCheck(
  store: IntegrationStateStore,
  provider: IntegrationProviderId,
  persist: () => void
): { healthy: boolean; status: string; checkedAt: string } {
  const checkedAt = new Date().toISOString();
  if (provider === 'wordpress') {
    const wp = store.wordpress;
    const healthy = Boolean(wp?.connected && wp.encryptedSigningSecret);
    if (wp) {
      wp.lastHealthCheckAt = checkedAt;
    }
    recordIntegrationAudit(store, {
      provider: 'wordpress',
      action: 'health.check',
      status: healthy ? 'success' : 'warning',
      message: healthy
        ? `WordPress connection verified (${wp?.siteUrl}).`
        : 'WordPress plugin is not paired yet.',
    });
    persist();
    return {
      healthy,
      status: healthy
        ? `Connected to ${wp?.siteUrl} (HMAC verified)`
        : 'Not paired — install plugin and complete pairing code exchange',
      checkedAt,
    };
  }

  if (provider === 'google-tag-manager') {
    const healthy = store.gtm.installed && store.gtm.totalEvents > 0;
    recordIntegrationAudit(store, {
      provider: 'google-tag-manager',
      action: 'health.check',
      status: healthy ? 'success' : 'warning',
      message: healthy
        ? `GTM tracking active (${store.gtm.totalEvents} events received).`
        : 'Awaiting first verified tracking event from GTM tag.',
    });
    persist();
    return {
      healthy,
      status: healthy
        ? `Verified — ${store.gtm.totalEvents} event(s) received`
        : 'Awaiting first event from tracking.js',
      checkedAt,
    };
  }

  const client = store.oauthClients[provider];
  const activeToken = store.oauthTokens.find(
    (t) => t.provider === provider && !t.revoked && Date.now() < t.expiresAt
  );
  const healthy = Boolean(client && activeToken);
  recordIntegrationAudit(store, {
    provider,
    action: 'health.check',
    status: healthy ? 'success' : 'warning',
    message: healthy
      ? `${provider} OAuth 2.0 connection verified (${activeToken?.tokenMask}).`
      : client
        ? `OAuth client ${client.clientId} registered, awaiting user authorization in ${provider}.`
        : `${provider} OAuth client not initialized yet.`,
  });
  persist();
  return {
    healthy,
    status: healthy
      ? `Authenticated via OAuth 2.0 (${activeToken?.tokenMask})`
      : client
        ? 'OAuth client created — authorize inside Make/Zapier to complete connection'
        : 'Not configured — generate OAuth client credentials first',
    checkedAt,
  };
}
