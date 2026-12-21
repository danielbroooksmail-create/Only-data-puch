<?php
if ( ! defined( 'WP_UNINSTALL_PLUGIN' ) ) {
	exit;
}

delete_option( 'ledgerops_connector_settings' );
wp_clear_scheduled_hook( 'ledgerops_connector_retry_event' );
