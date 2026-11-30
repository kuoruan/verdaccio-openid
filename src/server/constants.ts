import { fileURLToPath } from "node:url";

import { plugin, pluginKey } from "@/constants";

export const staticPath = `/-/static/${pluginKey}`;

export const publicRoot = fileURLToPath(new URL("../client", import.meta.url));

/** Written by the client build: the entry's logical name → its hashed file. Sits outside `publicRoot`. */
export const clientManifestPath = fileURLToPath(new URL("../client-manifest.json", import.meta.url));
export const clientEntryName = `${plugin.name}.js`;

// for Verdaccio <= 6.4, we patch the HTML at a known variable
export const VERDACCIO_BASENAME_UI_OPTIONS_MARKER = "__VERDACCIO_BASENAME_UI_OPTIONS";
// for Verdaccio >= 6.5, we patch the HTML at a known script tag that includes ui-options.js
export const VERDACCIO_UI_OPTIONS_SCRIPT_MARKER = "ui-options.js";

export const CONFIG_ENV_NAME_REGEX = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

/** Provider id the npm WebAuth login routes are mounted under. */
export const webAuthnProviderId = "authn";

/** Provider id the removed loopback CLI login used. */
export const cliProviderId = "cli";

/** Length of a WebAuthn session id, which is `openid-client`'s state length. */
export const SESSION_ID_LENGTH = 43;

export const SESSION_ID_REGEX = /^[A-Za-z0-9_-]+$/;

/** Answer for a CLI that still calls the removed loopback login routes. */
export const messageCliUpgrade =
  "This login flow is no longer supported: CLI 0.20.0 and older must upgrade to " +
  "0.21.0 or newer (npx verdaccio-openid@latest).";

/** The WebAuthn login URL reached the server without the session id it needs. */
export const messageSessionIdMissing = "The login link is incomplete. Run the login command again.";
export const messageSessionIdInvalid = "The login link is not valid. Run the login command again.";

/** The WebAuthn session was consumed or expired before the CLI collected it. */
export const messageSessionExpired = "This login has expired or was already used. Run the login command again.";

export const messageGroupRequired = "You are not a member of the required access group.";
export const messageLoggedAndCloseWindow = "You have logged in successfully and may close this window.";

/** Shown when the callback does not reach the browser that started the login. */
export const messageLoginCannotContinue =
  "This login was started in a different browser or has expired. Start the login again from this browser.";

/**
 * Cookies that bind each login flow to the browser that started it.
 *
 * The UI and npm flows keep separate names so a login started in one does not
 * overwrite the binding of a login started in the other. The prefix is the
 * package, not the full `verdaccio-openid-` name, to keep the header small.
 */
export const LOGIN_COOKIE_NAMES = {
  ui: "openid-login-ui",
  npm: "openid-login-npm",
} as const;

/**
 * How long the browser keeps the cookie that binds a login to it, in milliseconds.
 *
 * It bounds how long that marker stays in the browser, not how long the login
 * can be finished: the store decides that, independently.
 */
export const LOGIN_COOKIE_MAX_AGE_MS = 5 * 60 * 1000;

export const ERRORS = {
  INVALID_TOKEN: "Invalid token format",
  INVALID_ID_TOKEN: "Invalid ID token",
  TOKEN_ENCRYPTION_FAILED_NPM: "The registry could not encrypt the npm token.",
  TOKEN_ENCRYPTION_FAILED: "The registry could not encrypt the token.",
  AUTH_NOT_INITIALIZED: "Authentication is not initialized.",
  CONFIGURATION_DISCOVERY_FAILED: "Could not discover OpenID configuration",
  CONFIGURATION_DISCOVERY_RETRY_LATER: "OpenID configuration discovery is cooling down after a recent failure",
  PROVIDER_HOST_NOT_SET: "Provider host is not set",
  NO_STATE: "No state provided in the request",
  NO_CODE: "No authorization code provided in the request",
  STATE_NOT_FOUND: "The login state is unknown, already used, or expired",
  TOKEN_EXCHANGE_FAILED: "The provider rejected the authorization code.",
  GITHUB_USER_FAILED: "Could not read the GitHub user.",
  GITHUB_TEAMS_FORBIDDEN:
    "GitHub refused the teams request. Check that the app asks for read:org and that the organization has approved it.",
  GITHUB_ACCESS_DENIED: "The login was not authorized at GitHub. Go back and try again.",
  GITHUB_AUTHORIZATION_FAILED: "GitHub could not complete the login. Go back and try again.",
  NO_ACCESS_TOKEN_RETURNED: `No "access_token" was returned from the provider`,
  NO_ID_TOKEN_RETURNED: `"openid" scope is requested but no "id_token" was returned from the provider`,
  ID_TOKEN_NOT_FOUND: "No id_token found in the tokens",
  PROVIDER_NOT_FOUND: "Provider not found",
  NO_CLAIMS_FOUND: "No claims found in the token response",
} as const;
