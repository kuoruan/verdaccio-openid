import { githubProviderHost } from "@/server/config/constants";
import { ERRORS } from "@/server/constants";
import type { OpenIDToken } from "@/server/plugin/AuthProvider";
import { isNonEmptyString, isObject, readJsonObject, stripTrailingSlashes } from "@/utils";

import { PageFetchError, walkPages } from "./paging";

const GITHUB_USER_TIMEOUT_MS = 30_000;
const GITHUB_TEAMS_TIMEOUT_MS = 300_000; // one deadline shared by the whole page walk
const GITHUB_TEAMS_PER_PAGE = 100;

/** Pins the response shape of the endpoints read here. */
const GITHUB_API_VERSION = "2022-11-28";

/** Rejects a teams page whose body or page link cannot be trusted. */
const UNEXPECTED_TEAMS_RESPONSE = "GitHub teams request returned an unexpected response";

export interface GithubEndpoints {
  /** Where the OAuth endpoints live: github.com or the GHES instance itself. */
  loginHost: string;
  /** Where the REST API lives: `api.github.com` or the instance `/api/v3`. */
  apiBase: string;
  /**
   * The RFC 9207 response issuer, known only for github.com. GHES may send
   * its own, but no documented value exists to check against, so it is null.
   */
  issuer: string | null;
}

/**
 * Derive every GitHub endpoint from one host.
 *
 * github.com keeps its REST API on `api.github.com`; a GitHub Enterprise
 * Server instance serves it under its own `/api/v3`, while its OAuth
 * endpoints stay on the instance itself (same as n4bb12's
 * verdaccio-github-oauth-ui `enterprise-origin`).
 *
 * @param host the configured provider host, with or without a trailing slash
 * @returns the login host, the API base, and the response issuer (github.com only) for that host
 */
export function resolveGithubEndpoints(host: string): GithubEndpoints {
  const loginHost = stripTrailingSlashes(host);

  if (loginHost === githubProviderHost) {
    return { loginHost, apiBase: "https://api.github.com", issuer: "https://github.com/login/oauth" };
  }

  return { loginHost, apiBase: `${loginHost}/api/v3`, issuer: null };
}

export interface GithubUser {
  /** The numeric account id, as a string: it never changes when the login does. */
  id: string;
  /** The login, which is unique and is what the user is known by. */
  login: string;
}

const githubHeaders: Record<string, string> = {
  accept: "application/vnd.github+json",
  "x-github-api-version": GITHUB_API_VERSION,
};

/**
 * Read the account an access token belongs to.
 *
 * @param apiBase the GitHub API base, such as `https://api.github.com`
 * @param token the provider token
 * @param customFetch the fetch to use, already bound to the proxy transport
 * @returns the account id and login
 */
export async function getGithubUser(
  apiBase: string,
  token: OpenIDToken,
  customFetch: typeof fetch = fetch,
): Promise<GithubUser> {
  const accessToken = typeof token === "string" ? token : token.accessToken;
  const signal = AbortSignal.timeout(GITHUB_USER_TIMEOUT_MS);

  const response = await customFetch(`${apiBase}/user`, {
    headers: { ...githubHeaders, authorization: `Bearer ${accessToken}` },
    redirect: "manual",
    signal,
  });

  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new PageFetchError(response.status);
  }

  const body = await readJsonObject(response, ERRORS.GITHUB_USER_FAILED);
  const { id, login } = body;

  if ((typeof id !== "number" && typeof id !== "string") || !isNonEmptyString(login)) {
    throw new Error(ERRORS.GITHUB_USER_FAILED);
  }

  return { id: String(id), login };
}

/**
 * Read the teams the user is a direct member of.
 *
 * Returns `organization/slug`, not the team name: a name is neither unique
 * nor reserved, and the slug is what the organization and team URLs use.
 *
 * @param apiBase the GitHub API base, such as `https://api.github.com`
 * @param token the provider token
 * @param customFetch the fetch to use, already bound to the proxy transport
 * @returns the `organization/slug` of each team
 */
export async function getGithubTeams(
  apiBase: string,
  token: OpenIDToken,
  customFetch: typeof fetch = fetch,
): Promise<string[]> {
  const accessToken = typeof token === "string" ? token : token.accessToken;
  // One deadline for the whole walk instead of one per page.
  const signal = AbortSignal.timeout(GITHUB_TEAMS_TIMEOUT_MS);

  // A refused teams read most often means the token lacks `read:org` or the
  // organization has not approved the app; say so instead of a bare status.
  const mapError = (error: unknown): unknown => {
    if (error instanceof PageFetchError && error.status === 403) {
      return new Error(ERRORS.GITHUB_TEAMS_FORBIDDEN);
    }

    return error;
  };

  return walkPages({
    template: `${apiBase}/user/teams`,
    params: { per_page: String(GITHUB_TEAMS_PER_PAGE) },
    accessToken,
    signal,
    customFetch,
    headers: githubHeaders,
    decode: readTeamSlugs,
    mapError,
    unexpected: UNEXPECTED_TEAMS_RESPONSE,
  });
}

/**
 * Read one teams page into `organization/slug` strings.
 *
 * @param response the page response
 * @returns the teams on the page
 */
async function readTeamSlugs(response: Response): Promise<string[]> {
  const entries: unknown = await response.json().catch(() => undefined);

  if (!Array.isArray(entries)) {
    throw new Error(UNEXPECTED_TEAMS_RESPONSE);
  }

  return entries.map((entry) => {
    if (!isObject(entry) || !isNonEmptyString(entry.slug)) {
      throw new Error(UNEXPECTED_TEAMS_RESPONSE);
    }

    const organization = entry.organization;

    if (!isObject(organization) || !isNonEmptyString(organization.login)) {
      throw new Error(UNEXPECTED_TEAMS_RESPONSE);
    }

    return `${organization.login}/${entry.slug}`;
  });
}
