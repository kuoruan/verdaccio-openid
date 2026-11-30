import type { Config } from "@verdaccio/types";

/**
 * Pure helpers shared by the server, the CLI and the browser: no Express, no
 * Verdaccio at runtime, no network.
 */

/** The characters HTML special characters are replaced with. */
const htmlEntities: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** A path this site serves cannot carry a backslash or a control character. */
// oxlint-disable-next-line no-control-regex
const UNSAFE_PATH = /[\\\u0000-\u001F\u007F]/;

/**
 * Escape a value before it is inserted into HTML.
 *
 * @param value the value to escape
 * @returns the value with the HTML special characters replaced
 */
export function escapeHtml(value: string): string {
  return value.replaceAll(/[&<>"']/g, (character) => htmlEntities[character]);
}

/**
 * Normalize a link target to one that cannot run script or leave this site.
 *
 * The value reaches an `href` attribute, so it is restricted to a path on this
 * site or to an absolute `http`/`https` URL, then escaped.
 *
 * @param backUrl the target to normalize
 * @param fallback the target to use when the value is not a usable link
 * @returns the escaped target, or the fallback unchanged when the target is invalid
 */
export function safeUrl(backUrl: string, fallback = "/"): string {
  const value = backUrl.trim();

  // Browsers turn `\` into `/`, so `/<host>` would become `//<host>`: a value
  // that looks like a path must not be able to leave this site. A control
  // character can hide that rewrite just as well.
  if (value.startsWith("/") && !value.startsWith("//") && !UNSAFE_PATH.test(value)) {
    return escapeHtml(value);
  }

  const url = parseUrl(value);

  if (url && isHttpUrl(url)) {
    return escapeHtml(value);
  }

  // Not an absolute URL, and not a relative path either.
  return fallback;
}

/**
 * Parse JSON without throwing: a failure is reported as undefined.
 *
 * The parsed value is returned as-is (objects, arrays, scalars and null
 * included); callers keep their own shape checks and error policies. A type
 * argument describes the expected value but does not validate its shape.
 *
 * @template T the expected type of the parsed value
 * @param raw the JSON text
 * @returns the parsed value, or undefined when it is not valid JSON
 */
export function safeJsonParse<T = unknown>(raw: string): T | undefined {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

/**
 * Serialize a value as JSON without throwing: a failure is reported as undefined.
 *
 * The counterpart of `safeJsonParse` for the write side. It is only used by
 * the store's own row encoding; a value that holds no JSON form is a bug in
 * the caller, not a reason to fail the whole exchange silently.
 *
 * @param value the value to serialize
 * @returns the JSON text, or undefined when the value has no JSON form
 */
export function safeJsonStringify(value: unknown): string | undefined {
  try {
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
}

/**
 * Check whether a value is `undefined`.
 *
 * @param value the value to check
 * @returns whether the value is `undefined`
 */
export function isUndefined(value: unknown): value is undefined {
  return value === undefined;
}

/**
 * Check whether a value is `null`.
 *
 * @param value the value to check
 * @returns whether the value is `null`
 */
export function isNull(value: unknown): value is null {
  return value === null;
}

/**
 * Strip the trailing slashes from a value.
 *
 * @param value the value to trim
 * @returns the value without trailing slashes
 */
export function stripTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, "");
}

/**
 * Parse a URL without throwing: an unparsable value is reported as undefined.
 *
 * The two-argument form resolves a possibly relative value against a base;
 * a leading slash on the input resets to the host root.
 *
 * @param input the value to parse
 * @param base the base for a relative input
 * @returns the parsed URL, or undefined when the value does not parse
 */
export function parseUrl(input: string, base?: string): URL | undefined {
  try {
    return base === undefined ? new URL(input) : new URL(input, base);
  } catch {
    return undefined;
  }
}

/**
 * Check whether a URL uses HTTP or HTTPS.
 *
 * @param url the URL to check
 * @returns whether the protocol is `http:` or `https:`
 */
export function isHttpUrl(url: URL): boolean {
  return url.protocol === "http:" || url.protocol === "https:";
}

/**
 * Check whether a value is a non-null object, including arrays.
 *
 * @template T the object type to preserve when narrowing
 * @param value the value to check
 * @returns whether the value is an object
 */
export function isObject<T extends object>(
  value: T | string | number | boolean | bigint | symbol | null | undefined,
): value is T;
/**
 * Check whether a value is a non-null object, including arrays.
 *
 * @param value the value to check
 * @returns whether the value is an object
 */
export function isObject(value: unknown): value is Record<string, unknown>;
export function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

/**
 * Check whether a value is a plain object, excluding arrays and `null`.
 *
 * @template T the object type to preserve when narrowing
 * @param value the value to check
 * @returns whether the value is a plain object
 */
export function isPlainObject<T extends object>(
  value: T | string | number | boolean | bigint | symbol | null | undefined,
): value is T;
/**
 * Check whether a value is a plain object, excluding arrays and `null`.
 *
 * @param value the value to check
 * @returns whether the value is a plain object
 */
export function isPlainObject(value: unknown): value is Record<string, unknown>;
export function isPlainObject(value: unknown): value is object {
  return isObject(value) && !Array.isArray(value);
}

/**
 * Deep merge plain objects, with values from `source` winning. Arrays and
 * primitives replace instead of merging, and neither argument is modified.
 *
 * @template T the object type to return
 * @param target the base object
 * @param source the values to apply on top, if any
 * @returns the merged object
 */
export function mergeDeep<T extends object>(target: T, source: object | undefined): T {
  const merged = { ...target } as Record<string, unknown>;

  for (const [key, value] of Object.entries(source ?? {})) {
    const current = merged[key];

    merged[key] = isPlainObject(current) && isPlainObject(value) ? mergeDeep(current, value) : value;
  }

  return merged as T;
}

/**
 * Check whether a value is a string containing more than whitespace.
 *
 * @param value the value to check
 * @returns whether the value is a non-empty string
 */
export function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/**
 * Check whether a value is an array whose entries are all strings.
 *
 * @param value the value to check
 * @returns whether the value is an array of strings
 */
export function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/**
 * Check whether a value is `null` or `undefined`.
 *
 * @param value the value to check
 * @returns whether the value is `null` or `undefined`
 */
export function isUndefOrNull(value: unknown): value is null | undefined {
  return value === null || value === undefined;
}

/** The proxy knobs Verdaccio exposes, plus the environment fallback. */
export type ProxyConfig = Pick<Config, "http_proxy" | "https_proxy" | "no_proxy">;

/**
 * Resolve the proxy configuration from explicit values and the environment.
 *
 * Each field prefers the explicit value, then the lowercase environment
 * variable, then the uppercase one — the same order curl and undici use. A
 * blank value counts as unset and falls through to the next source; this
 * matches the agent, which treats a falsy value as no proxy. `process` is
 * read through `globalThis`, so this stays importable in the browser bundle,
 * where it resolves to no proxy.
 *
 * @param explicit the explicit proxy values, if any
 * @returns the configured values, with unset knobs left out
 */
export function resolveProxyConfig(explicit: ProxyConfig = {}): ProxyConfig {
  const env = (process?.env ?? {}) as Record<string, string | undefined>;
  const pick = (value: string | undefined, lower: string, upper: string): string | undefined => {
    for (const candidate of [value, env[lower], env[upper]]) {
      if (isNonEmptyString(candidate)) return candidate.trim();
    }

    return undefined;
  };

  const http_proxy = pick(explicit.http_proxy, "http_proxy", "HTTP_PROXY");
  const https_proxy = pick(explicit.https_proxy, "https_proxy", "HTTPS_PROXY");
  const no_proxy = pick(explicit.no_proxy, "no_proxy", "NO_PROXY");

  return {
    ...(http_proxy ? { http_proxy } : {}),
    ...(https_proxy ? { https_proxy } : {}),
    ...(no_proxy ? { no_proxy } : {}),
  };
}

/**
 * Describe a resolved proxy configuration for the log, with credentials hidden.
 *
 * This echoes the configuration, not the route the agent picks at request
 * time; `NODE_DEBUG=undici` shows that.
 *
 * @param resolved the output of `resolveProxyConfig`
 * @returns the values a log line may show, or undefined when no proxy is set
 */
export function describeProxyConfig(resolved: ProxyConfig): ProxyConfig | undefined {
  const shown = {
    ...(resolved.http_proxy ? { http_proxy: redactUrlCredentials(resolved.http_proxy) } : {}),
    ...(resolved.https_proxy ? { https_proxy: redactUrlCredentials(resolved.https_proxy) } : {}),
    ...(resolved.no_proxy ? { no_proxy: resolved.no_proxy } : {}),
  };

  return Object.keys(shown).length > 0 ? shown : undefined;
}

/**
 * Hide the credentials a proxy URL may carry.
 *
 * The value is written to the log, where a password must not end up.
 *
 * @param value the proxy URL as configured
 * @returns the value with its password hidden, or "***" for an unreadable value containing "@"
 */
export function redactUrlCredentials(value: string): string {
  const url = parseUrl(value);

  // Without a host the value is not a URL this code can read safely:
  // `user:s3cret@proxy` parses with `user:` as its scheme. An unparsable
  // value says nothing safe either, so only say it is set.
  if (!url || url.host === "") {
    return value.includes("@") ? "***" : value;
  }

  if (url.password) {
    url.password = "***";

    return url.toString();
  }

  // A user name without a password is not a secret, and an `@` elsewhere
  // (path, query) is not a credential either.
  return value;
}

/**
 * Read the JSON body of a response as a plain object.
 *
 * A body that is not a plain object (including `null`, an array and a scalar,
 * or a body that does not parse) is rejected with the message the caller
 * gives, so the protocol never reads a field from a shape it does not
 * understand.
 *
 * @param response the response to read
 * @param unexpected the message for anything that is not a plain object
 * @returns the body as a plain object
 */
export async function readJsonObject(response: Response, unexpected: string): Promise<Record<string, unknown>> {
  const body: unknown = await response.json().catch(() => undefined);

  if (!isPlainObject(body)) {
    throw new Error(unexpected);
  }

  return body;
}
