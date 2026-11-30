import type { Request } from "express";

import type { ConfigHolder } from "@/server/config/Config";
import { ERRORS } from "@/server/constants";
import { signHmac } from "@/server/crypto";
import { debug } from "@/server/debugger";
import logger from "@/server/logger";
import { getOpenIDClient } from "@/server/openid/client";
import {
  getGithubTeams,
  getGithubUser,
  resolveGithubEndpoints,
  type GithubEndpoints,
  type GithubUser,
} from "@/server/openid/provider/github";
import type { AuthProvider, OpenIDToken, ProviderUser, TokenInfo } from "@/server/plugin/AuthProvider";
import { getFullUrl } from "@/server/plugin/utils";
import type { OpenIDStateStore, ProviderCache } from "@/server/store/Store";
import type { ProxiedTransport } from "@/transport";
import { isNonEmptyString, isObject, readJsonObject } from "@/utils";

const CLIENT_HTTP_TIMEOUT_MS = 30_000;

/**
 * The plugin's GitHub provider: plain OAuth 2.0 with PKCE (GitHub issues no
 * ID token), the account read from `GET /user`, and the teams as groups.
 *
 * The PKCE verifier is kept in the state store, where the OpenID flow keeps
 * its nonce, and is read once in the callback.
 */
export class GithubAuthProvider implements AuthProvider {
  private readonly customFetch: typeof fetch;
  /**
   * The OAuth and API endpoints for the configured host, both derived from
   * `provider-host`.
   */
  private readonly endpoints: GithubEndpoints;

  constructor(
    private readonly config: ConfigHolder,
    private readonly store: OpenIDStateStore & ProviderCache,
    transport?: ProxiedTransport,
  ) {
    this.customFetch = transport?.fetch ?? fetch;
    this.endpoints = resolveGithubEndpoints(config.providerHost);
  }

  getId(): string {
    return "github";
  }

  /**
   * Build the authorize URL, keeping the PKCE verifier for the callback.
   *
   * @param redirectUrl where GitHub sends the user back to
   * @param customState state to use instead of a random one; the login cookie holds it
   * @returns the URL that sends the user to GitHub
   */
  async getLoginUrl(redirectUrl: string, customState?: string): Promise<string> {
    const openidClient = await getOpenIDClient();

    const state = customState ?? openidClient.randomState();
    const verifier = openidClient.randomPKCECodeVerifier();
    const challenge = await openidClient.calculatePKCECodeChallenge(verifier);

    await this.store.setOpenIDState(state, verifier, this.getId());

    const url = new URL("/login/oauth/authorize", this.endpoints.loginHost);
    url.searchParams.set("client_id", this.config.clientId);
    url.searchParams.set("redirect_uri", redirectUrl);
    url.searchParams.set("scope", this.config.scope);
    url.searchParams.set("state", state);
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("code_challenge_method", "S256");

    return url.toString();
  }

  /**
   * Exchange the authorization code in a GitHub callback for an access token.
   *
   * @param callbackRequest the request GitHub redirected to
   * @returns the token and the id of the account it belongs to
   * @throws {URIError} when GitHub refused the login, the issuer mismatches,
   * or the callback carries no usable state or code
   */
  async getToken(callbackRequest: Request): Promise<TokenInfo> {
    const url = getFullUrl(this.config.urlPrefix, callbackRequest);

    // Never log the full callback: it carries the single-use code and state.
    debug(
      "Receive GitHub callback (has code: %s, has state: %s)",
      url.searchParams.has("code"),
      url.searchParams.has("state"),
    );

    // RFC 9207 covers error responses too, so the issuer goes first. Only
    // github.com has a documented value; GHES skips the check.
    if (this.endpoints.issuer && url.searchParams.get("iss") !== this.endpoints.issuer) {
      throw new URIError(ERRORS.GITHUB_AUTHORIZATION_FAILED);
    }

    const errorCode = url.searchParams.get("error");

    if (errorCode) {
      // Only the error code selects the message; the description is forgeable.
      debug("GitHub returned error code: %s", errorCode);

      throw new URIError(
        errorCode === "access_denied" ? ERRORS.GITHUB_ACCESS_DENIED : ERRORS.GITHUB_AUTHORIZATION_FAILED,
      );
    }

    const state = url.searchParams.get("state");

    if (!state) {
      throw new URIError(ERRORS.NO_STATE);
    }

    const code = url.searchParams.get("code");

    if (!code) {
      throw new URIError(ERRORS.NO_CODE);
    }

    const verifier = await this.store.getOpenIDState(state, this.getId());

    if (!verifier) {
      throw new URIError(ERRORS.STATE_NOT_FOUND);
    }

    await this.store.deleteOpenIDState(state, this.getId());

    const accessToken = await this.exchangeCode(url, code, verifier);
    const user = await getGithubUser(this.endpoints.apiBase, accessToken, this.customFetch);

    return { accessToken, subject: user.id };
  }

  /**
   * Read the username and teams of the user a token belongs to.
   *
   * The token has no expiry of its own, so both are cached under the token:
   * otherwise every request of a legacy npm token would call GitHub.
   *
   * @param token the provider token
   * @returns the login, the teams, and the account id
   */
  async getUserinfo(token: OpenIDToken): Promise<ProviderUser> {
    const accessToken = typeof token === "string" ? token : token.accessToken;
    const key = signHmac(accessToken, this.config.secret);

    const user = await this.readUser(key, accessToken);
    const groups = await this.readGroups(key, accessToken);

    const subject = typeof token === "string" ? user.id : (token.subject ?? user.id);

    return { name: user.login, groups, subject };
  }

  /**
   * Exchange an authorization code for an access token.
   *
   * GitHub compares `redirect_uri` against the callback, so only the origin
   * and path are sent, without the query that carried the code and state.
   *
   * @param callbackUrl the URL GitHub redirected to
   * @param code the authorization code
   * @param verifier the PKCE verifier stored when the login started
   * @returns the access token GitHub issued
   */
  private async exchangeCode(callbackUrl: URL, code: string, verifier: string): Promise<string> {
    const body = new URLSearchParams({
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
      code,
      redirect_uri: `${callbackUrl.origin}${callbackUrl.pathname}`,
      code_verifier: verifier,
    });

    const response = await this.customFetch(new URL("/login/oauth/access_token", this.endpoints.loginHost), {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(CLIENT_HTTP_TIMEOUT_MS),
    });

    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error(ERRORS.TOKEN_EXCHANGE_FAILED);
    }

    const payload = await readJsonObject(response, ERRORS.TOKEN_EXCHANGE_FAILED);

    if (!isNonEmptyString(payload.access_token)) {
      throw new Error(ERRORS.TOKEN_EXCHANGE_FAILED);
    }

    return payload.access_token;
  }

  /**
   * Read the account from the cache, or from GitHub.
   *
   * @param key the cache key: the token, never stored as given
   * @param accessToken the provider token
   * @returns the account id and login
   */
  private async readUser(key: string, accessToken: string): Promise<GithubUser> {
    try {
      const cached = await this.store.getUserInfo(key, this.getId());

      if (isObject(cached) && isNonEmptyString(cached.login) && typeof cached.id === "string") {
        return { id: cached.id, login: cached.login };
      }
    } catch {
      debug("No userinfo cache found for key: %s", key);
    }

    const user = await getGithubUser(this.endpoints.apiBase, accessToken, this.customFetch);

    try {
      await this.store.setUserInfo(key, { id: user.id, login: user.login }, this.getId());
    } catch (e: any) {
      logger.warn({ message: e.message }, "Could not set userinfo cache: @{message}");
    }

    return user;
  }

  /**
   * Read the teams from the cache, or from GitHub.
   *
   * @param key the cache key: the token, never stored as given
   * @param accessToken the provider token
   * @returns the `organization/slug` of each team
   */
  private async readGroups(key: string, accessToken: string): Promise<string[]> {
    try {
      const cached = await this.store.getUserGroups(key, this.getId());

      if (cached) return cached;
    } catch {
      debug("No user groups cache found for key: %s", key);
    }

    const groups = await getGithubTeams(this.endpoints.apiBase, accessToken, this.customFetch);

    try {
      await this.store.setUserGroups(key, groups, this.getId());
    } catch (e: any) {
      logger.warn({ message: e.message }, "Could not set user groups cache: @{message}");
    }

    return groups;
  }
}
