<?php
if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

class LedgerOps_Settings {

	/**
	 * Return default option values.
	 *
	 * @return array
	 */
	public static function get_defaults() {
		return array(
			'api_url'                  => '',
			'site_id'                  => '',
			'signing_secret'           => '',
			'connected'                => false,
			'target_sheet'             => 'sales',
			'tracking_enabled'         => true,
			'track_page_views'         => true,
			'track_landing_pages'      => true,
			'track_forms'              => true,
			'track_user_registrations' => true,
			'respect_dnt'              => true,
			'require_consent'          => false,
			'sync_forms'               => true,
			'sync_leads'               => true,
			'sync_site_info'           => true,
			'woocommerce_enabled'      => false,
			'last_sync_at'             => '',
			'last_health_check'        => '',
			'last_event_at'            => '',
			'last_event_name'          => '',
			'total_events_sent'        => 0,
			'last_error'               => '',
		);
	}

	/**
	 * Ensure option row exists on activation without autoloading unnecessarily.
	 */
	public static function ensure_defaults() {
		$existing = get_option( LEDGEROPS_OPTION_KEY );
		if ( ! is_array( $existing ) ) {
			add_option( LEDGEROPS_OPTION_KEY, self::get_defaults(), '', false );
		} else {
			update_option( LEDGEROPS_OPTION_KEY, wp_parse_args( $existing, self::get_defaults() ), false );
		}
	}

	/**
	 * Get normalized plugin settings.
	 *
	 * @return array
	 */
	public function get_all() {
		$saved = get_option( LEDGEROPS_OPTION_KEY, array() );
		if ( ! is_array( $saved ) ) {
			$saved = array();
		}
		return wp_parse_args( $saved, self::get_defaults() );
	}

	/**
	 * Update selected plugin settings safely.
	 *
	 * @param array $updates Key-value updates.
	 * @return array
	 */
	public function update( array $updates ) {
		$merged = array_merge( $this->get_all(), $updates );
		update_option( LEDGEROPS_OPTION_KEY, $merged, false );
		return $merged;
	}

	/**
	 * Reset connection credentials while preserving non-sensitive preferences.
	 */
	public function clear_connection() {
		return $this->update(
			array(
				'site_id'           => '',
				'signing_secret'    => '',
				'connected'         => false,
				'last_health_check' => '',
				'last_error'        => '',
			)
		);
	}

	/**
	 * Check whether plugin holds verified backend connection credentials.
	 *
	 * @return bool
	 */
	public function is_connected() {
		$all = $this->get_all();
		return ! empty( $all['connected'] ) && ! empty( $all['site_id'] ) && ! empty( $all['signing_secret'] ) && ! empty( $all['api_url'] );
	}

	/**
	 * Mask a secret for safe display in WordPress admin UI.
	 *
	 * @param string $value Secret string.
	 * @return string
	 */
	public function mask_secret( $value ) {
		$clean = trim( (string) $value );
		if ( '' === $clean ) {
			return '';
		}
		$len = strlen( $clean );
		if ( $len <= 10 ) {
			return str_repeat( '*', $len );
		}
		return substr( $clean, 0, 6 ) . str_repeat( '*', 8 ) . substr( $clean, -4 );
	}

	/**
	 * Detect active supported form plugins and WooCommerce.
	 *
	 * @return array
	 */
	public function detect_environment_capabilities() {
		$forms = array();
		if ( class_exists( 'WPCF7_Submission' ) || defined( 'WPCF7_VERSION' ) ) {
			$forms[] = 'Contact Form 7';
		}
		if ( function_exists( 'wpforms' ) || class_exists( 'WPForms' ) ) {
			$forms[] = 'WPForms';
		}
		if ( class_exists( 'GFForms' ) || class_exists( 'GFAPI' ) ) {
			$forms[] = 'Gravity Forms';
		}
		return array(
			'woocommerce_installed' => class_exists( 'WooCommerce' ),
			'active_form_plugins'   => $forms,
		);
	}
}
