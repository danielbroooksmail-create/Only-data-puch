(function (window, document) {
	'use strict';

	var cfg = window.ledgeropsTrackingConfig || {};
	if (!cfg.collectUrl || !cfg.siteId) {
		return;
	}

	var state = {
		consentGranted: Boolean(cfg.consentGranted),
		sentIds: {}
	};

	function generateEventId() {
		if (window.crypto && typeof window.crypto.randomUUID === 'function') {
			return window.crypto.randomUUID();
		}
		return 'lops_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
	}

	function isDntBlocked() {
		if (!cfg.respectDnt) {
			return false;
		}
		var dnt = navigator.doNotTrack || window.doNotTrack || navigator.msDoNotTrack;
		return dnt === '1' || dnt === 'yes';
	}

	function canTrack() {
		if (isDntBlocked()) {
			return false;
		}
		if (cfg.requireConsent && !state.consentGranted) {
			if (typeof window.wp_has_consent === 'function') {
				try {
					if (window.wp_has_consent('statistics')) {
						state.consentGranted = true;
						return true;
					}
				} catch (e) {}
			}
			return false;
		}
		return true;
	}

	function sanitizeProperties(raw) {
		if (!raw || typeof raw !== 'object') {
			return {};
		}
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
		for (var i = 0; i < keys.length && i < 25; i++) {
			var key = String(keys[i]);
			if (blocked[key.toLowerCase()]) {
				continue;
			}
			var val = raw[key];
			if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
				clean[key] = typeof val === 'string' ? val.slice(0, 400) : val;
			}
		}
		return clean;
	}

	function sendEvent(eventName, properties, explicitEventId) {
		if (!canTrack()) {
			return false;
		}
		var eventId = explicitEventId || generateEventId();
		if (state.sentIds[eventId]) {
			return false;
		}
		state.sentIds[eventId] = 1;

		var payload = {
			siteId: cfg.siteId,
			eventId: eventId,
			event: String(eventName || 'custom.event').slice(0, 80),
			timestamp: new Date().toISOString(),
			pageUrl: window.location.href.slice(0, 500),
			pageTitle: (document.title || '').slice(0, 200),
			referrer: (document.referrer || '').slice(0, 500),
			properties: sanitizeProperties(properties)
		};

		var body = JSON.stringify(payload);
		try {
			if (navigator.sendBeacon) {
				var blob = new Blob([body], { type: 'application/json' });
				if (navigator.sendBeacon(cfg.collectUrl, blob)) {
					return true;
				}
			}
		} catch (e) {}

		try {
			window.fetch(cfg.collectUrl, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: body,
				keepalive: true,
				credentials: 'same-origin'
			}).catch(function () {});
			return true;
		} catch (e) {
			return false;
		}
	}

	function trackInitialPageViews() {
		if (!canTrack()) {
			return;
		}
		if (cfg.trackLandingPages) {
			try {
				var seenKey = 'ledgerops_landing_recorded_' + cfg.siteId;
				if (!window.sessionStorage.getItem(seenKey)) {
					window.sessionStorage.setItem(seenKey, '1');
					sendEvent('landing_page.view', {
						isFrontPage: Boolean(cfg.isFrontPage),
						path: window.location.pathname || '/'
					});
				}
			} catch (e) {}
		}
		if (cfg.trackPageViews) {
			sendEvent('page.view', {
				path: window.location.pathname || '/'
			});
		}
	}

	function setupFormListener() {
		if (!cfg.trackForms) {
			return;
		}
		document.addEventListener('submit', function (evt) {
			var form = evt.target;
			if (!form || form.tagName !== 'FORM') {
				return;
			}
			// Skip duplicate CF7/WPForms/Gravity Forms submits already handled server-side
			if (
				(form.classList && (form.classList.contains('wpcf7-form') || form.classList.contains('wpforms-form'))) ||
				(form.closest && form.closest('.gform_wrapper'))
			) {
				return;
			}
			if ((form.getAttribute('role') || '').toLowerCase() === 'search') {
				return;
			}
			var formName = form.getAttribute('name') || form.getAttribute('id') || 'wordpress_form';
			var props = {
				formName: String(formName).slice(0, 120),
				plugin: 'wordpress-frontend'
			};

			// Only extract non-sensitive text/email fields when non-password
			var inputs = form.querySelectorAll('input[name], textarea[name], select[name]');
			for (var i = 0; i < inputs.length && i < 12; i++) {
				var el = inputs[i];
				var type = (el.getAttribute('type') || '').toLowerCase();
				var nameAttr = (el.getAttribute('name') || '').toLowerCase();
				if (type === 'password' || type === 'hidden' || type === 'file' || type === 'submit') {
					continue;
				}
				if (nameAttr.indexOf('pass') !== -1 || nameAttr.indexOf('card') !== -1 || nameAttr.indexOf('cvv') !== -1 || nameAttr.indexOf('nonce') !== -1) {
					continue;
				}
				var val = typeof el.value === 'string' ? el.value.trim() : '';
				if (!val) {
					continue;
				}
				if (type === 'email' || nameAttr.indexOf('email') !== -1) {
					props.email = val.slice(0, 160);
				} else if (nameAttr === 'name' || nameAttr === 'your-name' || nameAttr.indexOf('full_name') !== -1) {
					props.name = val.slice(0, 120);
				}
			}

			var dedupId = 'form_' + formName + '_' + Math.floor(Date.now() / 3000);
			sendEvent('form.submitted', props, dedupId);
		}, true);
	}

	window.LedgerOpsWP = {
		track: function (eventName, properties) {
			return sendEvent('custom.event', Object.assign({ name: String(eventName || 'custom'), key: String(eventName || 'custom') }, properties || {}));
		},
		setConsent: function (granted) {
			state.consentGranted = Boolean(granted);
			if (state.consentGranted) {
				trackInitialPageViews();
			}
		}
	};

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', function () {
			setupFormListener();
			trackInitialPageViews();
		});
	} else {
		setupFormListener();
		trackInitialPageViews();
	}
})(window, document);
