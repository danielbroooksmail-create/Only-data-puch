<?php
/**
 * Plugin Name:       LedgerOps Connector
 * Plugin URI:        https://github.com/ledgerops/wordpress-connector
 * Description:       Connects your WordPress website to LedgerOps Console with verified HTTPS pairing or API token authentication, HMAC-SHA256 signed event delivery, lightweight activity tracking, form plugin adapters, and optional WooCommerce support.
 * Version:           1.1.0
 * Requires at least: 5.3
 * Requires PHP:      7.2
 * Author:            LedgerOps
 * Author URI:        https://ledgerops.io
 * License:           GPL-2.0-or-later
 * License URI:       https://www.gnu.org/licenses/gpl-2.0.html
 * Text Domain:       ledgerops-connector
 * Domain Path:       /languages
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

define( 'LEDGEROPS_CONNECTOR_VERSION', '1.1.0' );
define( 'LEDGEROPS_CONNECTOR_FILE', __FILE__ );
define( 'LEDGEROPS_CONNECTOR_PATH', plugin_dir_path( __FILE__ ) );
define( 'LEDGEROPS_CONNECTOR_URL', plugin_dir_url( __FILE__ ) );
define( 'LEDGEROPS_OPTION_KEY', 'ledgerops_connector_settings' );
define( 'LEDGEROPS_RETRY_HOOK', 'ledgerops_connector_retry_event' );

require_once LEDGEROPS_CONNECTOR_PATH . 'includes/class-ledgerops-settings.php';
require_once LEDGEROPS_CONNECTOR_PATH . 'includes/class-ledgerops-api.php';
require_once LEDGEROPS_CONNECTOR_PATH . 'includes/class-ledgerops-tracking.php';
require_once LEDGEROPS_CONNECTOR_PATH . 'includes/class-ledgerops-webhooks.php';
require_once LEDGEROPS_CONNECTOR_PATH . 'includes/class-ledgerops-admin.php';

/**
 * Load plugin text domain for translations.
 */
function ledgerops_connector_load_textdomain() {
	load_plugin_textdomain(
		'ledgerops-connector',
		false,
		dirname( plugin_basename( __FILE__ ) ) . '/languages'
	);
}
add_action( 'init', 'ledgerops_connector_load_textdomain' );

/**
 * Initialize default plugin options on activation.
 */
function ledgerops_connector_activate() {
	if ( version_compare( PHP_VERSION, '7.2', '<' ) ) {
		deactivate_plugins( plugin_basename( __FILE__ ) );
		wp_die(
			esc_html__( 'LedgerOps Connector requires PHP 7.2 or higher.', 'ledgerops-connector' ),
			esc_html__( 'Plugin Activation Error', 'ledgerops-connector' ),
			array( 'back_link' => true )
		);
	}
	LedgerOps_Settings::ensure_defaults();
}
register_activation_hook( __FILE__, 'ledgerops_connector_activate' );

/**
 * Clear scheduled retries on plugin deactivation while keeping saved configuration.
 */
function ledgerops_connector_deactivate() {
	wp_clear_scheduled_hook( LEDGEROPS_RETRY_HOOK );
}
register_deactivation_hook( __FILE__, 'ledgerops_connector_deactivate' );

/**
 * Add direct Settings link on the WordPress Plugins screen.
 *
 * @param array $links Existing action links.
 * @return array
 */
function ledgerops_connector_action_links( $links ) {
	$settings_link = '<a href="' . esc_url( admin_url( 'admin.php?page=ledgerops-connector' ) ) . '">' . esc_html__( 'Settings', 'ledgerops-connector' ) . '</a>';
	array_unshift( $links, $settings_link );
	return $links;
}
add_filter( 'plugin_action_links_' . plugin_basename( __FILE__ ), 'ledgerops_connector_action_links' );

/**
 * Bootstrap all plugin modules cleanly after plugins load.
 */
function ledgerops_connector_init() {
	$settings = new LedgerOps_Settings();
	$api      = new LedgerOps_API( $settings );
	$tracking = new LedgerOps_Tracking( $settings, $api );
	$webhooks = new LedgerOps_Webhooks( $settings, $api );
	$admin    = new LedgerOps_Admin( $settings, $api );

	$api->register_hooks();
	$tracking->register_hooks();
	$webhooks->register_hooks();

	if ( is_admin() ) {
		$admin->register_hooks();
	}
}
add_action( 'plugins_loaded', 'ledgerops_connector_init' );
