<?php
if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

class LedgerOps_API {

	const MAX_RETRIES = 3;

	/** @var LedgerOps_Settings */
	private $settings;

	public function __construct( LedgerOps_Settings $settings ) {
		$this->settings = $settings;
	}

	/**
	 * Register WP-Cron retry handler.
	 */
	public function register_hooks() {
		add_action( LEDGEROPS_RETRY_HOOK, array( $this, 'handle_scheduled_retry' ), 10, 4 );
	}

	/**
	 * Validate LedgerOps API URL and enforce HTTPS outside local dev environments.
	 *
	 * @param string $raw_url URL string.
	 * @return string|WP_Error
	 */
	public function validate_api_url( $raw_url ) {
		$url = untrailingslashit( esc_url_raw( trim( (string) $raw_url ) ) );
		if ( empty( $url ) ) {
			return new WP_Error( 'ledgerops_missing_url', __( 'Application API URL is required.', 'ledgerops-connector' ) );
		}

		$parts = wp_parse_url( $url );
		if ( empty( $parts['scheme'] ) || empty( $parts['host'] ) ) {
			return new WP_Error( 'ledgerops_invalid_url', __( 'Please enter a valid Application API URL.', 'ledgerops-connector' ) );
		}

		$host     = strtolower( $parts['host'] );
		$is_local = in_array( $host, array( 'localhost', '127.0.0.1', '::1', '[::1]' ), true )
			|| '.local' === substr( $host, -6 )
			|| '.localhost' === substr( $host, -10 );

		if ( 'https' !== strtolower( $parts['scheme'] ) && ! $is_local ) {
			return new WP_Error(
				'ledgerops_https_required',
				__( 'HTTPS is required for production LedgerOps Application API URLs.', 'ledgerops-connector' )
			);
		}

		return $url;
	}

	/**
	 * Connect WordPress site to LedgerOps using a pairing code or API connection token.
	 *
	 * @param string $api_url       LedgerOps Application API URL.
	 * @param string $token_or_code Pairing code (LOPS-WP-...) or API access token (lops_live_...).
	 * @param string $website_id    Optional preferred website identifier hint (never trusted alone).
	 * @return array|WP_Error
	 */
	public function connect_site( $api_url, $token_or_code, $website_id = '' ) {
		$validated_url = $this->validate_api_url( $api_url );
		if ( is_wp_error( $validated_url ) ) {
			$this->settings->update( array( 'last_error' => $validated_url->get_error_message() ) );
			return $validated_url;
		}

		$credential = sanitize_text_field( trim( (string) $token_or_code ) );
		if ( empty( $credential ) ) {
			$err = new WP_Error(
				'ledgerops_missing_credential',
				__( 'A single-use pairing code or LedgerOps API connection token is required.', 'ledgerops-connector' )
			);
			$this->settings->update( array( 'last_error' => $err->get_error_message() ) );
			return $err;
		}

		$caps     = $this->settings->detect_environment_capabilities();
		$site_id  = sanitize_key( trim( (string) $website_id ) );
		$is_pair  = ( 0 === stripos( $credential, 'LOPS-WP-' ) );
		$endpoint = $validated_url . '/api/integrations/wordpress/connect';

		$payload = array(
			'siteUrl'              => home_url(),
			'siteName'             => html_entity_decode( get_bloginfo( 'name' ), ENT_QUOTES, 'UTF-8' ),
			'wpVersion'            => get_bloginfo( 'version' ),
			'phpVersion'           => PHP_VERSION,
			'pluginVersion'        => LEDGEROPS_CONNECTOR_VERSION,
			'woocommerceInstalled' => ! empty( $caps['woocommerce_installed'] ),
			'activeFormPlugins'    => $caps['active_form_plugins'],
		);

		if ( '' !== $site_id ) {
			$payload['preferredSiteId'] = $site_id;
		}

		if ( $is_pair ) {
			$payload['pairingCode'] = strtoupper( $credential );
		} else {
			$payload['apiToken'] = $credential;
		}

		$raw_payload = wp_json_encode( $payload );
		if ( false === $raw_payload ) {
			return new WP_Error( 'ledgerops_encode_error', __( 'Unable to encode connection payload.', 'ledgerops-connector' ) );
		}

		$response = wp_remote_post(
			$endpoint,
			array(
				'timeout' => 15,
				'headers' => array(
					'Content-Type' => 'application/json; charset=utf-8',
					'Accept'       => 'application/json',
				),
				'body'    => $raw_payload,
			)
		);

		if ( is_wp_error( $response ) ) {
			$this->settings->update(
				array(
					'api_url'    => $validated_url,
					'connected'  => false,
					'last_error' => $response->get_error_message(),
				)
			);
			return $response;
		}

		$status = (int) wp_remote_retrieve_response_code( $response );
		$body   = json_decode( wp_remote_retrieve_body( $response ), true );

		if ( $status < 200 || $status >= 300 || empty( $body['connected'] ) || empty( $body['siteId'] ) || empty( $body['signingSecret'] ) ) {
			$err_msg = ! empty( $body['error'] )
				? sanitize_text_field( $body['error'] )
				: sprintf( __( 'Connection failed with HTTP %d.', 'ledgerops-connector' ), $status );

			$this->settings->update(
				array(
					'api_url'    => $validated_url,
					'connected'  => false,
					'last_error' => $err_msg,
				)
			);
			return new WP_Error( 'ledgerops_connect_failed', $err_msg );
		}

		$now_utc = current_time( 'mysql', true );
		$saved   = $this->settings->update(
			array(
				'api_url'             => $validated_url,
				'site_id'             => sanitize_text_field( $body['siteId'] ),
				'signing_secret'      => sanitize_text_field( $body['signingSecret'] ),
				'connected'           => true,
				'target_sheet'        => ! empty( $body['targetSheet'] ) ? sanitize_text_field( $body['targetSheet'] ) : 'sales',
				'tracking_enabled'    => isset( $body['trackingEnabled'] ) ? (bool) $body['trackingEnabled'] : true,
				'sync_forms'          => isset( $body['syncForms'] ) ? (bool) $body['syncForms'] : true,
				'sync_leads'          => isset( $body['syncLeads'] ) ? (bool) $body['syncLeads'] : true,
				'sync_site_info'      => isset( $body['syncSiteInfo'] ) ? (bool) $body['syncSiteInfo'] : true,
				'woocommerce_enabled' => isset( $body['woocommerceEnabled'] ) ? (bool) $body['woocommerceEnabled'] : ! empty( $caps['woocommerce_installed'] ),
				'last_sync_at'        => $now_utc,
				'last_health_check'   => $now_utc,
				'last_error'          => '',
			)
		);

		if ( ! empty( $saved['sync_site_info'] ) ) {
			$this->sync_site_info();
		}

		return $saved;
	}

	/**
	 * Build HMAC-SHA256 authentication headers matching LedgerOps verifier.
	 *
	 * @param string $raw_body Exact raw request body string ('' for GET).
	 * @return array|WP_Error
	 */
	public function build_signed_headers( $raw_body ) {
		$all = $this->settings->get_all();
		if ( ! $this->settings->is_connected() ) {
			return new WP_Error( 'ledgerops_not_connected', __( 'WordPress plugin is not connected to LedgerOps.', 'ledgerops-connector' ) );
		}

		$timestamp = (string) time();
		$nonce     = function_exists( 'wp_generate_uuid4' ) ? wp_generate_uuid4() : md5( uniqid( (string) wp_rand(), true ) );
		$signature = hash_hmac( 'sha256', $timestamp . '.' . $raw_body, $all['signing_secret'] );

		return array(
			'Content-Type'          => 'application/json; charset=utf-8',
			'Accept'                => 'application/json',
			'X-LedgerOps-Site-Id'   => $all['site_id'],
			'X-LedgerOps-Timestamp' => $timestamp,
			'X-LedgerOps-Nonce'     => $nonce,
			'X-LedgerOps-Signature' => 'sha256=' . $signature,
		);
	}

	/**
	 * Verify live connection health against LedgerOps backend and sync remote preferences.
	 *
	 * @return array|WP_Error
	 */
	public function test_connection() {
		$all           = $this->settings->get_all();
		$validated_url = $this->validate_api_url( $all['api_url'] );
		if ( is_wp_error( $validated_url ) ) {
			return $validated_url;
		}

		$headers = $this->build_signed_headers( '' );
		if ( is_wp_error( $headers ) ) {
			return $headers;
		}

		$response = wp_remote_get(
			$validated_url . '/api/integrations/wordpress/health',
			array(
				'timeout' => 12,
				'headers' => $headers,
			)
		);

		if ( is_wp_error( $response ) ) {
			$this->settings->update( array( 'last_error' => $response->get_error_message() ) );
			return $response;
		}

		$status = (int) wp_remote_retrieve_response_code( $response );
		$body   = json_decode( wp_remote_retrieve_body( $response ), true );

		if ( 401 === $status ) {
			$this->settings->update(
				array(
					'connected'      => false,
					'signing_secret' => '',
					'last_error'     => __( 'Connection revoked or invalid credentials. Re-connect website in LedgerOps.', 'ledgerops-connector' ),
				)
			);
			return new WP_Error( 'ledgerops_revoked', __( 'Connection was revoked or rejected by LedgerOps.', 'ledgerops-connector' ) );
		}

		if ( $status < 200 || $status >= 300 || empty( $body['connected'] ) ) {
			$err_msg = ! empty( $body['error'] )
				? sanitize_text_field( $body['error'] )
				: sprintf( __( 'Health check failed with HTTP %d.', 'ledgerops-connector' ), $status );
			$this->settings->update( array( 'last_error' => $err_msg ) );
			return new WP_Error( 'ledgerops_health_failed', $err_msg );
		}

		$now_utc = current_time( 'mysql', true );
		$this->settings->update(
			array(
				'connected'           => true,
				'target_sheet'        => ! empty( $body['targetSheet'] ) ? sanitize_text_field( $body['targetSheet'] ) : $all['target_sheet'],
				'tracking_enabled'    => isset( $body['trackingEnabled'] ) ? (bool) $body['trackingEnabled'] : $all['tracking_enabled'],
				'sync_forms'          => isset( $body['syncForms'] ) ? (bool) $body['syncForms'] : $all['sync_forms'],
				'sync_leads'          => isset( $body['syncLeads'] ) ? (bool) $body['syncLeads'] : $all['sync_leads'],
				'sync_site_info'      => isset( $body['syncSiteInfo'] ) ? (bool) $body['syncSiteInfo'] : $all['sync_site_info'],
				'woocommerce_enabled' => isset( $body['woocommerceEnabled'] ) ? (bool) $body['woocommerceEnabled'] : $all['woocommerce_enabled'],
				'last_sync_at'        => $now_utc,
				'last_health_check'   => $now_utc,
				'last_error'          => '',
			)
		);

		return $body;
	}

	/**
	 * Push current plugin tracking & sync preferences to LedgerOps backend.
	 *
	 * @return bool
	 */
	public function push_settings_to_backend() {
		if ( ! $this->settings->is_connected() ) {
			return false;
		}
		$all           = $this->settings->get_all();
		$validated_url = $this->validate_api_url( $all['api_url'] );
		if ( is_wp_error( $validated_url ) ) {
			return false;
		}

		$raw_body = wp_json_encode(
			array(
				'trackingEnabled'    => ! empty( $all['tracking_enabled'] ),
				'trackPageViews'     => ! empty( $all['track_page_views'] ),
				'trackForms'         => ! empty( $all['track_forms'] ),
				'trackUsers'         => ! empty( $all['track_user_registrations'] ),
				'respectDnt'         => ! empty( $all['respect_dnt'] ),
				'requireConsent'     => ! empty( $all['require_consent'] ),
				'syncForms'          => ! empty( $all['sync_forms'] ),
				'syncLeads'          => ! empty( $all['sync_leads'] ),
				'syncSiteInfo'       => ! empty( $all['sync_site_info'] ),
				'woocommerceEnabled' => ! empty( $all['woocommerce_enabled'] ),
			)
		);

		if ( false === $raw_body ) {
			return false;
		}

		$headers = $this->build_signed_headers( $raw_body );
		if ( is_wp_error( $headers ) ) {
			return false;
		}

		$response = wp_remote_request(
			$validated_url . '/api/integrations/wordpress/settings',
			array(
				'method'  => 'PUT',
				'timeout' => 10,
				'headers' => $headers,
				'body'    => $raw_body,
			)
		);

		if ( is_wp_error( $response ) ) {
			$this->settings->update( array( 'last_error' => $response->get_error_message() ) );
			return false;
		}

		$status = (int) wp_remote_retrieve_response_code( $response );
		if ( $status >= 200 && $status < 300 ) {
			$this->settings->update(
				array(
					'last_sync_at' => current_time( 'mysql', true ),
					'last_error'   => '',
				)
			);
			return true;
		}

		return false;
	}

	/**
	 * Send signed event to LedgerOps backend with WP-Cron retry on transient failure.
	 *
	 * @param string $event_name Canonical event name.
	 * @param array  $data       Sanitized event properties.
	 * @param int    $attempt    Current retry count.
	 * @param string $event_id   Optional deduplication ID.
	 * @return bool
	 */
	public function send_event( $event_name, array $data, $attempt = 0, $event_id = '' ) {
		if ( ! $this->settings->is_connected() ) {
			return false;
		}

		$all           = $this->settings->get_all();
		$validated_url = $this->validate_api_url( $all['api_url'] );
		if ( is_wp_error( $validated_url ) ) {
			return false;
		}

		if ( '' === $event_id ) {
			$event_id = function_exists( 'wp_generate_uuid4' ) ? wp_generate_uuid4() : md5( uniqid( (string) wp_rand(), true ) );
		}

		$payload = array(
			'event'     => sanitize_text_field( $event_name ),
			'eventId'   => sanitize_text_field( $event_id ),
			'timestamp' => gmdate( 'c' ),
			'data'      => $data,
		);

		$raw_body = wp_json_encode( $payload );
		if ( false === $raw_body ) {
			$this->settings->update( array( 'last_error' => __( 'Failed to JSON-encode event payload.', 'ledgerops-connector' ) ) );
			return false;
		}

		$headers = $this->build_signed_headers( $raw_body );
		if ( is_wp_error( $headers ) ) {
			return false;
		}

		$response = wp_remote_post(
			$validated_url . '/api/integrations/wordpress/events',
			array(
				'timeout' => 8,
				'headers' => $headers,
				'body'    => $raw_body,
			)
		);

		if ( is_wp_error( $response ) ) {
			$this->settings->update( array( 'last_error' => $response->get_error_message() ) );
			$this->schedule_retry( $event_name, $data, $attempt, $event_id );
			return false;
		}

		$status = (int) wp_remote_retrieve_response_code( $response );
		if ( $status >= 200 && $status < 300 ) {
			$now_utc = current_time( 'mysql', true );
			$this->settings->update(
				array(
					'last_sync_at'      => $now_utc,
					'last_event_at'     => $now_utc,
					'last_event_name'   => sanitize_text_field( $event_name ),
					'total_events_sent' => (int) $all['total_events_sent'] + 1,
					'last_error'        => '',
				)
			);
			return true;
		}

		if ( 401 === $status ) {
			$this->settings->update(
				array(
					'connected'      => false,
					'signing_secret' => '',
					'last_error'     => __( 'LedgerOps rejected site signature (HTTP 401). Please re-connect.', 'ledgerops-connector' ),
				)
			);
			return false;
		}

		if ( $status >= 500 || 429 === $status ) {
			$this->settings->update(
				array(
					'last_error' => sprintf( __( 'Temporary delivery error (HTTP %d). Retry queued.', 'ledgerops-connector' ), $status ),
				)
			);
			$this->schedule_retry( $event_name, $data, $attempt, $event_id );
		} else {
			$body    = json_decode( wp_remote_retrieve_body( $response ), true );
			$err_msg = ! empty( $body['error'] )
				? sanitize_text_field( $body['error'] )
				: sprintf( __( 'Event rejected with HTTP %d.', 'ledgerops-connector' ), $status );
			$this->settings->update( array( 'last_error' => $err_msg ) );
		}

		return false;
	}

	/**
	 * Queue exponential backoff retry via WP-Cron.
	 *
	 * @param string $event_name Event name.
	 * @param array  $data       Event payload.
	 * @param int    $attempt    Retry counter.
	 * @param string $event_id   Original deduplication ID.
	 */
	private function schedule_retry( $event_name, array $data, $attempt, $event_id = '' ) {
		if ( $attempt >= self::MAX_RETRIES ) {
			return;
		}
		$delay_seconds = (int) pow( 2, $attempt ) * 60;
		wp_schedule_single_event(
			time() + $delay_seconds,
			LEDGEROPS_RETRY_HOOK,
			array( $event_name, $data, $attempt + 1, $event_id )
		);
	}

	/**
	 * WP-Cron callback for scheduled event retries.
	 *
	 * @param string $event_name Event name.
	 * @param array  $data       Event payload.
	 * @param int    $attempt    Attempt index.
	 * @param string $event_id   Original deduplication ID.
	 */
	public function handle_scheduled_retry( $event_name, $data, $attempt, $event_id = '' ) {
		if ( is_array( $data ) ) {
			$this->send_event( $event_name, $data, (int) $attempt, (string) $event_id );
		}
	}

	/**
	 * Synchronize WordPress site metadata to LedgerOps.
	 *
	 * @return bool
	 */
	public function sync_site_info() {
		$all = $this->settings->get_all();
		if ( empty( $all['sync_site_info'] ) || ! $this->settings->is_connected() ) {
			return false;
		}

		$validated_url = $this->validate_api_url( $all['api_url'] );
		if ( is_wp_error( $validated_url ) ) {
			return false;
		}

		$caps     = $this->settings->detect_environment_capabilities();
		$timezone = function_exists( 'wp_timezone_string' ) ? wp_timezone_string() : ( get_option( 'timezone_string' ) ? get_option( 'timezone_string' ) : 'UTC' );

		$raw_body = wp_json_encode(
			array(
				'siteName'             => html_entity_decode( get_bloginfo( 'name' ), ENT_QUOTES, 'UTF-8' ),
				'siteUrl'              => home_url(),
				'wpVersion'            => get_bloginfo( 'version' ),
				'phpVersion'           => PHP_VERSION,
				'pluginVersion'        => LEDGEROPS_CONNECTOR_VERSION,
				'timezone'             => $timezone,
				'woocommerceInstalled' => ! empty( $caps['woocommerce_installed'] ),
				'activeFormPlugins'    => $caps['active_form_plugins'],
			)
		);

		if ( false === $raw_body ) {
			return false;
		}

		$headers = $this->build_signed_headers( $raw_body );
		if ( is_wp_error( $headers ) ) {
			return false;
		}

		$response = wp_remote_post(
			$validated_url . '/api/integrations/wordpress/site-info',
			array(
				'timeout' => 10,
				'headers' => $headers,
				'body'    => $raw_body,
			)
		);

		if ( ! is_wp_error( $response ) ) {
			$status = (int) wp_remote_retrieve_response_code( $response );
			if ( $status >= 200 && $status < 300 ) {
				$this->settings->update(
					array(
						'last_sync_at' => current_time( 'mysql', true ),
						'last_error'   => '',
					)
				);
				return true;
			}
		}

		return false;
	}

	/**
	 * Disconnect website from LedgerOps and revoke stored credentials.
	 */
	public function disconnect() {
		$all           = $this->settings->get_all();
		$validated_url = $this->validate_api_url( $all['api_url'] );

		if ( ! is_wp_error( $validated_url ) && $this->settings->is_connected() ) {
			$raw_body = '{}';
			$headers  = $this->build_signed_headers( $raw_body );
			if ( ! is_wp_error( $headers ) ) {
				wp_remote_post(
					$validated_url . '/api/integrations/wordpress/disconnect',
					array(
						'timeout' => 10,
						'headers' => $headers,
						'body'    => $raw_body,
					)
				);
			}
		}

		wp_clear_scheduled_hook( LEDGEROPS_RETRY_HOOK );
		$this->settings->clear_connection();
	}
}
