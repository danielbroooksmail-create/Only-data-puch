export function renderTrackingScript(): string {
  return `(function (window, document) {
  'use strict';

  var currentScript = document.currentScript;
  if (!currentScript || !currentScript.getAttribute('data-site-id')) {
    var scripts = document.getElementsByTagName('script');
    var fallbackScript = null;
    for (var i = scripts.length - 1; i >= 0; i--) {
      if (scripts[i].src && scripts[i].src.indexOf('/integration/tracking.js') !== -1) {
        if (!fallbackScript) {
          fallbackScript = scripts[i];
        }
        if (scripts[i].getAttribute('data-site-id')) {
          currentScript = scripts[i];
          break;
        }
      }
    }
    if (!currentScript) {
      currentScript = fallbackScript;
    }
  }

  var siteId = currentScript ? (currentScript.getAttribute('data-site-id') || '').trim() : '';
  var scriptOrigin = '';
  try {
    if (currentScript && currentScript.src) {
      scriptOrigin = new URL(currentScript.src, window.location.href).origin;
    }
  } catch (e) {
    scriptOrigin = window.location.origin;
  }

  // Prevent duplicate initialization & duplicate initial page_view listeners when script is included more than once
  var registry = window.__ledgeropsTrackingLoaded || (window.__ledgeropsTrackingLoaded = {});
  var instanceKey = siteId || '__default__';
  if (registry[instanceKey]) {
    return;
  }

  var config = {
    siteId: siteId,
    endpoint: (scriptOrigin || window.location.origin) + '/api/integrations/gtm/collect',
    respectDnt: currentScript ? currentScript.getAttribute('data-respect-dnt') !== 'false' : true,
    trackForms: currentScript ? currentScript.getAttribute('data-track-forms') === 'true' : false,
    requireConsent: currentScript ? currentScript.getAttribute('data-require-consent') === 'true' : false,
    consentGranted: !(currentScript && currentScript.getAttribute('data-require-consent') === 'true')
  };

  var pageLoadToken = Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  var trackedPageUrls = {};
  var landingRecordedMemory = false;

  function generateEventId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    return 'evt_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
  }

  function isDntEnabled() {
    if (!config.respectDnt) return false;
    var dnt = navigator.doNotTrack || window.doNotTrack || navigator.msDoNotTrack;
    return dnt === '1' || dnt === 'yes';
  }

  function sanitizeProps(raw) {
    if (!raw || typeof raw !== 'object') return {};
    var blocked = {
      password: 1,
      passwd: 1,
      passcode: 1,
      secret: 1,
      token: 1,
      authorization: 1,
      creditcard: 1,
      credit_card: 1,
      cardnumber: 1,
      card_number: 1,
      cvv: 1,
      cvc: 1,
      ssn: 1
    };
    var clean = {};
    var keys = Object.keys(raw);
    for (var i = 0; i < keys.length && i < 30; i++) {
      var k = keys[i];
      if (blocked[String(k).toLowerCase()]) continue;
      var v = raw[k];
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        clean[k] = typeof v === 'string' ? v.slice(0, 500) : v;
      }
    }
    return clean;
  }

  function sendPayload(eventName, properties, explicitEventId) {
    if (!config.siteId) return false;
    if (!config.consentGranted || isDntEnabled()) return false;

    var payload = {
      siteId: config.siteId,
      eventId: explicitEventId || generateEventId(),
      event: String(eventName || 'custom.event').slice(0, 80),
      timestamp: new Date().toISOString(),
      pageUrl: window.location.href.slice(0, 500),
      pageTitle: (document.title || '').slice(0, 200),
      referrer: (document.referrer || '').slice(0, 500),
      properties: sanitizeProps(properties)
    };

    var body = JSON.stringify(payload);
    try {
      if (navigator.sendBeacon) {
        var blob = new Blob([body], { type: 'application/json' });
        if (navigator.sendBeacon(config.endpoint, blob)) {
          return true;
        }
      }
    } catch (e) {}

    try {
      window.fetch(config.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body,
        keepalive: true,
        credentials: 'omit'
      }).catch(function () {});
      return true;
    } catch (e) {
      return false;
    }
  }

  function hasRecordedLandingPage() {
    if (landingRecordedMemory) return true;
    try {
      return Boolean(window.sessionStorage.getItem('lops_gtm_landing_' + config.siteId));
    } catch (e) {
      return false;
    }
  }

  function markLandingPageRecorded() {
    landingRecordedMemory = true;
    try {
      window.sessionStorage.setItem('lops_gtm_landing_' + config.siteId, '1');
    } catch (e) {}
  }

  function sendInitialEvents(triggerSource) {
    if (!config.siteId || !config.consentGranted || isDntEnabled()) {
      return false;
    }

    var currentUrl = window.location.href.slice(0, 500);
    if (!hasRecordedLandingPage()) {
      var landingSent = sendPayload(
        'landing_page_view',
        {
          trigger: triggerSource || 'initial_load',
          path: window.location.pathname || '/'
        },
        'lpv_' + config.siteId + '_' + pageLoadToken
      );
      if (landingSent) {
        markLandingPageRecorded();
      }
    }

    if (trackedPageUrls[currentUrl]) {
      return false;
    }

    var sent = sendPayload(
      'page_view',
      {
        trigger: triggerSource || 'initial_load',
        path: window.location.pathname || '/'
      },
      'pv_' + config.siteId + '_' + pageLoadToken
    );
    if (sent) {
      trackedPageUrls[currentUrl] = true;
    }
    return sent;
  }

  var api = {
    track: function (eventName, properties) {
      return sendPayload(eventName, properties || {});
    },
    trackPageView: function (properties) {
      var props = properties && typeof properties === 'object' ? properties : {};
      var currentUrl = window.location.href.slice(0, 500);
      if (trackedPageUrls[currentUrl] && !props.force) {
        return false;
      }
      var sent = sendPayload('page_view', props);
      if (sent) {
        trackedPageUrls[currentUrl] = true;
      }
      return sent;
    },
    trackLandingPageView: function (properties) {
      if (hasRecordedLandingPage()) {
        return false;
      }
      var sent = sendPayload('landing_page_view', properties || {});
      if (sent) {
        markLandingPageRecorded();
      }
      return sent;
    },
    trackLead: function (properties) {
      return sendPayload('lead_created', properties || {});
    },
    trackConversion: function (properties) {
      return sendPayload('conversion_completed', properties || {});
    },
    setConsent: function (granted) {
      config.consentGranted = Boolean(granted);
      if (config.consentGranted) {
        sendInitialEvents('consent_granted');
      }
    },
    configure: function (next) {
      if (!next || typeof next !== 'object') return;
      if (typeof next.trackForms === 'boolean') config.trackForms = next.trackForms;
      if (typeof next.respectDnt === 'boolean') config.respectDnt = next.respectDnt;
      if (typeof next.requireConsent === 'boolean') {
        config.requireConsent = next.requireConsent;
        if (next.requireConsent && next.consentGranted === undefined) {
          config.consentGranted = false;
        }
      }
      if (typeof next.consentGranted === 'boolean') config.consentGranted = next.consentGranted;
    }
  };

  registry[instanceKey] = api;
  window.OurAppTracking = api;
  window.LedgerOpsTracking = api;

  var formListenerAttached = false;
  function setupOptInFormListener() {
    if (formListenerAttached) return;
    formListenerAttached = true;

    document.addEventListener('submit', function (evt) {
      if (!config.trackForms || !config.consentGranted || isDntEnabled()) return;
      var form = evt.target;
      if (!form || form.tagName !== 'FORM') return;
      var formName = form.getAttribute('name') || form.getAttribute('id') || 'website_form';
      var props = {
        form_name: String(formName).slice(0, 120),
        form_action: String(form.getAttribute('action') || '').slice(0, 200)
      };
      // Read non-sensitive opt-in fields via [data-track-field] or forms tagged with [data-track-fields]
      var inputs = form.querySelectorAll('[data-track-field], [data-track-fields]');
      if (inputs.length === 0 && form.hasAttribute('data-track-fields')) {
        inputs = form.querySelectorAll('input[name], select[name], textarea[name]');
      }
      for (var i = 0; i < inputs.length && i < 10; i++) {
        var el = inputs[i];
        var type = (el.getAttribute('type') || '').toLowerCase();
        if (type === 'password' || type === 'hidden' || type === 'file') continue;
        var fieldName = el.getAttribute('data-track-field') || el.getAttribute('data-track-fields') || el.getAttribute('name');
        if (fieldName && typeof el.value === 'string' && el.value.trim()) {
          props[fieldName] = el.value.trim().slice(0, 200);
        }
      }
      sendPayload('form_submitted', props);
    }, true);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      setupOptInFormListener();
      sendInitialEvents('dom_content_loaded');
    });
  } else {
    setupOptInFormListener();
    sendInitialEvents('initial_load');
  }
})(window, document);
`;
}
