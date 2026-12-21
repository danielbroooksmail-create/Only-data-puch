(function () {
	'use strict';

	document.addEventListener('DOMContentLoaded', function () {
		var disconnectForms = document.querySelectorAll('.ledgerops-disconnect-form');
		for (var i = 0; i < disconnectForms.length; i++) {
			disconnectForms[i].addEventListener('submit', function (event) {
				var msg = (window.ledgeropsAdminL10n && window.ledgeropsAdminL10n.confirmDisconnect) || 'Disconnect this website from LedgerOps?';
				if (!window.confirm(msg)) {
					event.preventDefault();
				}
			});
		}

		var copyButtons = document.querySelectorAll('.ledgerops-copy-btn');
		for (var j = 0; j < copyButtons.length; j++) {
			copyButtons[j].addEventListener('click', function () {
				var btn = this;
				var selector = btn.getAttribute('data-copy-target');
				var target = selector ? document.querySelector(selector) : null;
				if (!target || !navigator.clipboard) {
					return;
				}
				var text = (target.textContent || '').trim();
				if (!text) {
					return;
				}
				navigator.clipboard.writeText(text).then(function () {
					var original = btn.textContent;
					btn.textContent = (window.ledgeropsAdminL10n && window.ledgeropsAdminL10n.copiedLabel) || 'Copied';
					window.setTimeout(function () {
						btn.textContent = original;
					}, 1600);
				}).catch(function () {});
			});
		}
	});
})();
