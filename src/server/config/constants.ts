/** The scope the OpenID flow asks for when none is configured. */
export const openidDefaultScope = "openid";

/** The claim the OpenID flow reads the username from when none is configured. */
export const defaultUsernameClaim = "sub";

/** Where github.com serves its OAuth endpoints; a GitHub Enterprise Server host is also accepted. */
export const githubProviderHost = "https://github.com";

/** The scope the GitHub flow needs to read the teams of the user. */
export const githubDefaultScope = "read:org";

/** Scopes the GitHub flow cannot honour: it returns no ID token and no refresh token. */
export const githubForbiddenScopes = ["openid", "offline_access"];
