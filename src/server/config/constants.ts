/** Where github.com serves its OAuth endpoints; a GitHub Enterprise Server host is also accepted. */
export const githubProviderHost = "https://github.com";

/** The scope the GitHub flow needs to read the teams of the user. */
export const githubDefaultScope = "read:org";

/** Scopes the GitHub flow cannot honour: it returns no ID token and no refresh token. */
export const githubForbiddenScopes = ["openid", "offline_access"];
