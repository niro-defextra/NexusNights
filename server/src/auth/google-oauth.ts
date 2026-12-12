import type { Config } from '../config';

export interface GoogleUser {
  sub: string;
  email: string;
  email_verified: boolean;
  name?: string;
  given_name?: string;
  picture?: string;
}

/**
 * Google OAuth 2.0 / OpenID Connect authorization-code client.
 * The client secret never leaves the server.
 */
export class GoogleOAuth {
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly defaultRedirectUri: string;

  constructor(config: Config) {
    this.clientId = config.google.clientId || '';
    this.clientSecret = config.google.clientSecret || '';
    this.defaultRedirectUri =
      config.google.redirectUri ||
      (config.publicUrl ? `${config.publicUrl}/api/auth/google/callback` : '');
  }

  get configured(): boolean {
    return Boolean(this.clientId && this.clientSecret);
  }

  getAuthUrl(opts: { state: string; redirectUri?: string }): string {
    const params = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: opts.redirectUri || this.defaultRedirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state: opts.state,
      prompt: 'select_account',
      access_type: 'online',
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }

  async exchangeCode(code: string, redirectUri?: string): Promise<{ access_token: string }> {
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.clientId,
        client_secret: this.clientSecret,
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri || this.defaultRedirectUri,
      }),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(`google_token_exchange_failed: ${response.status} ${detail.slice(0, 160)}`);
    }
    return (await response.json()) as { access_token: string };
  }

  async getUser(accessToken: string): Promise<GoogleUser> {
    const response = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!response.ok) throw new Error('google_userinfo_failed');
    return (await response.json()) as GoogleUser;
  }
}
