import { afterEach, beforeEach, describe, expect, it, vi, expectTypeOf } from "vitest";

import {
  describeProxyConfig,
  escapeHtml,
  isNonEmptyString,
  isNull,
  isObject,
  isHttpUrl,
  isPlainObject,
  parseUrl,
  isStringArray,
  isUndefOrNull,
  isUndefined,
  mergeDeep,
  readJsonObject,
  redactUrlCredentials,
  resolveProxyConfig,
  safeJsonParse,
  safeJsonStringify,
  safeUrl,
  stripTrailingSlashes,
} from "@/utils";
import { STORE_VALUE_LABELS } from "@/server/store/constants";

describe("escapeHtml", () => {
  it("should escape the characters that end an attribute or start a tag", () => {
    expect(escapeHtml(`<a href="x">it's & more</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;it&#39;s &amp; more&lt;/a&gt;");
  });
});

describe("safeUrl", () => {
  it("should keep a path on this site", () => {
    expect(safeUrl("/-/web/detail?a=b")).toBe("/-/web/detail?a=b");
  });

  it("should refuse a protocol-relative path", () => {
    expect(safeUrl("//evil.example.com")).toBe("/");
  });

  it("should keep an absolute http or https URL", () => {
    expect(safeUrl("https://example.com/x")).toBe("https://example.com/x");
    expect(safeUrl("http://example.com/x")).toBe("http://example.com/x");
  });

  it("should refuse a URL that runs script or embeds data", () => {
    expect(safeUrl("javascript:alert(1)")).toBe("/");
    expect(safeUrl("JavaScript:alert(1)")).toBe("/");
    expect(safeUrl("data:text/html,x")).toBe("/");
  });

  it("should refuse a path that browsers would normalize to another host", () => {
    expect(safeUrl("/\\evil.example.com")).toBe("/");
    expect(safeUrl("/\tevil.example.com")).toBe("/");
    expect(safeUrl("/\nevil.example.com")).toBe("/");
    expect(safeUrl("/-/web/\u0000detail")).toBe("/");
  });

  it("should escape the target it keeps", () => {
    expect(safeUrl(`/-/web/detail?a="b"&c=<d>`)).toBe("/-/web/detail?a=&quot;b&quot;&amp;c=&lt;d&gt;");
  });

  it("should fall back to the target it was given", () => {
    expect(safeUrl("nonsense", "/-/web")).toBe("/-/web");
  });
});

describe("redactUrlCredentials", () => {
  it("hides the password of a proxy URL", () => {
    expect(redactUrlCredentials("http://user:s3cret@proxy.example.com:3128")).toBe(
      "http://user:***@proxy.example.com:3128/",
    );
  });

  it("hides the password of a socks proxy URL", () => {
    expect(redactUrlCredentials("socks5://user:s3cret@proxy.example.com:1080")).toBe(
      "socks5://user:***@proxy.example.com:1080",
    );
  });

  it("returns a URL without credentials unchanged", () => {
    expect(redactUrlCredentials("http://proxy.example.com:3128")).toBe("http://proxy.example.com:3128");
    expect(redactUrlCredentials("http://user@proxy.example.com")).toBe("http://user@proxy.example.com");
    // An `@` in the path or query is not a credential.
    expect(redactUrlCredentials("http://proxy.example.com/route@2")).toBe("http://proxy.example.com/route@2");
  });

  it("hides a value that cannot be parsed but looks like it holds credentials", () => {
    expect(redactUrlCredentials("user:s3cret@proxy")).toBe("***");
    expect(redactUrlCredentials("proxy.example.com:3128")).toBe("proxy.example.com:3128");
  });
});

describe("resolveProxyConfig", () => {
  const ENV_KEYS = ["http_proxy", "https_proxy", "no_proxy", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY"] as const;

  beforeEach(() => {
    for (const key of ENV_KEYS) vi.stubEnv(key, "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("prefers the explicit value over the environment", () => {
    vi.stubEnv("https_proxy", "http://from-env:8080");

    expect(resolveProxyConfig({ https_proxy: "http://from-config:8080" })).toEqual({
      https_proxy: "http://from-config:8080",
    });
  });

  it("prefers the lowercase variable over the uppercase one", () => {
    vi.stubEnv("http_proxy", "http://lower:8080");
    vi.stubEnv("HTTP_PROXY", "http://upper:8080");

    expect(resolveProxyConfig()).toEqual({ http_proxy: "http://lower:8080" });
  });

  it("treats a blank value as unset, so the next source applies", () => {
    // A blank value counts as unset and falls through, matching the agent,
    // which treats a falsy value as no proxy for that source.
    vi.stubEnv("http_proxy", "");
    vi.stubEnv("HTTP_PROXY", "http://upper:8080");

    expect(resolveProxyConfig()).toEqual({ http_proxy: "http://upper:8080" });
  });

  it("trims whitespace and drops blanks", () => {
    expect(resolveProxyConfig({ http_proxy: "  http://p:8080  ", no_proxy: "   " })).toEqual({
      http_proxy: "http://p:8080",
    });
  });

  it("returns empty when nothing is configured", () => {
    expect(resolveProxyConfig()).toEqual({});
  });
});

describe("describeProxyConfig", () => {
  it("hides credentials and reports undefined when empty", () => {
    expect(describeProxyConfig({ https_proxy: "http://user:s3cret@proxy:8080", no_proxy: "localhost" })).toEqual({
      https_proxy: "http://user:***@proxy:8080/",
      no_proxy: "localhost",
    });
    expect(describeProxyConfig({})).toBeUndefined();
  });
});

describe("safeJsonParse", () => {
  it("keeps an optional expected type without validating the parsed shape", () => {
    const parsed = safeJsonParse<{ a: number }>('{"a":1}');

    expectTypeOf(parsed).toEqualTypeOf<{ a: number } | undefined>();
    expectTypeOf(safeJsonParse("{}")).toEqualTypeOf<unknown>();
    expect(parsed).toEqual({ a: 1 });
    expect(safeJsonParse<{ a: number }>("null")).toBeNull();
  });

  it("returns the parsed value on valid JSON", () => {
    expect(safeJsonParse('{"a":1}')).toEqual({ a: 1 });
    expect(safeJsonParse("[1,2]")).toEqual([1, 2]);
  });

  it("passes scalars and null through instead of rejecting them", () => {
    expect(safeJsonParse("null")).toBeNull();
    expect(safeJsonParse("42")).toBe(42);
    expect(safeJsonParse('"s"')).toBe("s");
  });

  it("reports invalid JSON as undefined", () => {
    expect(safeJsonParse("not-json")).toBeUndefined();
    expect(safeJsonParse('{"a":}')).toBeUndefined();
    expect(safeJsonParse("")).toBeUndefined();
  });
});

describe("safeJsonStringify", () => {
  it("serializes the value it can represent", () => {
    expect(safeJsonStringify({ a: 1 })).toBe('{"a":1}');
    expect(safeJsonStringify([1, 2])).toBe("[1,2]");
    expect(safeJsonStringify("s")).toBe('"s"');
  });

  it("reports a value with no JSON form as undefined", () => {
    expect(safeJsonStringify(undefined)).toBeUndefined();
    expect(safeJsonStringify(() => {})).toBeUndefined();

    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(safeJsonStringify(cyclic)).toBeUndefined();
  });

  it("round-trips through safeJsonParse", () => {
    const value = { username: "u", uiToken: "ui", npmToken: "npm" };
    expect(safeJsonParse(safeJsonStringify(value) as string)).toEqual(value);
  });
});

describe("stripTrailingSlashes", () => {
  it("removes every trailing slash", () => {
    expect(stripTrailingSlashes("https://registry.example.com/")).toBe("https://registry.example.com");
    expect(stripTrailingSlashes("https://registry.example.com///")).toBe("https://registry.example.com");
  });

  it("leaves a value without a trailing slash untouched", () => {
    expect(stripTrailingSlashes("/prefix")).toBe("/prefix");
    expect(stripTrailingSlashes("/a/b")).toBe("/a/b");
    expect(stripTrailingSlashes("")).toBe("");
  });
});

describe("nullish guards", () => {
  it("distinguishes undefined, null and falsy values", () => {
    expect(isUndefined(undefined)).toBe(true);
    expect(isUndefined(null)).toBe(false);
    expect(isUndefined(0)).toBe(false);
    expect(isUndefined("")).toBe(false);

    expect(isNull(null)).toBe(true);
    expect(isNull(undefined)).toBe(false);
    expect(isNull(0)).toBe(false);

    expect(isUndefOrNull(null)).toBe(true);
    expect(isUndefOrNull(undefined)).toBe(true);
    expect(isUndefOrNull(0)).toBe(false);
    expect(isUndefOrNull(false)).toBe(false);
    expect(isUndefOrNull("")).toBe(false);
  });
});

describe("isObject", () => {
  it("accepts objects and rejects null and primitives", () => {
    expect(isObject({})).toBe(true);
    expect(isObject([])).toBe(true);
    expect(isObject(null)).toBe(false);
    expect(isObject(undefined)).toBe(false);
    expect(isObject("object")).toBe(false);
    expect(isObject(0)).toBe(false);
  });

  it("preserves an object branch and supports unknown input", () => {
    function ttl(value: { ttl: number } | string | undefined): number | undefined {
      if (!isObject(value)) return undefined;

      expectTypeOf(value).toEqualTypeOf<{ ttl: number }>();
      return value.ttl;
    }

    expect(ttl({ ttl: 5000 })).toBe(5000);
    expect(ttl("redis://localhost")).toBeUndefined();
    expect(ttl(undefined)).toBeUndefined();

    const value: unknown = { ttl: 5000 };
    if (isObject(value)) {
      expectTypeOf(value).toEqualTypeOf<Record<string, unknown>>();
      expect(value.ttl).toBe(5000);
    }
  });
});

describe("isPlainObject", () => {
  it("accepts plain objects and rejects arrays, null and primitives", () => {
    expect(isPlainObject({})).toBe(true);
    expect(isPlainObject({ a: 1 })).toBe(true);
    expect(isPlainObject([])).toBe(false);
    expect(isPlainObject(null)).toBe(false);
    expect(isPlainObject(undefined)).toBe(false);
    expect(isPlainObject("object")).toBe(false);
    expect(isPlainObject(0)).toBe(false);
  });

  it("preserves an object branch and supports unknown input", () => {
    function expiresIn(signOptions: { expiresIn: string } | string | undefined): string | undefined {
      if (!isPlainObject(signOptions)) return undefined;

      expectTypeOf(signOptions).toEqualTypeOf<{ expiresIn: string }>();
      return signOptions.expiresIn;
    }

    expect(expiresIn({ expiresIn: "1h" })).toBe("1h");
    expect(expiresIn("1h")).toBeUndefined();

    const value: unknown = { expiresIn: "1h" };
    if (isPlainObject(value)) {
      expectTypeOf(value).toEqualTypeOf<Record<string, unknown>>();
      expect(value.expiresIn).toBe("1h");
    }
  });
});

describe("mergeDeep", () => {
  it("merges nested objects with the source winning", () => {
    const target = { web: { sign: { expiresIn: "1h" }, verify: {} }, api: { legacy: true } };

    expect(mergeDeep(target, { api: { legacy: false } })).toEqual({
      web: { sign: { expiresIn: "1h" }, verify: {} },
      api: { legacy: false },
    });
    expect(mergeDeep(target, { web: { sign: { algorithm: "HS512" } } })).toEqual({
      web: { sign: { expiresIn: "1h", algorithm: "HS512" }, verify: {} },
      api: { legacy: true },
    });
  });

  it("replaces arrays instead of joining them", () => {
    expect(mergeDeep({ verify: { algorithms: ["HS256"] } }, { verify: { algorithms: ["HS512"] } })).toEqual({
      verify: { algorithms: ["HS512"] },
    });
  });

  it("returns the target when there is no source", () => {
    const target = { api: { legacy: true } };

    expect(mergeDeep(target, undefined)).toEqual(target);
    expect(mergeDeep(target, {})).not.toBe(target);
  });

  it("does not modify either argument", () => {
    const target = { web: { sign: { expiresIn: "1h" } } };
    const source = { web: { sign: { algorithm: "HS512" } } };

    mergeDeep(target, source);

    expect(target).toEqual({ web: { sign: { expiresIn: "1h" } } });
    expect(source).toEqual({ web: { sign: { algorithm: "HS512" } } });
  });
});

describe("isNonEmptyString", () => {
  it("accepts strings that hold more than whitespace", () => {
    expect(isNonEmptyString("a")).toBe(true);
    expect(isNonEmptyString(" a ")).toBe(true);
    expect(isNonEmptyString("")).toBe(false);
    expect(isNonEmptyString("   ")).toBe(false);
    expect(isNonEmptyString(undefined)).toBe(false);
    expect(isNonEmptyString(1)).toBe(false);
  });
});

describe("isStringArray", () => {
  it("accepts arrays of strings and rejects mixed or non-string entries", () => {
    expect(isStringArray([])).toBe(true);
    expect(isStringArray(["a", "b"])).toBe(true);
    expect(isStringArray(["a", 1])).toBe(false);
    expect(isStringArray("a")).toBe(false);
    expect(isStringArray(null)).toBe(false);
    expect(isStringArray(undefined)).toBe(false);
  });
});

describe("STORE_VALUE_LABELS", () => {
  it("covers every store kind", () => {
    expect(STORE_VALUE_LABELS).toEqual({
      state: "openid state nonce",
      userInfo: "user info payload",
      userGroups: "user groups payload",
      webAuthn: "webauthn token",
      loginResult: "login result",
    });
  });
});

describe("readJsonObject", () => {
  const message = "unexpected";

  function jsonResponse(body: unknown): Response {
    return { json: async () => body } as Response;
  }

  it("returns a plain object body", async () => {
    await expect(readJsonObject(jsonResponse({ token: "x" }), message)).resolves.toEqual({ token: "x" });
  });

  it.each([[null], [[]], ["token"], [42]])("rejects the non-object body %j", async (body) => {
    await expect(readJsonObject(jsonResponse(body), message)).rejects.toThrow(message);
  });

  it("rejects a body that does not parse", async () => {
    const broken = { json: async () => Promise.reject(new SyntaxError("bad json")) } as unknown as Response;

    await expect(readJsonObject(broken, message)).rejects.toThrow(message);
  });
});

describe("parseUrl", () => {
  it("returns the parsed URL", () => {
    expect(parseUrl("https://registry.example.com/")?.href).toBe("https://registry.example.com/");
  });

  it("resolves a relative input against the base", () => {
    expect(parseUrl("/-/v1/login", "https://registry.example.com/")?.href).toBe(
      "https://registry.example.com/-/v1/login",
    );
  });

  it("returns undefined for an unparsable value", () => {
    expect(parseUrl("https://")).toBeUndefined();
    expect(parseUrl("http://[::1")).toBeUndefined();
  });

  it("returns undefined when the base does not parse", () => {
    expect(parseUrl("/-/v1/login", "https://")).toBeUndefined();
  });

  it("resets a leading-slash input to the host root instead of appending", () => {
    expect(parseUrl("/user", "https://ghe.example.com/api/v3")?.href).toBe("https://ghe.example.com/user");
  });
});

describe("isHttpUrl", () => {
  it("accepts http and https", () => {
    expect(isHttpUrl(parseUrl("http://registry.example.com/")!)).toBe(true);
    expect(isHttpUrl(parseUrl("https://registry.example.com/")!)).toBe(true);
  });

  it("rejects anything else", () => {
    expect(isHttpUrl(parseUrl("ftp://registry.example.com/")!)).toBe(false);
    expect(isHttpUrl(parseUrl("file:///etc/passwd")!)).toBe(false);
  });
});
