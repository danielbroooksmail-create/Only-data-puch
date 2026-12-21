<?php
if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

class LedgerOps_Admin {

	/** @var LedgerOps_Settings */
	private $settings;

	/** @var LedgerOps_API */
	private $api;

	public function __construct( LedgerOps_Settings $settings, LedgerOps_API $api ) {
		$this->settings = $settings;
		$this->api      = $api;
	}

	public function register_hooks() {
		add_action( 'admin_menu', array( $this, 'register_admin_menu' ) );
		add_action( 'admin_enqueue_scripts', array( $this, 'enqueue_admin_assets' ) );
		add_action( 'admin_post_ledgerops_connect', array( $this, 'handle_connect_submission' ) );
		add_action( 'admin_post_ledgerops_save_settings', array( $this, 'handle_settings_submission' ) );
		add_action( 'admin_post_ledgerops_test_connection', array( $this, 'handle_test_connection' ) );
		add_action( 'admin_post_ledgerops_disconnect', array( $this, 'handle_disconnect' ) );
	}

	/**
	 * Register top-level "LedgerOps" menu in WordPress Admin Dashboard.
	 */
	public function register_admin_menu() {
		add_menu_page(
			__( 'LedgerOps', 'ledgerops-connector' ),
			__( 'LedgerOps', 'ledgerops-connector' ),
			'manage_options',
			'ledgerops-connector',
			array( $this, 'render_settings_page' ),
			'dashicons-chart-line',
			81
		);
	}

	/**
	 * Load admin CSS/JS only on the LedgerOps settings screen.
	 *
	 * @param string $hook_suffix Current admin page hook.
	 */
	public function enqueue_admin_assets( $hook_suffix ) {
		if ( 'toplevel_page_ledgerops-connector' !== $hook_suffix ) {
			return;
		}
		wp_enqueue_style(
			'ledgerops-admin-css',
			LEDGEROPS_CONNECTOR_URL . 'assets/css/admin.css',
			array(),
			LEDGEROPS_CONNECTOR_VERSION
		);
		wp_enqueue_script(
			'ledgerops-admin-js',
			LEDGEROPS_CONNECTOR_URL . 'assets/js/admin.js',
			array(),
			LEDGEROPS_CONNECTOR_VERSION,
			true
		);
		wp_localize_script(
			'ledgerops-admin-js',
			'ledgeropsAdminL10n',
			array(
				'confirmDisconnect' => __( 'Disconnect this WordPress site from LedgerOps and revoke its signing secret?', 'ledgerops-connector' ),
				'copiedLabel'       => __( 'Copied', 'ledgerops-connector' ),
			)
		);
	}

	private function redirect_with_notice( $type, $message ) {
		$url = add_query_arg(
			array(
				'page'              => 'ledgerops-connector',
				'ledgerops_status'  => $type,
				'ledgerops_message' => rawurlencode( $message ),
			),
			admin_url( 'admin.php' )
		);
		wp_safe_redirect( $url );
		exit;
	}

	public function handle_connect_submission() {
		if ( ! current_user_can( 'manage_options' ) ) {
			wp_die( esc_html__( 'Unauthorized.', 'ledgerops-connector' ), '', array( 'response' => 403 ) );
		}
		check_admin_referer( 'ledgerops_connect_action', 'ledgerops_nonce' );

		$api_url    = isset( $_POST['api_url'] ) ? wp_unslash( $_POST['api_url'] ) : '';
		$token      = isset( $_POST['connection_token'] ) ? wp_unslash( $_POST['connection_token'] ) : '';
		$website_id = isset( $_POST['website_id'] ) ? wp_unslash( $_POST['website_id'] ) : '';

		$result = $this->api->connect_site( $api_url, $token, $website_id );
		if ( is_wp_error( $result ) ) {
			$this->redirect_with_notice( 'error', $result->get_error_message() );
		}

		$this->redirect_with_notice(
			'success',
			__( 'Website connected and verified with LedgerOps.', 'ledgerops-connector' )
		);
	}

	public function handle_settings_submission() {
		if ( ! current_user_can( 'manage_options' ) ) {
			wp_die( esc_html__( 'Unauthorized.', 'ledgerops-connector' ), '', array( 'response' => 403 ) );
		}
		check_admin_referer( 'ledgerops_save_settings_action', 'ledgerops_nonce' );

		$this->settings->update(
			array(
				'tracking_enabled'         => ! empty( $_POST['tracking_enabled'] ),
				'track_page_views'         => ! empty( $_POST['track_page_views'] ),
				'track_landing_pages'      => ! empty( $_POST['track_landing_pages'] ),
				'track_forms'              => ! empty( $_POST['track_forms'] ),
				'track_user_registrations' => ! empty( $_POST['track_user_registrations'] ),
				'respect_dnt'              => ! empty( $_POST['respect_dnt'] ),
				'require_consent'          => ! empty( $_POST['require_consent'] ),
				'sync_forms'               => ! empty( $_POST['sync_forms'] ),
				'sync_leads'               => ! empty( $_POST['sync_leads'] ),
				'sync_site_info'           => ! empty( $_POST['sync_site_info'] ),
				'woocommerce_enabled'      => ! empty( $_POST['woocommerce_enabled'] ),
			)
		);

		$all = $this->settings->get_all();
		if ( $this->settings->is_connected() ) {
			$this->api->push_settings_to_backend();
			if ( ! empty( $all['sync_site_info'] ) ) {
				$this->api->sync_site_info();
			}
		}

		$this->redirect_with_notice(
			'success',
			__( 'LedgerOps tracking and synchronization settings saved.', 'ledgerops-connector' )
		);
	}

	public function handle_test_connection() {
		if ( ! current_user_can( 'manage_options' ) ) {
			wp_die( esc_html__( 'Unauthorized.', 'ledgerops-connector' ), '', array( 'response' => 403 ) );
		}
		check_admin_referer( 'ledgerops_test_action', 'ledgerops_nonce' );

		$result = $this->api->test_connection();
		if ( is_wp_error( $result ) ) {
			$this->redirect_with_notice( 'error', $result->get_error_message() );
		}

		$this->redirect_with_notice(
			'success',
			__( 'Connection verified with LedgerOps backend (HMAC signature valid).', 'ledgerops-connector' )
		);
	}

	public function handle_disconnect() {
		if ( ! current_user_can( 'manage_options' ) ) {
			wp_die( esc_html__( 'Unauthorized.', 'ledgerops-connector' ), '', array( 'response' => 403 ) );
		}
		check_admin_referer( 'ledgerops_disconnect_action', 'ledgerops_nonce' );

		$this->api->disconnect();
		$this->redirect_with_notice(
			'success',
			__( 'Website disconnected and signing credentials revoked.', 'ledgerops-connector' )
		);
	}

	public function render_settings_page() {
		if ( ! current_user_can( 'manage_options' ) ) {
			return;
		}

		$all          = $this->settings->get_all();
		$connected    = $this->settings->is_connected();
		$caps         = $this->settings->detect_environment_capabilities();
		$woo_active   = ! empty( $caps['woocommerce_installed'] );
		$notice_type  = isset( $_GET['ledgerops_status'] ) ? sanitize_key( wp_unslash( $_GET['ledgerops_status'] ) ) : '';
		$notice_text  = isset( $_GET['ledgerops_message'] ) ? sanitize_text_field( wp_unslash( $_GET['ledgerops_message'] ) ) : '';
		$tracking_on  = $connected && ! empty( $all['tracking_enabled'] );
		?>
		<div class="wrap ledgerops-wrap">
			<div class="ledgerops-header">
				<div>
					<h1><?php esc_html_e( 'LedgerOps Connector', 'ledgerops-connector' ); ?></h1>
					<p class="ledgerops-subtitle"><?php esc_html_e( 'Connect your WordPress site to LedgerOps Console for verified tracking, lead capture, and real-time synchronization.', 'ledgerops-connector' ); ?></p>
				</div>
				<span class="ledgerops-badge <?php echo $connected ? 'is-connected' : 'is-disconnected'; ?>">
					<span class="ledgerops-dot"></span>
					<?php echo $connected ? esc_html__( 'Connected', 'ledgerops-connector' ) : esc_html__( 'Not Connected', 'ledgerops-connector' ); ?>
				</span>
			</div>

			<?php if ( ! empty( $notice_text ) ) : ?>
				<div class="notice notice-<?php echo 'error' === $notice_type ? 'error' : 'success'; ?> is-dismissible">
					<p><?php echo esc_html( $notice_text ); ?></p>
				</div>
			<?php endif; ?>

			<?php if ( ! empty( $all['last_error'] ) ) : ?>
				<div class="notice notice-error">
					<p><strong><?php esc_html_e( 'Connection / Sync Error:', 'ledgerops-connector' ); ?></strong> <?php echo esc_html( $all['last_error'] ); ?></p>
				</div>
			<?php endif; ?>

			<!-- Status & Overview Cards -->
			<div class="ledgerops-grid">
				<div class="ledgerops-card">
					<h2><?php esc_html_e( 'API Connection Status', 'ledgerops-connector' ); ?></h2>
					<table class="ledgerops-kv-table">
						<tr>
							<th><?php esc_html_e( 'Connection Status', 'ledgerops-connector' ); ?></th>
							<td>
								<?php if ( $connected ) : ?>
									<strong class="ledgerops-text-success"><?php esc_html_e( 'Connected (Verified)', 'ledgerops-connector' ); ?></strong>
								<?php else : ?>
									<strong class="ledgerops-text-muted"><?php esc_html_e( 'Disconnected', 'ledgerops-connector' ); ?></strong>
								<?php endif; ?>
							</td>
						</tr>
						<tr>
							<th><?php esc_html_e( 'Application API URL', 'ledgerops-connector' ); ?></th>
							<td><code><?php echo ! empty( $all['api_url'] ) ? esc_html( $all['api_url'] ) : esc_html__( 'Not configured', 'ledgerops-connector' ); ?></code></td>
						</tr>
						<tr>
							<th><?php esc_html_e( 'Website Identifier', 'ledgerops-connector' ); ?></th>
							<td>
								<?php if ( ! empty( $all['site_id'] ) ) : ?>
									<code id="ledgerops-site-id-code"><?php echo esc_html( $all['site_id'] ); ?></code>
									<button type="button" class="button button-small ledgerops-copy-btn" data-copy-target="#ledgerops-site-id-code"><?php esc_html_e( 'Copy', 'ledgerops-connector' ); ?></button>
								<?php else : ?>
									<span class="ledgerops-text-muted"><?php esc_html_e( 'Assigned upon verification', 'ledgerops-connector' ); ?></span>
								<?php endif; ?>
							</td>
						</tr>
						<tr>
							<th><?php esc_html_e( 'Signing Token', 'ledgerops-connector' ); ?></th>
							<td>
								<?php if ( ! empty( $all['signing_secret'] ) ) : ?>
									<code><?php echo esc_html( $this->settings->mask_secret( $all['signing_secret'] ) ); ?></code>
								<?php else : ?>
									<span class="ledgerops-text-muted"><?php esc_html_e( 'None', 'ledgerops-connector' ); ?></span>
								<?php endif; ?>
							</td>
						</tr>
						<tr>
							<th><?php esc_html_e( 'Last Sync (UTC)', 'ledgerops-connector' ); ?></th>
							<td><?php echo ! empty( $all['last_sync_at'] ) ? esc_html( $all['last_sync_at'] ) : esc_html__( 'Never', 'ledgerops-connector' ); ?></td>
						</tr>
					</table>

					<?php if ( $connected ) : ?>
						<div class="ledgerops-actions-row">
							<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>">
								<?php wp_nonce_field( 'ledgerops_test_action', 'ledgerops_nonce' ); ?>
								<input type="hidden" name="action" value="ledgerops_test_connection" />
								<button type="submit" class="button button-secondary"><?php esc_html_e( 'Test Connection', 'ledgerops-connector' ); ?></button>
							</form>

							<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>" class="ledgerops-disconnect-form">
								<?php wp_nonce_field( 'ledgerops_disconnect_action', 'ledgerops_nonce' ); ?>
								<input type="hidden" name="action" value="ledgerops_disconnect" />
								<button type="submit" class="button button-link-delete"><?php esc_html_e( 'Disconnect Website', 'ledgerops-connector' ); ?></button>
							</form>
						</div>
					<?php endif; ?>
				</div>

				<div class="ledgerops-card">
					<h2><?php esc_html_e( 'Event Tracking Status', 'ledgerops-connector' ); ?></h2>
					<table class="ledgerops-kv-table">
						<tr>
							<th><?php esc_html_e( 'Tracking Status', 'ledgerops-connector' ); ?></th>
							<td>
								<?php if ( $tracking_on ) : ?>
									<strong class="ledgerops-text-success"><?php esc_html_e( 'Active', 'ledgerops-connector' ); ?></strong>
								<?php elseif ( $connected ) : ?>
									<strong class="ledgerops-text-muted"><?php esc_html_e( 'Paused (Tracking Disabled)', 'ledgerops-connector' ); ?></strong>
								<?php else : ?>
									<strong class="ledgerops-text-muted"><?php esc_html_e( 'Inactive (Connect Website First)', 'ledgerops-connector' ); ?></strong>
								<?php endif; ?>
							</td>
						</tr>
						<tr>
							<th><?php esc_html_e( 'Events Delivered', 'ledgerops-connector' ); ?></th>
							<td><strong><?php echo esc_html( (string) intval( $all['total_events_sent'] ) ); ?></strong></td>
						</tr>
						<tr>
							<th><?php esc_html_e( 'Last Event Sent', 'ledgerops-connector' ); ?></th>
							<td>
								<?php
								if ( ! empty( $all['last_event_at'] ) ) {
									echo esc_html( $all['last_event_name'] . ' · ' . $all['last_event_at'] . ' UTC' );
								} else {
									esc_html_e( 'No events sent yet', 'ledgerops-connector' );
								}
								?>
							</td>
						</tr>
						<tr>
							<th><?php esc_html_e( 'Detected Form Plugins', 'ledgerops-connector' ); ?></th>
							<td>
								<?php
								echo ! empty( $caps['active_form_plugins'] )
									? esc_html( implode( ', ', $caps['active_form_plugins'] ) )
									: esc_html__( 'None detected (frontend opt-in + developer hooks active)', 'ledgerops-connector' );
								?>
							</td>
						</tr>
						<tr>
							<th><?php esc_html_e( 'WooCommerce', 'ledgerops-connector' ); ?></th>
							<td><?php echo $woo_active ? esc_html__( 'Installed (Optional adapter available)', 'ledgerops-connector' ) : esc_html__( 'Not installed (optional)', 'ledgerops-connector' ); ?></td>
						</tr>
					</table>
				</div>
			</div>

			<!-- Connect Website Form -->
			<div class="ledgerops-card ledgerops-card-wide">
				<h2><?php echo $connected ? esc_html__( 'Re-Connect or Rotate Website Credentials', 'ledgerops-connector' ) : esc_html__( 'Connect Website to LedgerOps', 'ledgerops-connector' ); ?></h2>
				<p class="description">
					<?php esc_html_e( 'In LedgerOps Console, open Profile Management → API & Integration → WordPress to copy your Application API URL and generate a single-use Pairing Code (or use an active API Access Token).', 'ledgerops-connector' ); ?>
				</p>
				<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>">
					<?php wp_nonce_field( 'ledgerops_connect_action', 'ledgerops_nonce' ); ?>
					<input type="hidden" name="action" value="ledgerops_connect" />
					<table class="form-table" role="presentation">
						<tr>
							<th scope="row"><label for="ledgerops_api_url"><?php esc_html_e( 'Application API URL', 'ledgerops-connector' ); ?></label></th>
							<td>
								<input name="api_url" id="ledgerops_api_url" type="url" class="regular-text code" required placeholder="https://your-ledgerops-domain.com" value="<?php echo esc_attr( $all['api_url'] ); ?>" />
								<p class="description"><?php esc_html_e( 'HTTPS base URL of your LedgerOps application.', 'ledgerops-connector' ); ?></p>
							</td>
						</tr>
						<tr>
							<th scope="row"><label for="ledgerops_website_id"><?php esc_html_e( 'Website Identifier', 'ledgerops-connector' ); ?></label></th>
							<td>
								<input name="website_id" id="ledgerops_website_id" type="text" class="regular-text code" placeholder="<?php esc_attr_e( 'Auto-generated (or optional custom slug)', 'ledgerops-connector' ); ?>" value="<?php echo esc_attr( $all['site_id'] ); ?>" />
								<p class="description"><?php esc_html_e( 'Verified and issued by LedgerOps upon authentication.', 'ledgerops-connector' ); ?></p>
							</td>
						</tr>
						<tr>
							<th scope="row"><label for="ledgerops_connection_token"><?php esc_html_e( 'API Key / Pairing Code', 'ledgerops-connector' ); ?></label></th>
							<td>
								<input name="connection_token" id="ledgerops_connection_token" type="password" autocomplete="off" class="regular-text code" required placeholder="LOPS-WP-XXXX-XXXX or lops_live_..." />
								<p class="description"><?php esc_html_e( 'Enter a single-use Pairing Code (LOPS-WP-...) or an active LedgerOps API token (lops_live_...).', 'ledgerops-connector' ); ?></p>
							</td>
						</tr>
					</table>
					<?php submit_button( __( 'Connect Website', 'ledgerops-connector' ), 'primary', 'submit', true ); ?>
				</form>
			</div>

			<!-- Tracking & Synchronization Settings -->
			<div class="ledgerops-card ledgerops-card-wide">
				<h2><?php esc_html_e( 'Tracking & Synchronization Settings', 'ledgerops-connector' ); ?></h2>
				<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>">
					<?php wp_nonce_field( 'ledgerops_save_settings_action', 'ledgerops_nonce' ); ?>
					<input type="hidden" name="action" value="ledgerops_save_settings" />
					<table class="form-table" role="presentation">
						<tr>
							<th scope="row"><?php esc_html_e( 'Enable Event Tracking', 'ledgerops-connector' ); ?></th>
							<td>
								<label>
									<input type="checkbox" name="tracking_enabled" value="1" <?php checked( ! empty( $all['tracking_enabled'] ) ); ?> />
									<?php esc_html_e( 'Enable lightweight LedgerOps activity tracking on the public website', 'ledgerops-connector' ); ?>
								</label>
							</td>
						</tr>
						<tr>
							<th scope="row"><?php esc_html_e( 'Frontend Activity Events', 'ledgerops-connector' ); ?></th>
							<td>
								<fieldset>
									<label class="ledgerops-check-row">
										<input type="checkbox" name="track_page_views" value="1" <?php checked( ! empty( $all['track_page_views'] ) ); ?> />
										<?php esc_html_e( 'Page Views (page.view)', 'ledgerops-connector' ); ?>
									</label>
									<label class="ledgerops-check-row">
										<input type="checkbox" name="track_landing_pages" value="1" <?php checked( ! empty( $all['track_landing_pages'] ) ); ?> />
										<?php esc_html_e( 'Landing Page Views (landing_page.view)', 'ledgerops-connector' ); ?>
									</label>
									<label class="ledgerops-check-row">
										<input type="checkbox" name="track_forms" value="1" <?php checked( ! empty( $all['track_forms'] ) ); ?> />
										<?php esc_html_e( 'Frontend Form Submissions (non-sensitive fields only)', 'ledgerops-connector' ); ?>
									</label>
									<label class="ledgerops-check-row">
										<input type="checkbox" name="track_user_registrations" value="1" <?php checked( ! empty( $all['track_user_registrations'] ) ); ?> />
										<?php esc_html_e( 'WordPress User Registrations (user.registered)', 'ledgerops-connector' ); ?>
									</label>
								</fieldset>
							</td>
						</tr>
						<tr>
							<th scope="row"><?php esc_html_e( 'Privacy & Consent', 'ledgerops-connector' ); ?></th>
							<td>
								<fieldset>
									<label class="ledgerops-check-row">
										<input type="checkbox" name="respect_dnt" value="1" <?php checked( ! empty( $all['respect_dnt'] ) ); ?> />
										<?php esc_html_e( 'Respect browser Do Not Track (DNT) preference', 'ledgerops-connector' ); ?>
									</label>
									<label class="ledgerops-check-row">
										<input type="checkbox" name="require_consent" value="1" <?php checked( ! empty( $all['require_consent'] ) ); ?> />
										<?php esc_html_e( 'Wait for visitor consent (WP Consent API or window.LedgerOpsWP.setConsent(true))', 'ledgerops-connector' ); ?>
									</label>
								</fieldset>
							</td>
						</tr>
						<tr>
							<th scope="row"><?php esc_html_e( 'Server-Side Adapters', 'ledgerops-connector' ); ?></th>
							<td>
								<fieldset>
									<label class="ledgerops-check-row">
										<input type="checkbox" name="sync_forms" value="1" <?php checked( ! empty( $all['sync_forms'] ) ); ?> />
										<?php esc_html_e( 'Sync Contact Form 7, WPForms, and Gravity Forms submissions', 'ledgerops-connector' ); ?>
									</label>
									<label class="ledgerops-check-row">
										<input type="checkbox" name="sync_leads" value="1" <?php checked( ! empty( $all['sync_leads'] ) ); ?> />
										<?php esc_html_e( 'Sync custom leads via ledgerops_send_lead hook', 'ledgerops-connector' ); ?>
									</label>
									<label class="ledgerops-check-row">
										<input type="checkbox" name="sync_site_info" value="1" <?php checked( ! empty( $all['sync_site_info'] ) ); ?> />
										<?php esc_html_e( 'Synchronize website metadata (site title, WP version, PHP version)', 'ledgerops-connector' ); ?>
									</label>
									<label class="ledgerops-check-row">
										<input type="checkbox" name="woocommerce_enabled" value="1" <?php checked( ! empty( $all['woocommerce_enabled'] ) ); ?> <?php disabled( ! $woo_active ); ?> />
										<?php
										if ( $woo_active ) {
											esc_html_e( 'Sync WooCommerce Order Created and Purchase events', 'ledgerops-connector' );
										} else {
											esc_html_e( 'WooCommerce Order & Purchase Sync (WooCommerce not detected — optional)', 'ledgerops-connector' );
										}
										?>
									</label>
								</fieldset>
							</td>
						</tr>
					</table>
					<?php submit_button( __( 'Save Settings', 'ledgerops-connector' ) ); ?>
				</form>
			</div>
		</div>
		<?php
	}
}
