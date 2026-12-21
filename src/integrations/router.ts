import crypto from 'crypto';
import express from 'express';
import type { Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import type { PipelineRow } from '../types/management.ts';
import {
  completeWordPressPairing,
  connectWordPressWithApiToken,
  createOrRotateOAuthClient,
  exchangeOAuthCodeForToken,
  generateWordPressPairingCode,
  isValidOAuthRedirectUri,
  issueOAuthAuthorizationCode,
  refreshOAuthAccessToken,
  revokeProviderOAuth,
  verifyBearerOAuthToken,
} from './auth-manager.ts';
import {
  buildSafeIntegrationOverview,
  runConnectionHealthCheck,
} from './connection-manager.ts';
import { decryptSecret, encryptSecret, generateRandomToken, hashSecret, safeCompareHex } from './credentials.ts';
import {
  createCanonicalEvent,
  dispatchIntegrationEvent,
  type HostAppContext,
} from './dispatcher.ts';
import { recordIntegrationAudit } from './event-log.ts';
import { ORDERED_INTEGRATION_IDS } from './registry.ts';
import { renderTrackingScript } from './tracking-script.ts';
import type { IntegrationProviderId } from './types.ts';
import {
  ReplayProtectionCache,
  sanitizeEventProperties,
  SlidingWindowRateLimiter,
  verifyHmacRequest,
} from './validation.ts';
import { validateWebhookUrlWithDns } from '../../server/security.ts';
import { writeDirectoryZipFiles } from './zip-builder.ts';

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getClientIp(req: Request): string {
  const ip = typeof req.ip === 'string' ? req.ip.trim() : '';
  if (ip) return ip;
  return req.socket?.remoteAddress || 'unknown';
}

function getRawBody(req: Request): string {
  const withRaw = req as Request & { rawBody?: string };
  if (typeof withRaw.rawBody === 'string') {
    return withRaw.rawBody;
  }
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'DELETE') {
    return '';
  }
  return JSON.stringify(req.body ?? {});
}

export function createIntegrationsRouter(
  ctx: HostAppContext,
  projectRootDir: string
): express.Router {
  const router = express.Router();

  const wpReplayCache = new ReplayProtectionCache(10 * 60 * 1000);
  const wpEventDedupCache = new ReplayProtectionCache(15 * 60 * 1000);
  const gtmDedupCache = new ReplayProtectionCache(15 * 60 * 1000);
  const oauthCsrfTokens = new Map<string, number>();

  const pairLimiter = new SlidingWindowRateLimiter(12, 60 * 1000);
  const wpEventLimiter = new SlidingWindowRateLimiter(180, 60 * 1000);
  const gtmLimiter = new SlidingWindowRateLimiter(180, 60 * 1000);
  const oauthLimiter = new SlidingWindowRateLimiter(30, 60 * 1000);
  const apiV1Limiter = new SlidingWindowRateLimiter(120, 60 * 1000);

  function verifyWorkspaceApiToken(rawToken: string): { valid: boolean; error?: string } {
    const cleaned = rawToken.trim();
    if (!cleaned) {
      return { valid: false, error: 'API token is required.' };
    }
    const tokens = ctx.getApiTokens ? ctx.getApiTokens() : [];
    const incomingHash = hashSecret(cleaned);
    const matched = tokens.find((t) => {
      if (t.status !== 'Active') return false;
      const storedHash =
        typeof t.tokenHash === 'string' && t.tokenHash.length === 64
          ? t.tokenHash
          : t.tokenValue
            ? hashSecret(t.tokenValue)
            : '';
      return storedHash ? safeCompareHex(incomingHash, storedHash) : false;
    });
    if (!matched) {
      return { valid: false, error: 'Invalid or revoked LedgerOps API access token.' };
    }
    if (matched.expirationLabel && matched.expirationLabel !== 'Never') {
      const expTs = Date.parse(`${matched.expirationLabel}T23:59:59Z`);
      if (Number.isFinite(expTs) && Date.now() > expTs) {
        return { valid: false, error: 'LedgerOps API access token has expired.' };
      }
    }
    ctx.markApiTokenUsed?.(matched.id);
    return { valid: true };
  }

  // =========================================================================
  // PUBLIC TRACKING SCRIPT (/integration/tracking.js)
  // =========================================================================
  router.get('/integration/tracking.js', (_req: Request, res: Response) => {
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(renderTrackingScript());
  });

  // =========================================================================
  // CONSOLE UI MANAGEMENT ENDPOINTS
  // =========================================================================
  router.get('/api/integrations/overview', (_req: Request, res: Response) => {
    res.json(buildSafeIntegrationOverview(ctx.getStore()));
  });

  router.post(
    '/api/integrations/:provider/health',
    (req: Request, res: Response) => {
      const provider = req.params.provider as IntegrationProviderId;
      if (!ORDERED_INTEGRATION_IDS.includes(provider)) {
        res.status(404).json({ error: 'Integration provider not found.' });
        return;
      }
      const result = runConnectionHealthCheck(ctx.getStore(), provider, ctx.saveAll);
      res.json(result);
    }
  );

  // WordPress console controls
  router.post(
    '/api/integrations/wordpress/pair/start',
    (req: Request, res: Response) => {
      const { targetSheet } = (req.body ?? {}) as { targetSheet?: string };
      const sheet =
        typeof targetSheet === 'string' && ctx.getPipelineSheet(targetSheet)
          ? targetSheet
          : 'sales';
      const result = generateWordPressPairingCode(ctx.getStore(), sheet, ctx.saveAll);
      res.status(201).json(result);
    }
  );

  router.patch(
    '/api/integrations/wordpress/settings',
    (req: Request, res: Response) => {
      const store = ctx.getStore();
      if (!store.wordpress) {
        res.status(404).json({ error: 'WordPress is not connected yet.' });
        return;
      }
      const body = req.body as Partial<{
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
      }>;
      if (typeof body.trackingEnabled === 'boolean') store.wordpress.trackingEnabled = body.trackingEnabled;
      if (typeof body.trackPageViews === 'boolean') store.wordpress.trackPageViews = body.trackPageViews;
      if (typeof body.trackForms === 'boolean') store.wordpress.trackForms = body.trackForms;
      if (typeof body.trackUsers === 'boolean') store.wordpress.trackUsers = body.trackUsers;
      if (typeof body.respectDnt === 'boolean') store.wordpress.respectDnt = body.respectDnt;
      if (typeof body.requireConsent === 'boolean') store.wordpress.requireConsent = body.requireConsent;
      if (typeof body.syncForms === 'boolean') store.wordpress.syncForms = body.syncForms;
      if (typeof body.syncLeads === 'boolean') store.wordpress.syncLeads = body.syncLeads;
      if (typeof body.syncSiteInfo === 'boolean') {
        store.wordpress.syncSiteInfo = body.syncSiteInfo;
      }
      if (typeof body.woocommerceEnabled === 'boolean') {
        store.wordpress.woocommerceEnabled = body.woocommerceEnabled;
      }
      if (
        typeof body.targetSheet === 'string' &&
        ctx.getPipelineSheet(body.targetSheet)
      ) {
        store.wordpress.targetSheet = body.targetSheet;
      }
      store.wordpress.lastSyncAt = new Date().toISOString();
      recordIntegrationAudit(store, {
        provider: 'wordpress',
        action: 'wordpress.settings_updated',
        status: 'success',
        message: 'Updated WordPress tracking and synchronization preferences.',
      });
      ctx.saveAll();
      res.json(buildSafeIntegrationOverview(store).wordpress);
    }
  );

  router.delete(
    '/api/integrations/wordpress/disconnect',
    (_req: Request, res: Response) => {
      const store = ctx.getStore();
      const prevSite = store.wordpress?.siteUrl;
      store.wordpress = null;
      store.wordpressPairing = null;
      recordIntegrationAudit(store, {
        provider: 'wordpress',
        action: 'wordpress.disconnected',
        status: 'success',
        message: prevSite
          ? `Disconnected WordPress site ${prevSite} and revoked credentials.`
          : 'Cleared WordPress pairing state.',
      });
      ctx.saveAll();
      res.status(204).send();
    }
  );

  async function serveWordPressPluginZip(_req: Request, res: Response) {
    try {
      const baseDir = path.resolve(projectRootDir, 'integrations', 'wordpress-plugin');
      const pluginDir = path.resolve(baseDir, 'ledgerops-connector');
      if (
        !pluginDir.startsWith(baseDir + path.sep) ||
        !fs.existsSync(pluginDir)
      ) {
        res.status(404).json({ error: 'WordPress plugin package not found.' });
        return;
      }
      const pluginZipPath = path.resolve(baseDir, 'ledgerops-connector.zip');
      const zipBuffer = await writeDirectoryZipFiles(pluginDir, 'ledgerops-connector', [
        pluginZipPath,
      ]);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Length', String(zipBuffer.length));
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="ledgerops-connector.zip"'
      );
      res.send(zipBuffer);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to package WordPress plugin ZIP.',
      });
    }
  }

  router.get('/api/integrations/wordpress/download', (req, res) => {
    void serveWordPressPluginZip(req, res);
  });

  // GTM console controls
  router.put('/api/integrations/gtm/settings', (req: Request, res: Response) => {
    const store = ctx.getStore();
    const body = req.body as Partial<{
      trackForms: boolean;
      respectDnt: boolean;
      requireConsent: boolean;
      targetSheet: string;
    }>;
    if (typeof body.trackForms === 'boolean') store.gtm.trackForms = body.trackForms;
    if (typeof body.respectDnt === 'boolean') store.gtm.respectDnt = body.respectDnt;
    if (typeof body.requireConsent === 'boolean') {
      store.gtm.requireConsent = body.requireConsent;
    }
    if (
      typeof body.targetSheet === 'string' &&
      ctx.getPipelineSheet(body.targetSheet)
    ) {
      store.gtm.targetSheet = body.targetSheet;
    }
    recordIntegrationAudit(store, {
      provider: 'google-tag-manager',
      action: 'gtm.settings_updated',
      status: 'success',
      message: 'Updated Google Tag Manager tracking privacy and sync settings.',
    });
    ctx.saveAll();
    res.json(buildSafeIntegrationOverview(store).gtm);
  });

  // OAuth client console controls for Make & Zapier
  router.post(
    '/api/integrations/oauth/client/:provider',
    (req: Request, res: Response) => {
      const provider = req.params.provider;
      if (provider !== 'make' && provider !== 'zapier') {
        res.status(404).json({ error: 'OAuth provider must be make or zapier.' });
        return;
      }
      const { redirectUri } = (req.body ?? {}) as { redirectUri?: string };
      const { client, plainClientSecret } = createOrRotateOAuthClient(
        ctx.getStore(),
        provider,
        redirectUri,
        ctx.saveAll
      );
      res.status(201).json({
        clientId: client.clientId,
        clientSecret: plainClientSecret, // Returned ONCE upon creation
        clientSecretMask: client.clientSecretMask,
        redirectUris: client.redirectUris,
      });
    }
  );

  router.post(
    '/api/integrations/oauth/revoke/:provider',
    (req: Request, res: Response) => {
      const provider = req.params.provider;
      if (provider !== 'make' && provider !== 'zapier') {
        res.status(404).json({ error: 'OAuth provider must be make or zapier.' });
        return;
      }
      revokeProviderOAuth(ctx.getStore(), provider, ctx.saveAll);
      res.json({ revoked: true, provider });
    }
  );

  // =========================================================================
  // WORDPRESS PLUGIN SERVER-TO-SERVER API
  // =========================================================================
  function handleWordPressConnectOrRegister(req: Request, res: Response) {
    const ip = getClientIp(req);
    const limit = pairLimiter.allow(`wp-pair:${ip}`);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSeconds));
      res.status(429).json({ error: 'Too many connection attempts. Try again later.' });
      return;
    }

    const body = (req.body ?? {}) as {
      pairingCode?: string;
      apiToken?: string;
      siteUrl?: string;
      siteName?: string;
      wpVersion?: string;
      phpVersion?: string;
      pluginVersion?: string;
      woocommerceInstalled?: boolean;
      activeFormPlugins?: string[];
      preferredSiteId?: string;
      targetSheet?: string;
    };

    if (!body.siteUrl?.trim()) {
      res.status(400).json({ error: 'siteUrl is required.' });
      return;
    }
    if (!body.pairingCode?.trim() && !body.apiToken?.trim()) {
      res.status(400).json({
        error: 'Either pairingCode or apiToken is required to authenticate this WordPress site.',
      });
      return;
    }

    const result = body.pairingCode?.trim()
      ? completeWordPressPairing(
          ctx.getStore(),
          {
            pairingCode: body.pairingCode,
            siteUrl: body.siteUrl,
            siteName: body.siteName || body.siteUrl,
            wpVersion: body.wpVersion,
            phpVersion: body.phpVersion,
            pluginVersion: body.pluginVersion,
            woocommerceInstalled: body.woocommerceInstalled,
            activeFormPlugins: body.activeFormPlugins,
            preferredSiteId: body.preferredSiteId,
          },
          ctx.saveAll
        )
      : connectWordPressWithApiToken(
          ctx.getStore(),
          {
            apiToken: body.apiToken || '',
            siteUrl: body.siteUrl,
            siteName: body.siteName || body.siteUrl,
            wpVersion: body.wpVersion,
            phpVersion: body.phpVersion,
            pluginVersion: body.pluginVersion,
            woocommerceInstalled: body.woocommerceInstalled,
            activeFormPlugins: body.activeFormPlugins,
            preferredSiteId: body.preferredSiteId,
            targetSheet:
              typeof body.targetSheet === 'string' && ctx.getPipelineSheet(body.targetSheet)
                ? body.targetSheet
                : 'sales',
          },
          verifyWorkspaceApiToken,
          ctx.saveAll
        );

    if (!result.ok || !result.siteId || !result.signingSecret || !result.connection) {
      res.status(400).json({ error: result.error || 'Connection failed.' });
      return;
    }

    res.status(201).json({
      connected: true,
      siteId: result.siteId,
      signingSecret: result.signingSecret, // Issued once during server-to-server handshake
      targetSheet: result.connection.targetSheet,
      trackingEnabled: result.connection.trackingEnabled ?? true,
      syncForms: result.connection.syncForms,
      syncLeads: result.connection.syncLeads,
      syncSiteInfo: result.connection.syncSiteInfo,
      woocommerceEnabled: result.connection.woocommerceEnabled,
    });
  }

  router.post('/api/integrations/wordpress/pair/complete', handleWordPressConnectOrRegister);
  router.post('/api/integrations/wordpress/connect', handleWordPressConnectOrRegister);
  router.post('/api/integrations/wordpress/register', handleWordPressConnectOrRegister);

  function authenticateWordPressHmac(
    req: Request,
    res: Response
  ): { ok: boolean; siteId?: string } {
    const store = ctx.getStore();
    const wp = store.wordpress;
    const siteIdHeader = req.header('x-ledgerops-site-id')?.trim();
    const timestampHeader = req.header('x-ledgerops-timestamp')?.trim();
    const nonceHeader = req.header('x-ledgerops-nonce')?.trim();
    const signatureHeader = req.header('x-ledgerops-signature')?.trim();

    if (!wp || !wp.connected || !wp.encryptedSigningSecret) {
      res.status(401).json({ error: 'WordPress site is not paired.' });
      return { ok: false };
    }
    if (!siteIdHeader || siteIdHeader !== wp.siteId) {
      res.status(401).json({ error: 'Invalid WordPress site identifier.' });
      return { ok: false };
    }

    const secret = decryptSecret(wp.encryptedSigningSecret);
    if (!secret) {
      res.status(500).json({ error: 'Unable to verify site credentials.' });
      return { ok: false };
    }

    const verification = verifyHmacRequest({
      secret,
      timestampHeader,
      nonceHeader,
      signatureHeader,
      rawBody: getRawBody(req),
      replayCache: wpReplayCache,
    });

    if (!verification.ok) {
      wp.lastError = verification.error;
      recordIntegrationAudit(store, {
        provider: 'wordpress',
        action: 'wordpress.auth_failed',
        status: 'warning',
        message: verification.error || 'HMAC verification failed.',
      });
      ctx.saveAll();
      res.status(401).json({ error: verification.error });
      return { ok: false };
    }

    return { ok: true, siteId: wp.siteId };
  }

  function handleWordPressHealthOrVerify(req: Request, res: Response) {
    const auth = authenticateWordPressHmac(req, res);
    if (!auth.ok) return;

    const store = ctx.getStore();
    const wp = store.wordpress!;
    const nowIso = new Date().toISOString();
    wp.lastHealthCheckAt = nowIso;
    wp.lastSyncAt = nowIso;
    wp.lastError = undefined;
    ctx.saveAll();

    res.json({
      connected: true,
      siteId: wp.siteId,
      siteUrl: wp.siteUrl,
      siteName: wp.siteName,
      trackingEnabled: wp.trackingEnabled ?? true,
      syncForms: wp.syncForms,
      syncLeads: wp.syncLeads,
      syncSiteInfo: wp.syncSiteInfo,
      woocommerceEnabled: wp.woocommerceEnabled,
      targetSheet: wp.targetSheet,
      totalEvents: wp.totalEvents ?? 0,
      checkedAt: wp.lastHealthCheckAt,
    });
  }

  router.get('/api/integrations/wordpress/health', handleWordPressHealthOrVerify);
  router.get('/api/integrations/wordpress/status', handleWordPressHealthOrVerify);
  router.post('/api/integrations/wordpress/verify', handleWordPressHealthOrVerify);

  router.post('/api/integrations/wordpress/site-info', (req: Request, res: Response) => {
    const auth = authenticateWordPressHmac(req, res);
    if (!auth.ok) return;

    const clean = sanitizeEventProperties(req.body ?? {});
    const store = ctx.getStore();
    const wp = store.wordpress!;
    const nowIso = new Date().toISOString();

    if (typeof clean.siteName === 'string' && clean.siteName) {
      wp.siteName = clean.siteName.slice(0, 120);
    }
    if (typeof clean.wpVersion === 'string') {
      wp.wpVersion = clean.wpVersion.slice(0, 32);
    }
    if (typeof clean.phpVersion === 'string') {
      wp.phpVersion = clean.phpVersion.slice(0, 32);
    }
    if (typeof clean.pluginVersion === 'string') {
      wp.pluginVersion = clean.pluginVersion.slice(0, 32);
    }
    if (typeof clean.woocommerceInstalled === 'boolean') {
      wp.woocommerceInstalled = clean.woocommerceInstalled;
    }
    if (Array.isArray(clean.activeFormPlugins)) {
      wp.activeFormPlugins = clean.activeFormPlugins
        .slice(0, 10)
        .map((item) => String(item).slice(0, 50));
    }

    wp.lastSyncAt = nowIso;
    wp.lastError = undefined;
    recordIntegrationAudit(store, {
      provider: 'wordpress',
      action: 'wordpress.site_info_synced',
      status: 'success',
      message: `Synchronized site metadata for ${wp.siteName} (WP ${wp.wpVersion ?? 'unknown'}).`,
    });
    ctx.saveAll();

    res.json({
      synced: true,
      siteId: wp.siteId,
      siteName: wp.siteName,
      wpVersion: wp.wpVersion,
      phpVersion: wp.phpVersion,
      pluginVersion: wp.pluginVersion,
      syncedAt: nowIso,
    });
  });

  router.put('/api/integrations/wordpress/settings', (req: Request, res: Response) => {
    const auth = authenticateWordPressHmac(req, res);
    if (!auth.ok) return;

    const store = ctx.getStore();
    const wp = store.wordpress!;
    const body = (req.body ?? {}) as Partial<{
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
    }>;

    if (typeof body.trackingEnabled === 'boolean') wp.trackingEnabled = body.trackingEnabled;
    if (typeof body.trackPageViews === 'boolean') wp.trackPageViews = body.trackPageViews;
    if (typeof body.trackForms === 'boolean') wp.trackForms = body.trackForms;
    if (typeof body.trackUsers === 'boolean') wp.trackUsers = body.trackUsers;
    if (typeof body.respectDnt === 'boolean') wp.respectDnt = body.respectDnt;
    if (typeof body.requireConsent === 'boolean') wp.requireConsent = body.requireConsent;
    if (typeof body.syncForms === 'boolean') wp.syncForms = body.syncForms;
    if (typeof body.syncLeads === 'boolean') wp.syncLeads = body.syncLeads;
    if (typeof body.syncSiteInfo === 'boolean') wp.syncSiteInfo = body.syncSiteInfo;
    if (typeof body.woocommerceEnabled === 'boolean') wp.woocommerceEnabled = body.woocommerceEnabled;

    wp.lastSyncAt = new Date().toISOString();
    wp.lastError = undefined;
    recordIntegrationAudit(store, {
      provider: 'wordpress',
      action: 'wordpress.settings_synced_by_plugin',
      status: 'success',
      message: 'Synced tracking and webhook preferences from WordPress plugin.',
    });
    ctx.saveAll();
    res.json({ updated: true, syncedAt: wp.lastSyncAt });
  });

  router.post('/api/integrations/wordpress/events', (req: Request, res: Response) => {
    const auth = authenticateWordPressHmac(req, res);
    if (!auth.ok || !auth.siteId) return;

    const limit = wpEventLimiter.allow(`wp-evt:${auth.siteId}`);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSeconds));
      res.status(429).json({ error: 'WordPress event rate limit exceeded.' });
      return;
    }

    const body = (req.body ?? {}) as {
      event?: string;
      eventId?: string;
      data?: Record<string, unknown>;
    };
    const allowedEvents = new Set([
      'page.view',
      'landing_page.view',
      'user.registered',
      'form.submitted',
      'contact_form.submitted',
      'lead.created',
      'site.info_synced',
      'order.created',
      'woocommerce.order_created',
      'woocommerce.purchase',
      'custom.event',
    ]);

    const eventName = typeof body.event === 'string' ? body.event.trim() : '';
    if (!allowedEvents.has(eventName)) {
      res.status(400).json({ error: 'Unsupported WordPress event type.' });
      return;
    }

    const eventId =
      typeof body.eventId === 'string' && body.eventId.trim()
        ? body.eventId.trim().slice(0, 120)
        : '';
    if (eventId && !wpEventDedupCache.consume(`wp:${auth.siteId}:${eventId}`)) {
      res.status(200).json({ accepted: true, duplicate: true });
      return;
    }

    const store = ctx.getStore();
    const wp = store.wordpress!;
    const cleanData = sanitizeEventProperties(body.data ?? {});

    if (eventName === 'site.info_synced') {
      if (typeof cleanData.siteName === 'string' && cleanData.siteName) {
        wp.siteName = cleanData.siteName.slice(0, 120);
      }
      if (typeof cleanData.wpVersion === 'string') {
        wp.wpVersion = cleanData.wpVersion.slice(0, 32);
      }
      if (typeof cleanData.phpVersion === 'string') {
        wp.phpVersion = cleanData.phpVersion.slice(0, 32);
      }
      if (typeof cleanData.pluginVersion === 'string') {
        wp.pluginVersion = cleanData.pluginVersion.slice(0, 32);
      }
    }

    const canonical = createCanonicalEvent({
      event: eventName === 'order.created' ? 'woocommerce.order_created' : eventName,
      source: 'wordpress',
      siteId: wp.siteId,
      data: cleanData,
      signatureVerified: true,
    });

    const dispatched = dispatchIntegrationEvent(ctx, canonical, {
      targetSheetId: wp.targetSheet,
    });

    wp.totalEvents = (wp.totalEvents ?? 0) + 1;
    wp.lastEventAt = canonical.timestamp;
    wp.lastSyncAt = canonical.timestamp;
    wp.lastError = undefined;
    ctx.saveAll();

    res.status(202).json({
      accepted: true,
      eventId: canonical.id,
      createdRowId: dispatched.createdRowId,
    });
  });

  router.post(
    '/api/integrations/wordpress/disconnect',
    (req: Request, res: Response) => {
      const auth = authenticateWordPressHmac(req, res);
      if (!auth.ok) return;

      const store = ctx.getStore();
      const prevSite = store.wordpress?.siteUrl;
      store.wordpress = null;
      store.wordpressPairing = null;
      recordIntegrationAudit(store, {
        provider: 'wordpress',
        action: 'wordpress.disconnected_by_plugin',
        status: 'success',
        message: `WordPress plugin initiated disconnection (${prevSite ?? 'site'}).`,
      });
      ctx.saveAll();
      res.json({ disconnected: true });
    }
  );

  // =========================================================================
  // GOOGLE TAG MANAGER TRACKING COLLECTOR
  // =========================================================================
  function setGtmCorsHeaders(_req: Request, res: Response): void {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Max-Age', '86400');
  }

  router.options('/api/integrations/gtm/collect', (req: Request, res: Response) => {
    setGtmCorsHeaders(req, res);
    res.status(204).send();
  });

  router.post('/api/integrations/gtm/collect', (req: Request, res: Response) => {
    setGtmCorsHeaders(req, res);

    const hostname = (req.hostname || '').toLowerCase();
    const isLocalHost =
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '::1' ||
      hostname.endsWith('.local');
    if (process.env.NODE_ENV === 'production' && !isLocalHost && req.protocol !== 'https') {
      res.status(403).json({ error: 'HTTPS is required for production tracking requests.' });
      return;
    }

    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      res.status(400).json({ error: 'Invalid JSON tracking payload.' });
      return;
    }

    const ip = getClientIp(req);
    const body = req.body as {
      siteId?: string;
      eventId?: string;
      event?: string;
      timestamp?: string;
      pageUrl?: string;
      pageTitle?: string;
      referrer?: string;
      properties?: Record<string, unknown>;
    };

    const siteId = typeof body.siteId === 'string' ? body.siteId.trim() : '';
    const store = ctx.getStore();
    if (!siteId || siteId !== store.gtm.siteId) {
      res.status(404).json({ error: 'Unknown GTM tracking site ID.' });
      return;
    }

    const limit = gtmLimiter.allow(`gtm:${ip}:${siteId}`);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSeconds));
      res.status(429).json({ error: 'Tracking rate limit exceeded.' });
      return;
    }

    const eventId =
      typeof body.eventId === 'string' && body.eventId.trim()
        ? body.eventId.trim().slice(0, 120)
        : '';
    if (eventId && !gtmDedupCache.consume(`gtm:${siteId}:${eventId}`)) {
      res.status(200).json({ accepted: true, duplicate: true });
      return;
    }

    const rawEventName =
      typeof body.event === 'string' ? body.event.trim().toLowerCase() : '';
    if (!rawEventName || !/^[a-z0-9._-]{2,80}$/.test(rawEventName)) {
      res.status(400).json({ error: 'Valid tracking event name is required.' });
      return;
    }

    const eventMapping: Record<string, string> = {
      page_view: 'page.view',
      'page.view': 'page.view',
      landing_page_view: 'landing_page.view',
      'landing_page.view': 'landing_page.view',
      form_submitted: 'form.submitted',
      'form.submitted': 'form.submitted',
      lead_created: 'lead.created',
      'lead.created': 'lead.created',
      conversion_completed: 'conversion.completed',
      'conversion.completed': 'conversion.completed',
    };
    const canonicalName = eventMapping[rawEventName] || rawEventName;

    const mergedData = sanitizeEventProperties({
      ...(body.properties ?? {}),
      ...(body.pageUrl ? { pageUrl: body.pageUrl } : {}),
      ...(body.pageTitle ? { pageTitle: body.pageTitle } : {}),
      ...(body.referrer ? { referrer: body.referrer } : {}),
    });

    const canonical = createCanonicalEvent({
      event: canonicalName,
      source: 'google-tag-manager',
      siteId: store.gtm.siteId,
      data: mergedData,
    });

    const dispatched = dispatchIntegrationEvent(ctx, canonical, {
      targetSheetId: store.gtm.targetSheet,
    });

    store.gtm.installed = true;
    store.gtm.totalEvents += 1;
    store.gtm.lastEventAt = canonical.timestamp;
    ctx.saveAll();

    res.status(202).json({
      accepted: true,
      installed: true,
      eventId: canonical.id,
      totalEvents: store.gtm.totalEvents,
      lastEventAt: store.gtm.lastEventAt,
      createdRowId: dispatched.createdRowId,
    });
  });

  // =========================================================================
  // OAUTH 2.0 PROVIDER ENDPOINTS FOR MAKE & ZAPIER CUSTOM APPS
  // =========================================================================
  router.get('/api/oauth/authorize', (req: Request, res: Response) => {
    const clientId = String(req.query.client_id ?? '').trim();
    const redirectUri = String(req.query.redirect_uri ?? '').trim();
    const responseType = String(req.query.response_type ?? 'code').trim();
    const stateParam = String(req.query.state ?? '').trim();
    const scopeParam = String(
      req.query.scope ?? 'leads:read leads:write accounts:read accounts:write pipeline:read pipeline:write events:write webhooks:manage'
    ).trim();
    const codeChallenge = String(req.query.code_challenge ?? '').trim();
    const codeChallengeMethod = String(req.query.code_challenge_method ?? '').trim();

    const store = ctx.getStore();
    const client =
      store.oauthClients.make?.clientId === clientId
        ? store.oauthClients.make
        : store.oauthClients.zapier?.clientId === clientId
          ? store.oauthClients.zapier
          : null;

    if (!client) {
      res.status(400).send('Invalid client_id.');
      return;
    }
    if (responseType !== 'code') {
      res.status(400).send('Only response_type=code is supported.');
      return;
    }
    if (!isValidOAuthRedirectUri(redirectUri, client.redirectUris)) {
      res.status(400).send('Invalid or unapproved redirect_uri.');
      return;
    }

    const csrfToken = crypto.randomBytes(24).toString('hex');
    oauthCsrfTokens.set(csrfToken, Date.now() + 10 * 60 * 1000);

    const scopesList = scopeParam.split(/\s+/).filter(Boolean);
    const scopeItemsHtml = scopesList
      .map(
        (s) =>
          `<li style="padding:4px 0;font-family:monospace;font-size:12px;color:#334155;">${escapeHtml(s)}</li>`
      )
      .join('');

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Authorize ${escapeHtml(client.name)}</title>
</head>
<body style="margin:0;background:#f8fafc;font-family:system-ui,-apple-system,sans-serif;color:#0f172a;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:24px;">
  <div style="max-width:440px;width:100%;background:#fff;border:1px solid #e2e8f0;border-radius:16px;padding:28px;box-shadow:0 10px 25px rgba(15,23,42,0.06);">
    <p style="margin:0 0 6px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#64748b;">LedgerOps OAuth 2.0</p>
    <h1 style="margin:0 0 8px;font-size:20px;font-weight:600;">Authorize ${escapeHtml(client.name)}</h1>
    <p style="margin:0 0 18px;font-size:13px;line-height:1.5;color:#475569;">
      <strong>${escapeHtml(client.name)}</strong> is requesting permission to connect with your LedgerOps workspace.
    </p>
    <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:12px 14px;margin-bottom:20px;">
      <p style="margin:0 0 6px;font-size:12px;font-weight:600;color:#0f172a;">Requested scopes:</p>
      <ul style="margin:0;padding-left:18px;">${scopeItemsHtml}</ul>
    </div>
    <form method="POST" action="/api/oauth/authorize" style="display:flex;gap:10px;justify-content:flex-end;">
      <input type="hidden" name="csrf_token" value="${escapeHtml(csrfToken)}" />
      <input type="hidden" name="client_id" value="${escapeHtml(client.clientId)}" />
      <input type="hidden" name="redirect_uri" value="${escapeHtml(redirectUri)}" />
      <input type="hidden" name="state" value="${escapeHtml(stateParam)}" />
      <input type="hidden" name="scope" value="${escapeHtml(scopeParam)}" />
      <input type="hidden" name="code_challenge" value="${escapeHtml(codeChallenge)}" />
      <input type="hidden" name="code_challenge_method" value="${escapeHtml(codeChallengeMethod)}" />
      <button type="submit" name="decision" value="deny" style="padding:10px 16px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;color:#334155;font-size:13px;font-weight:600;cursor:pointer;">Cancel</button>
      <button type="submit" name="decision" value="approve" style="padding:10px 18px;border-radius:8px;border:0;background:#0f172a;color:#fff;font-size:13px;font-weight:600;cursor:pointer;">Approve &amp; Connect</button>
    </form>
  </div>
</body>
</html>`);
  });

  router.post(
    '/api/oauth/authorize',
    express.urlencoded({ extended: false }),
    (req: Request, res: Response) => {
      const body = (req.body ?? {}) as Record<string, string>;
      const csrfToken = body.csrf_token || '';
      const csrfExp = oauthCsrfTokens.get(csrfToken);
      oauthCsrfTokens.delete(csrfToken);

      if (!csrfExp || Date.now() > csrfExp) {
        res.status(403).send('Authorization session expired. Restart OAuth login.');
        return;
      }

      const clientId = (body.client_id || '').trim();
      const redirectUri = (body.redirect_uri || '').trim();
      const stateParam = (body.state || '').trim();
      const decision = body.decision || 'deny';
      const scopeParam = (body.scope || 'leads:read leads:write').trim();

      const store = ctx.getStore();
      const client =
        store.oauthClients.make?.clientId === clientId
          ? store.oauthClients.make
          : store.oauthClients.zapier?.clientId === clientId
            ? store.oauthClients.zapier
            : null;

      if (!client || !isValidOAuthRedirectUri(redirectUri, client.redirectUris)) {
        res.status(400).send('Invalid OAuth client or redirect_uri.');
        return;
      }

      const target = new URL(redirectUri);
      if (decision !== 'approve') {
        target.searchParams.set('error', 'access_denied');
        if (stateParam) target.searchParams.set('state', stateParam);
        res.redirect(target.toString());
        return;
      }

      const code = issueOAuthAuthorizationCode({
        client,
        redirectUri,
        scopes: scopeParam.split(/\s+/).filter(Boolean),
        codeChallenge: body.code_challenge || undefined,
        codeChallengeMethod: body.code_challenge_method || undefined,
      });

      target.searchParams.set('code', code);
      if (stateParam) target.searchParams.set('state', stateParam);
      res.redirect(target.toString());
    }
  );

  router.post(
    '/api/oauth/token',
    express.urlencoded({ extended: false }),
    (req: Request, res: Response) => {
      const ip = getClientIp(req);
      const limit = oauthLimiter.allow(`oauth:${ip}`);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({ error: 'rate_limit_exceeded' });
        return;
      }

      const body = (req.body ?? {}) as Record<string, string>;
      // Support HTTP Basic auth header as well as body client_id/client_secret
      let clientId = (body.client_id || '').trim();
      let clientSecret = (body.client_secret || '').trim();
      const authHeader = req.header('authorization');
      if (authHeader && authHeader.startsWith('Basic ')) {
        try {
          const decoded = Buffer.from(
            authHeader.slice('Basic '.length),
            'base64'
          ).toString('utf8');
          const sep = decoded.indexOf(':');
          if (sep > 0) {
            clientId = clientId || decoded.slice(0, sep);
            clientSecret = clientSecret || decoded.slice(sep + 1);
          }
        } catch {
          // Ignore malformed Basic header
        }
      }

      const grantType = (body.grant_type || '').trim();
      if (grantType === 'authorization_code') {
        const result = exchangeOAuthCodeForToken(
          ctx.getStore(),
          {
            code: body.code || '',
            clientId,
            clientSecret: clientSecret || undefined,
            redirectUri: body.redirect_uri || undefined,
            codeVerifier: body.code_verifier || undefined,
          },
          ctx.saveAll
        );
        if (!result.ok) {
          res.status(400).json({ error: 'invalid_grant', error_description: result.error });
          return;
        }
        res.json({
          access_token: result.accessToken,
          refresh_token: result.refreshToken,
          token_type: 'Bearer',
          expires_in: result.expiresIn,
          scope: result.scope,
        });
        return;
      }

      if (grantType === 'refresh_token') {
        const result = refreshOAuthAccessToken(
          ctx.getStore(),
          {
            refreshToken: body.refresh_token || '',
            clientId,
            clientSecret: clientSecret || undefined,
          },
          ctx.saveAll
        );
        if (!result.ok) {
          res.status(400).json({ error: 'invalid_grant', error_description: result.error });
          return;
        }
        res.json({
          access_token: result.accessToken,
          refresh_token: result.refreshToken,
          token_type: 'Bearer',
          expires_in: result.expiresIn,
          scope: result.scope,
        });
        return;
      }

      res.status(400).json({ error: 'unsupported_grant_type' });
    }
  );

  router.post(
    '/api/oauth/revoke',
    express.urlencoded({ extended: false }),
    (req: Request, res: Response) => {
      const token = String((req.body as Record<string, string>)?.token ?? '').trim();
      if (token) {
        const tokenHash = hashSecret(token);
        const store = ctx.getStore();
        for (const record of store.oauthTokens) {
          if (
            record.tokenHash === tokenHash ||
            record.refreshTokenHash === tokenHash
          ) {
            record.revoked = true;
          }
        }
        ctx.saveAll();
      }
      res.status(200).json({ revoked: true });
    }
  );

  // =========================================================================
  // MAKE & ZAPIER BEARER-PROTECTED AUTOMATION API (/api/integrations/v1/*)
  // =========================================================================
  function requireOAuth(req: Request, res: Response, scope: string) {
    const ip = getClientIp(req);
    const limit = apiV1Limiter.allow(`v1:${ip}`);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSeconds));
      res.status(429).json({ error: 'API rate limit exceeded.' });
      return null;
    }
    const auth = verifyBearerOAuthToken(
      ctx.getStore(),
      req.header('authorization'),
      scope
    );
    if (!auth.ok || !auth.token) {
      res.status(401).json({ error: auth.error || 'Unauthorized.' });
      return null;
    }
    return auth.token;
  }

  router.get('/api/integrations/oauth/me', (req: Request, res: Response) => {
    const token = requireOAuth(req, res, 'leads:read');
    if (!token) return;
    res.json({
      provider: token.provider,
      clientId: token.clientId,
      scopes: token.scopes,
      workspace: 'LedgerOps Console',
      connectedAt: token.createdAt,
    });
  });

  // Leads (backed by sales pipeline sheet)
  router.get('/api/integrations/v1/leads', (req: Request, res: Response) => {
    const token = requireOAuth(req, res, 'leads:read');
    if (!token) return;
    const sheet = ctx.getPipelineSheet('sales');
    const q = String(req.query.q ?? '').trim().toLowerCase();
    const rows = (sheet?.rows ?? []).filter((r) => {
      if (!q) return true;
      return Object.values(r.cells).some((v) => v.toLowerCase().includes(q));
    });
    res.json(
      rows.slice(0, 50).map((r) => ({
        id: r.id,
        name: r.cells.name || '',
        stage: r.cells.stage || '',
        contacts: r.cells.contacts || '',
        leadSource: r.cells.leadSource || '',
        priority: r.cells.priority || '',
        dealSize: r.cells.dealSize || '',
        closeDate: r.cells.closeDate || '',
      }))
    );
  });

  router.post('/api/integrations/v1/leads', (req: Request, res: Response) => {
    const token = requireOAuth(req, res, 'leads:write');
    if (!token) return;
    const clean = sanitizeEventProperties(req.body ?? {});
    const canonical = createCanonicalEvent({
      event: 'lead.created',
      source: token.provider,
      siteId: token.clientId,
      data: clean,
    });
    const dispatched = dispatchIntegrationEvent(ctx, canonical, {
      targetSheetId:
        typeof clean.targetSheet === 'string' ? clean.targetSheet : 'sales',
    });
    res.status(201).json({
      id: dispatched.createdRowId,
      eventId: canonical.id,
      ...clean,
    });
  });

  router.patch('/api/integrations/v1/leads/:id', (req: Request, res: Response) => {
    const token = requireOAuth(req, res, 'leads:write');
    if (!token) return;
    const sheet = ctx.getPipelineSheet('sales');
    const row = sheet?.rows.find((r) => r.id === req.params.id);
    if (!row) {
      res.status(404).json({ error: 'Lead not found.' });
      return;
    }
    const clean = sanitizeEventProperties(req.body ?? {});
    for (const [k, v] of Object.entries(clean)) {
      if (typeof v === 'string' || typeof v === 'number') {
        row.cells[k] = String(v);
      }
    }
    const canonical = createCanonicalEvent({
      event: 'lead.updated',
      source: token.provider,
      siteId: token.clientId,
      data: { id: row.id, ...clean },
    });
    dispatchIntegrationEvent(ctx, canonical);
    res.json({ id: row.id, ...row.cells });
  });

  router.delete('/api/integrations/v1/leads/:id', (req: Request, res: Response) => {
    const token = requireOAuth(req, res, 'leads:write');
    if (!token) return;
    const sheet = ctx.getPipelineSheet('sales');
    if (!sheet || !sheet.rows.some((r) => r.id === req.params.id)) {
      res.status(404).json({ error: 'Lead not found.' });
      return;
    }
    sheet.rows = sheet.rows.filter((r) => r.id !== req.params.id);
    const canonical = createCanonicalEvent({
      event: 'lead.deleted',
      source: token.provider,
      siteId: token.clientId,
      data: { id: req.params.id },
    });
    dispatchIntegrationEvent(ctx, canonical);
    res.status(204).send();
  });

  // Accounts
  router.get('/api/integrations/v1/accounts', (req: Request, res: Response) => {
    const token = requireOAuth(req, res, 'accounts:read');
    if (!token) return;
    const q = String(req.query.q ?? '').trim().toLowerCase();
    const list = ctx.getAccounts().filter((a) => {
      if (!q) return true;
      return (
        a.name.toLowerCase().includes(q) ||
        a.accountCode.toLowerCase().includes(q) ||
        a.owner.toLowerCase().includes(q)
      );
    });
    res.json(list.slice(0, 50));
  });

  router.post('/api/integrations/v1/accounts', (req: Request, res: Response) => {
    const token = requireOAuth(req, res, 'accounts:write');
    if (!token) return;
    const clean = sanitizeEventProperties(req.body ?? {});
    if (!clean.name || typeof clean.name !== 'string') {
      res.status(400).json({ error: 'Account name is required.' });
      return;
    }
    const canonical = createCanonicalEvent({
      event: 'account.created',
      source: token.provider,
      siteId: token.clientId,
      data: clean,
    });
    const dispatched = dispatchIntegrationEvent(ctx, canonical);
    res.status(201).json({
      id: dispatched.createdAccountId,
      eventId: canonical.id,
      ...clean,
    });
  });

  // Pipeline records
  router.get(
    '/api/integrations/v1/pipeline-records',
    (req: Request, res: Response) => {
      const token = requireOAuth(req, res, 'pipeline:read');
      if (!token) return;
      const sheetId = String(req.query.sheetId ?? 'sales').trim();
      const q = String(req.query.q ?? '').trim().toLowerCase();
      const sheet = ctx.getPipelineSheet(sheetId);
      if (!sheet) {
        res.status(404).json({ error: 'Pipeline sheet not found.' });
        return;
      }
      const rows = sheet.rows.filter((r) => {
        if (!q) return true;
        return Object.values(r.cells).some((v) => v.toLowerCase().includes(q));
      });
      res.json(
        rows.slice(0, 50).map((r) => ({
          id: r.id,
          sheetId: sheet.id,
          ...r.cells,
        }))
      );
    }
  );

  router.post(
    '/api/integrations/v1/pipeline-records',
    (req: Request, res: Response) => {
      const token = requireOAuth(req, res, 'pipeline:write');
      if (!token) return;
      const body = (req.body ?? {}) as Record<string, unknown>;
      const sheetId =
        typeof body.sheetId === 'string' && body.sheetId.trim()
          ? body.sheetId.trim()
          : 'sales';
      const sheet = ctx.getPipelineSheet(sheetId);
      if (!sheet) {
        res.status(404).json({ error: 'Pipeline sheet not found.' });
        return;
      }
      const clean = sanitizeEventProperties(body);
      const canonical = createCanonicalEvent({
        event: 'pipeline.record_created',
        source: token.provider,
        siteId: token.clientId,
        data: clean,
      });
      const dispatched = dispatchIntegrationEvent(ctx, canonical, {
        targetSheetId: sheetId,
      });
      res.status(201).json({
        id: dispatched.createdRowId,
        sheetId,
        eventId: canonical.id,
        ...clean,
      });
    }
  );

  router.patch(
    '/api/integrations/v1/pipeline-records/:id',
    (req: Request, res: Response) => {
      const token = requireOAuth(req, res, 'pipeline:write');
      if (!token) return;
      const body = (req.body ?? {}) as Record<string, unknown>;
      const sheetId =
        typeof body.sheetId === 'string' && body.sheetId.trim()
          ? body.sheetId.trim()
          : 'sales';
      const sheet = ctx.getPipelineSheet(sheetId);
      const row: PipelineRow | undefined = sheet?.rows.find(
        (r) => r.id === req.params.id
      );
      if (!row) {
        res.status(404).json({ error: 'Pipeline record not found.' });
        return;
      }
      const clean = sanitizeEventProperties(body);
      for (const [k, v] of Object.entries(clean)) {
        if (k !== 'sheetId' && (typeof v === 'string' || typeof v === 'number')) {
          row.cells[k] = String(v);
        }
      }
      const canonical = createCanonicalEvent({
        event: 'pipeline.record_updated',
        source: token.provider,
        siteId: token.clientId,
        data: { id: row.id, sheetId, ...clean },
      });
      dispatchIntegrationEvent(ctx, canonical);
      res.json({ id: row.id, sheetId, ...row.cells });
    }
  );

  // Custom events
  router.post(
    '/api/integrations/v1/custom-events',
    (req: Request, res: Response) => {
      const token = requireOAuth(req, res, 'events:write');
      if (!token) return;
      const clean = sanitizeEventProperties(req.body ?? {});
      const canonical = createCanonicalEvent({
        event: 'custom.event',
        source: token.provider,
        siteId: token.clientId,
        data: clean,
      });
      dispatchIntegrationEvent(ctx, canonical);
      res.status(201).json({
        eventId: canonical.id,
        timestamp: canonical.timestamp,
        data: canonical.data,
      });
    }
  );

  // Instant Webhook Subscriptions (used by Make & Zapier triggers)
  router.post(
    '/api/integrations/v1/webhooks/subscribe',
    async (req: Request, res: Response) => {
      const token = requireOAuth(req, res, 'webhooks:manage');
      if (!token) return;
      const { targetUrl, event } = (req.body ?? {}) as {
        targetUrl?: string;
        event?: string;
      };
      if (!targetUrl?.trim()) {
        res.status(400).json({ error: 'targetUrl is required.' });
        return;
      }
      const urlCheck = await validateWebhookUrlWithDns(targetUrl, {
        allowLocalInDev: false,
      });
      if (!urlCheck.valid || !urlCheck.url) {
        res.status(400).json({ error: urlCheck.error || 'Invalid targetUrl.' });
        return;
      }

      const signingSecret = generateRandomToken('lops_sub_', 20);
      const subId = `wsub_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
      const store = ctx.getStore();
      store.webhookSubscriptions.unshift({
        id: subId,
        provider: token.provider,
        event: (event || '*').trim().slice(0, 80),
        targetUrl: urlCheck.url.toString(),
        encryptedSigningSecret: encryptSecret(signingSecret),
        active: true,
        createdAt: new Date().toISOString(),
        failureCount: 0,
      });
      recordIntegrationAudit(store, {
        provider: token.provider,
        action: 'webhook.subscribed',
        status: 'success',
        message: `Registered instant trigger webhook for ${(event || '*').trim()}.`,
      });
      ctx.saveAll();
      res.status(201).json({
        id: subId,
        event: (event || '*').trim(),
        targetUrl: urlCheck.url.toString(),
      });
    }
  );

  router.delete(
    '/api/integrations/v1/webhooks/subscribe/:id',
    (req: Request, res: Response) => {
      const token = requireOAuth(req, res, 'webhooks:manage');
      if (!token) return;
      const store = ctx.getStore();
      const idx = store.webhookSubscriptions.findIndex(
        (s) => s.id === req.params.id && s.provider === token.provider
      );
      if (idx === -1) {
        res.status(404).json({ error: 'Webhook subscription not found.' });
        return;
      }
      store.webhookSubscriptions.splice(idx, 1);
      recordIntegrationAudit(store, {
        provider: token.provider,
        action: 'webhook.unsubscribed',
        status: 'success',
        message: `Removed instant trigger webhook ${req.params.id}.`,
      });
      ctx.saveAll();
      res.status(204).send();
    }
  );

  return router;
}
