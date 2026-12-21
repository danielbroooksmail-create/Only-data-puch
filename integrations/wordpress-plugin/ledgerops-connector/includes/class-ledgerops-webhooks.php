<?php
if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Form plugin adapters (Contact Form 7, WPForms, Gravity Forms), developer hooks
 * (`ledgerops_send_lead`, `ledgerops_track_event`), and optional WooCommerce hooks.
 * WooCommerce is NOT required and never causes fatal errors when inactive.
 */
class LedgerOps_Webhooks {

	/** @var LedgerOps_Settings */
	private $settings;

	/** @var LedgerOps_API */
	private $api;

	public function __construct( LedgerOps_Settings $settings, LedgerOps_API $api ) {
		$this->settings = $settings;
		$this->api      = $api;
	}

	public function register_hooks() {
		// Supported form plugin adapters
		add_action( 'wpcf7_mail_sent', array( $this, 'handle_cf7_submission' ), 10, 1 );
		add_action( 'wpforms_process_complete', array( $this, 'handle_wpforms_submission' ), 10, 4 );
		add_action( 'gform_after_submission', array( $this, 'handle_gravity_forms_submission' ), 10, 2 );

		// Developer hooks for themes & custom integrations
		add_action( 'ledgerops_send_lead', array( $this, 'handle_custom_lead_hook' ), 10, 1 );
		add_action( 'ledgerops_track_event', array( $this, 'handle_custom_event_hook' ), 10, 2 );

		// Optional WooCommerce integration (only when WooCommerce is active)
		if ( class_exists( 'WooCommerce' ) ) {
			add_action( 'woocommerce_checkout_order_processed', array( $this, 'handle_woocommerce_order_created' ), 10, 1 );
			add_action( 'woocommerce_store_api_checkout_order_processed', array( $this, 'handle_woocommerce_order_created_from_order' ), 10, 1 );
			add_action( 'woocommerce_payment_complete', array( $this, 'handle_woocommerce_purchase' ), 10, 1 );
			add_action( 'woocommerce_thankyou', array( $this, 'handle_woocommerce_purchase' ), 10, 1 );
		}
	}

	/**
	 * Recursively flatten and sanitize nested form values without PHP warnings.
	 *
	 * @param mixed $val Field value.
	 * @return string
	 */
	private function flatten_and_sanitize_value( $val ) {
		if ( is_array( $val ) ) {
			$parts = array();
			foreach ( $val as $item ) {
				$clean = $this->flatten_and_sanitize_value( $item );
				if ( '' !== $clean ) {
					$parts[] = $clean;
				}
			}
			return implode( ', ', $parts );
		}
		if ( is_scalar( $val ) ) {
			return sanitize_text_field( (string) $val );
		}
		return '';
	}

	private function can_sync_forms() {
		if ( ! $this->settings->is_connected() ) {
			return false;
		}
		$all = $this->settings->get_all();
		return ! empty( $all['sync_forms'] );
	}

	/**
	 * Contact Form 7 submission adapter -> `contact_form.submitted`.
	 */
	public function handle_cf7_submission( $contact_form ) {
		if ( ! $this->can_sync_forms() || ! class_exists( 'WPCF7_Submission' ) ) {
			return;
		}
		$submission = WPCF7_Submission::get_instance();
		if ( ! $submission ) {
			return;
		}
		$posted = $submission->get_posted_data();
		if ( ! is_array( $posted ) ) {
			return;
		}

		$email  = '';
		$name   = '';
		$fields = array();
		foreach ( $posted as $key => $val ) {
			$key_str = (string) $key;
			if ( 0 === strpos( $key_str, '_wpcf7' ) || false !== stripos( $key_str, 'captcha' ) || false !== stripos( $key_str, 'turnstile' ) ) {
				continue;
			}
			if ( false !== stripos( $key_str, 'password' ) || false !== stripos( $key_str, 'card' ) || false !== stripos( $key_str, 'secret' ) || false !== stripos( $key_str, 'token' ) ) {
				continue;
			}
			$clean_val                     = $this->flatten_and_sanitize_value( $val );
			$fields[ sanitize_key( $key ) ] = $clean_val;
			if ( empty( $email ) && false !== stripos( $key_str, 'email' ) && is_email( $clean_val ) ) {
				$email = $clean_val;
			}
			if ( empty( $name ) && false !== stripos( $key_str, 'name' ) ) {
				$name = $clean_val;
			}
		}

		$form_id = method_exists( $contact_form, 'id' ) ? (string) $contact_form->id() : '';
		$this->api->send_event(
			'contact_form.submitted',
			array(
				'plugin'   => 'contact-form-7',
				'formId'   => $form_id,
				'formName' => method_exists( $contact_form, 'title' ) ? sanitize_text_field( $contact_form->title() ) : 'Contact Form 7',
				'name'     => $name,
				'email'    => $email,
				'fields'   => $fields,
				'pageUrl'  => isset( $_SERVER['HTTP_REFERER'] ) ? esc_url_raw( wp_unslash( $_SERVER['HTTP_REFERER'] ) ) : home_url(),
			)
		);
	}

	/**
	 * WPForms submission adapter -> `form.submitted`.
	 */
	public function handle_wpforms_submission( $fields, $entry, $form_data, $entry_id ) {
		if ( ! $this->can_sync_forms() || ! is_array( $fields ) ) {
			return;
		}

		$email      = '';
		$name       = '';
		$normalized = array();
		foreach ( $fields as $field ) {
			if ( empty( $field['name'] ) ) {
				continue;
			}
			if ( isset( $field['type'] ) && 'password' === $field['type'] ) {
				continue;
			}
			$label                = sanitize_text_field( $field['name'] );
			$value                = isset( $field['value'] ) ? sanitize_text_field( (string) $field['value'] ) : '';
			$normalized[ $label ] = $value;

			if ( empty( $email ) && isset( $field['type'] ) && 'email' === $field['type'] && is_email( $value ) ) {
				$email = $value;
			}
			if ( empty( $name ) && isset( $field['type'] ) && 'name' === $field['type'] ) {
				$name = $value;
			}
		}

		$this->api->send_event(
			'form.submitted',
			array(
				'plugin'   => 'wpforms',
				'entryId'  => (string) $entry_id,
				'formId'   => isset( $form_data['id'] ) ? (string) $form_data['id'] : '',
				'formName' => isset( $form_data['settings']['form_title'] ) ? sanitize_text_field( $form_data['settings']['form_title'] ) : 'WPForms',
				'name'     => $name,
				'email'    => $email,
				'fields'   => $normalized,
			),
			0,
			'wpforms_' . (string) $entry_id
		);
	}

	/**
	 * Gravity Forms submission adapter -> `form.submitted`.
	 */
	public function handle_gravity_forms_submission( $entry, $form ) {
		if ( ! $this->can_sync_forms() || ! is_array( $entry ) || ! is_array( $form ) ) {
			return;
		}

		$email      = '';
		$name       = '';
		$normalized = array();
		if ( ! empty( $form['fields'] ) && is_array( $form['fields'] ) ) {
			foreach ( $form['fields'] as $field ) {
				if ( isset( $field->type ) && 'password' === $field->type ) {
					continue;
				}
				$fid   = isset( $field->id ) ? (string) $field->id : '';
				$label = isset( $field->label ) ? sanitize_text_field( $field->label ) : $fid;
				$val   = isset( $entry[ $fid ] ) ? $this->flatten_and_sanitize_value( $entry[ $fid ] ) : '';
				if ( '' !== $val ) {
					$normalized[ $label ] = $val;
				}
				if ( empty( $email ) && isset( $field->type ) && 'email' === $field->type && is_email( $val ) ) {
					$email = $val;
				}
				if ( empty( $name ) && isset( $field->type ) && 'name' === $field->type ) {
					$first = isset( $entry[ $fid . '.3' ] ) ? $this->flatten_and_sanitize_value( $entry[ $fid . '.3' ] ) : '';
					$last  = isset( $entry[ $fid . '.6' ] ) ? $this->flatten_and_sanitize_value( $entry[ $fid . '.6' ] ) : '';
					$name  = trim( $first . ' ' . $last );
					if ( '' === $name && '' !== $val ) {
						$name = $val;
					}
				}
			}
		}

		$entry_id = isset( $entry['id'] ) ? (string) $entry['id'] : '';
		$this->api->send_event(
			'form.submitted',
			array(
				'plugin'   => 'gravity-forms',
				'entryId'  => $entry_id,
				'formId'   => isset( $form['id'] ) ? (string) $form['id'] : '',
				'formName' => isset( $form['title'] ) ? sanitize_text_field( $form['title'] ) : 'Gravity Forms',
				'name'     => $name,
				'email'    => $email,
				'fields'   => $normalized,
			),
			0,
			'' !== $entry_id ? 'gform_' . $entry_id : ''
		);
	}

	/**
	 * Developer hook `do_action('ledgerops_send_lead', $data)`.
	 */
	public function handle_custom_lead_hook( $data ) {
		if ( ! $this->settings->is_connected() ) {
			return;
		}
		$all = $this->settings->get_all();
		if ( empty( $all['sync_leads'] ) ) {
			return;
		}
		if ( is_array( $data ) ) {
			$this->api->send_event( 'lead.created', $data );
		}
	}

	/**
	 * Developer hook `do_action('ledgerops_track_event', $event_name, $data)`.
	 */
	public function handle_custom_event_hook( $event_name, $data = array() ) {
		if ( ! $this->settings->is_connected() ) {
			return;
		}
		$all = $this->settings->get_all();
		if ( empty( $all['tracking_enabled'] ) ) {
			return;
		}
		$payload         = is_array( $data ) ? $data : array();
		$payload['key']  = sanitize_key( (string) $event_name );
		$payload['name'] = sanitize_text_field( (string) $event_name );
		$this->api->send_event( 'custom.event', $payload );
	}

	/**
	 * Optional WooCommerce order created event (`woocommerce.order_created`).
	 * Never collects payment card numbers or sensitive billing credentials.
	 */
	public function handle_woocommerce_order_created( $order_id ) {
		$this->send_woocommerce_order_event( 'woocommerce.order_created', $order_id, 'created' );
	}

	/**
	 * WooCommerce Block Checkout Store API hook accepts a WC_Order instance.
	 */
	public function handle_woocommerce_order_created_from_order( $order ) {
		if ( is_object( $order ) && method_exists( $order, 'get_id' ) ) {
			$this->send_woocommerce_order_event( 'woocommerce.order_created', $order->get_id(), 'created' );
		} elseif ( is_numeric( $order ) ) {
			$this->send_woocommerce_order_event( 'woocommerce.order_created', (int) $order, 'created' );
		}
	}

	/**
	 * Optional WooCommerce purchase event (`woocommerce.purchase`), deduplicated per order ID.
	 */
	public function handle_woocommerce_purchase( $order_id ) {
		$this->send_woocommerce_order_event( 'woocommerce.purchase', $order_id, 'purchase' );
	}

	private function send_woocommerce_order_event( $event_name, $order_id, $dedup_prefix ) {
		if ( ! $this->settings->is_connected() || ! function_exists( 'wc_get_order' ) ) {
			return;
		}
		$all = $this->settings->get_all();
		if ( empty( $all['woocommerce_enabled'] ) ) {
			return;
		}

		$dedup_key = 'lops_wc_' . $dedup_prefix . '_' . (string) absint( $order_id );
		if ( false !== get_transient( $dedup_key ) ) {
			return;
		}

		$order = wc_get_order( $order_id );
		if ( ! $order ) {
			return;
		}

		set_transient( $dedup_key, 1, DAY_IN_SECONDS );

		$this->api->send_event(
			$event_name,
			array(
				'plugin'    => 'woocommerce',
				'orderId'   => (string) $order->get_id(),
				'status'    => sanitize_text_field( $order->get_status() ),
				'value'     => (float) $order->get_total(),
				'currency'  => sanitize_text_field( $order->get_currency() ),
				'itemCount' => (int) $order->get_item_count(),
				'name'      => sanitize_text_field( trim( $order->get_billing_first_name() . ' ' . $order->get_billing_last_name() ) ),
				'email'     => sanitize_email( $order->get_billing_email() ),
			),
			0,
			$dedup_key
		);
	}
}
