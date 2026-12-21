<?php
if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Lightweight frontend & user activity tracker.
 * Loads tracking.js only when connected and tracking is enabled, and relays events
 * server-to-server using HMAC-SHA256 so signing secrets are never exposed in JS.
 */
class LedgerOps_Tracking {

	/** @var LedgerOps_Settings */
	private $settings;

	/** @var LedgerOps_API */
	private $api;

	public function __construct( LedgerOps_Settings $settings, LedgerOps_API $api ) {
		$this->settings = $settings;
		$this->api      = $api;
	}

	public function register_hooks() {
		add_action( 'wp_enqueue_scripts', array( $this, 'enqueue_tracking_script' ) );
		add_filter( 'script_loader_tag', array( $this, 'add_defer_attribute' ), 10, 2 );
		add_action( 'rest_api_init', array( $this, 'register_rest_routes' ) );
		add_action( 'user_register', array( $this, 'handle_user_register' ), 10, 1 );
	}

	/**
	 * Enqueue lightweight tracking.js only on public frontend pages when connected and enabled.
	 */
	public function enqueue_tracking_script() {
		if ( is_admin() ) {
			return;
		}
		if ( ! $this->settings->is_connected() ) {
			return;
		}
		$all = $this->settings->get_all();
		if ( empty( $all['tracking_enabled'] ) ) {
			return;
		}

		wp_enqueue_script(
			'ledgerops-tracking',
			LEDGEROPS_CONNECTOR_URL . 'assets/js/tracking.js',
			array(),
			LEDGEROPS_CONNECTOR_VERSION,
			true
		);

		$consent_granted = true;
		if ( ! empty( $all['require_consent'] ) ) {
			$consent_granted = function_exists( 'wp_has_consent' ) ? (bool) wp_has_consent( 'statistics' ) : false;
		}

		// Only pass non-secret configuration to browser JavaScript.
		wp_localize_script(
			'ledgerops-tracking',
			'ledgeropsTrackingConfig',
			array(
				'collectUrl'        => esc_url_raw( rest_url( 'ledgerops/v1/collect' ) ),
				'siteId'            => sanitize_text_field( $all['site_id'] ),
				'trackPageViews'    => ! empty( $all['track_page_views'] ),
				'trackLandingPages' => ! empty( $all['track_landing_pages'] ),
				'trackForms'        => ! empty( $all['track_forms'] ),
				'respectDnt'        => ! empty( $all['respect_dnt'] ),
				'requireConsent'    => ! empty( $all['require_consent'] ),
				'consentGranted'    => $consent_granted,
				'isFrontPage'       => is_front_page(),
			)
		);
	}

	/**
	 * Add defer attribute to prevent render-blocking.
	 *
	 * @param string $tag    Script HTML tag.
	 * @param string $handle Enqueued script handle.
	 * @return string
	 */
	public function add_defer_attribute( $tag, $handle ) {
		if ( 'ledgerops-tracking' !== $handle ) {
			return $tag;
		}
		if ( false !== strpos( $tag, ' defer' ) ) {
			return $tag;
		}
		return str_replace( ' src', ' defer src', $tag );
	}

	/**
	 * Register public WordPress REST endpoint for browser-to-WP relay.
	 */
	public function register_rest_routes() {
		register_rest_route(
			'ledgerops/v1',
			'/collect',
			array(
				'methods'             => 'POST',
				'callback'            => array( $this, 'handle_collect_request' ),
				'permission_callback' => array( $this, 'check_same_origin_request' ),
			)
		);
	}

	/**
	 * Allow public visitor tracking while blocking third-party cross-origin abuse when Origin is sent.
	 *
	 * @param WP_REST_Request $request Incoming request.
	 * @return bool
	 */
	public function check_same_origin_request( WP_REST_Request $request ) {
		if ( ! $this->settings->is_connected() ) {
			return false;
		}
		$all = $this->settings->get_all();
		if ( empty( $all['tracking_enabled'] ) ) {
			return false;
		}

		$origin = $request->get_header( 'origin' );
		if ( ! empty( $origin ) ) {
			$origin_host = strtolower( (string) wp_parse_url( $origin, PHP_URL_HOST ) );
			$site_host   = strtolower( (string) wp_parse_url( home_url(), PHP_URL_HOST ) );
			if ( ! empty( $origin_host ) && ! empty( $site_host ) && $origin_host !== $site_host ) {
				return false;
			}
		}

		return true;
	}

	/**
	 * Process browser tracking beacon, deduplicate, strip sensitive keys, and forward signed to LedgerOps.
	 *
	 * @param WP_REST_Request $request Incoming request.
	 * @return WP_REST_Response
	 */
	public function handle_collect_request( WP_REST_Request $request ) {
		$params = $request->get_json_params();
		if ( ! is_array( $params ) ) {
			$raw    = $request->get_body();
			$params = json_decode( (string) $raw, true );
		}
		if ( ! is_array( $params ) ) {
			return new WP_REST_Response( array( 'accepted' => false, 'error' => 'Invalid payload' ), 400 );
		}

		$all         = $this->settings->get_all();
		$passed_site = isset( $params['siteId'] ) ? sanitize_text_field( (string) $params['siteId'] ) : '';
		if ( '' !== $passed_site && $passed_site !== $all['site_id'] ) {
			return new WP_REST_Response( array( 'accepted' => false, 'error' => 'Site mismatch' ), 403 );
		}

		$allowed_events = array(
			'page.view',
			'landing_page.view',
			'form.submitted',
			'contact_form.submitted',
			'custom.event',
		);

		$event_name = isset( $params['event'] ) ? sanitize_text_field( (string) $params['event'] ) : '';
		if ( ! in_array( $event_name, $allowed_events, true ) ) {
			return new WP_REST_Response( array( 'accepted' => false, 'error' => 'Unsupported event' ), 400 );
		}

		$event_id = isset( $params['eventId'] ) ? sanitize_text_field( substr( (string) $params['eventId'], 0, 80 ) ) : '';
		if ( '' !== $event_id ) {
			$dedup_key = 'lops_evt_' . md5( $event_id );
			if ( false !== get_transient( $dedup_key ) ) {
				return new WP_REST_Response( array( 'accepted' => true, 'duplicate' => true ), 200 );
			}
			set_transient( $dedup_key, 1, 5 * MINUTE_IN_SECONDS );
		}

		$clean_props = $this->sanitize_properties( isset( $params['properties'] ) && is_array( $params['properties'] ) ? $params['properties'] : array() );

		if ( ! empty( $params['pageUrl'] ) ) {
			$clean_props['pageUrl'] = esc_url_raw( substr( (string) $params['pageUrl'], 0, 500 ) );
		}
		if ( ! empty( $params['pageTitle'] ) ) {
			$clean_props['pageTitle'] = sanitize_text_field( substr( (string) $params['pageTitle'], 0, 200 ) );
		}
		if ( ! empty( $params['referrer'] ) ) {
			$clean_props['referrer'] = esc_url_raw( substr( (string) $params['referrer'], 0, 500 ) );
		}

		$sent = $this->api->send_event( $event_name, $clean_props, 0, $event_id );

		return new WP_REST_Response(
			array(
				'accepted' => (bool) $sent,
				'event'    => $event_name,
			),
			$sent ? 202 : 200
		);
	}

	/**
	 * Track WordPress user registrations without collecting passwords or sensitive credentials.
	 *
	 * @param int $user_id Newly registered user ID.
	 */
	public function handle_user_register( $user_id ) {
		if ( ! $this->settings->is_connected() ) {
			return;
		}
		$all = $this->settings->get_all();
		if ( empty( $all['tracking_enabled'] ) || empty( $all['track_user_registrations'] ) ) {
			return;
		}

		$user = get_userdata( $user_id );
		if ( ! $user ) {
			return;
		}

		$this->api->send_event(
			'user.registered',
			array(
				'userId'       => (string) $user->ID,
				'name'         => sanitize_text_field( $user->display_name ),
				'email'        => sanitize_email( $user->user_email ),
				'roles'        => is_array( $user->roles ) ? array_map( 'sanitize_text_field', $user->roles ) : array(),
				'registeredAt' => gmdate( 'c' ),
				'siteUrl'      => home_url(),
			),
			0,
			'wp_user_' . (string) $user->ID
		);
	}

	/**
	 * Strip sensitive fields and sanitize property values.
	 *
	 * @param array $raw Raw properties array.
	 * @return array
	 */
	private function sanitize_properties( array $raw ) {
		$blocked = array(
			'password',
			'passwd',
			'passcode',
			'secret',
			'token',
			'authorization',
			'creditcard',
			'credit_card',
			'cardnumber',
			'card_number',
			'cvv',
			'cvc',
			'ssn',
			'tax_id',
		);

		$clean = array();
		$count = 0;
		foreach ( $raw as $key => $val ) {
			if ( $count >= 30 ) {
				break;
			}
			$safe_key = sanitize_key( (string) $key );
			if ( '' === $safe_key || in_array( strtolower( $safe_key ), $blocked, true ) ) {
				continue;
			}
			if ( is_string( $val ) ) {
				$clean[ $safe_key ] = sanitize_text_field( substr( $val, 0, 500 ) );
				$count++;
			} elseif ( is_int( $val ) || is_float( $val ) || is_bool( $val ) ) {
				$clean[ $safe_key ] = $val;
				$count++;
			}
		}
		return $clean;
	}
}
