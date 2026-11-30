import { createHash } from "node:crypto";

import type { Request } from "express";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { ConfigHolder } from "@/server/config/Config";
import { ERRORS } from "@/server/constants";
import { signHmac } from "@/server/crypto";
import { GithubAuthProvider } from "@/server/openid/GithubAuthProvider";
import type { OpenIDStateStore, ProviderCache } from "@/server/store/Store";

vi.mock("@/server/logger", () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

vi.mock("@/server/debugger", () => ({
  debug: vi.fn(),
}));

vi.mock("@verdaccio/url", () => ({
  getPublicUrl: vi.fn(() => "https://registry.example.com/"),
}));

const authorizePath = "https://github.com/login/oauth/authorize";
const tokenPath = "https://github.com/login/oauth/access_token";
const userPath = "https://api.github.com/user";
const teamsPath = "https://api.github.com/user/teams";

const account = { id: 12_345, login: "octocat" };
const teams = [{ slug: "front-end", organization: { login: "acme" } }];

/** Every request that reached the network, so the tests can prove one did not. */
const requests: string[] = [];
/** What the token endpoint answered, per test. */
let tokenResponse: () => Response = () => HttpResponse.json({ access_token: "gho-access", token_type: "bearer" });

const server = setupServer(
  http.post(tokenPath, async ({ request }) => {
    requests.push(request.url);
    tokenRequests.push(await request.text());

    return tokenResponse();
  }),
  http.get(userPath, ({ request }) => {
    requests.push(request.url);
    return HttpResponse.json(account);
  }),
  http.get(teamsPath, ({ request }) => {
    requests.push(request.url);
    return HttpResponse.json(teams);
  }),
);

/** Bodies posted to the token endpoint. */
const tokenRequests: string[] = [];

beforeAll(() => {
  server.listen({ onUnhandledFrame: "error" });
});

afterEach(() => {
  server.resetHandlers();
  requests.length = 0;
  tokenRequests.length = 0;
  tokenResponse = () => HttpResponse.json({ access_token: "gho-access", token_type: "bearer" });
  vi.clearAllMocks();
});

afterAll(() => {
  server.close();
});

describe("GithubAuthProvider", () => {
  let config: ConfigHolder;
  let store: OpenIDStateStore & ProviderCache;
  let provider: GithubAuthProvider;
  /** State store calls, in order, to prove the state is consumed before the exchange. */
  let stateCalls: string[];

  beforeEach(() => {
    stateCalls = [];

    config = {
      providerHost: "https://github.com",
      providerType: undefined,
      scope: "read:org",
      clientId: "github-client-id",
      clientSecret: "github-client-secret",
      usernameClaim: "sub",
      authorizedGroups: true,
      storeType: "memory" as any,
      secret: "test-secret",
      security: {} as any,
      urlPrefix: "",
      packages: {},
      keepPasswdLogin: false,
      loginButtonText: "Login",
      getStoreConfig: vi.fn(() => ({})),
    } as unknown as ConfigHolder;

    store = {
      setOpenIDState: vi.fn((key: string) => {
        stateCalls.push(`set:${key}`);
      }),
      getOpenIDState: vi.fn((key: string) => {
        stateCalls.push(`get:${key}`);
        return "stored-verifier";
      }),
      deleteOpenIDState: vi.fn((key: string) => {
        stateCalls.push(`delete:${key}`);
      }),
      setUserInfo: vi.fn(() => {}),
      getUserInfo: vi.fn(() => undefined),
      setUserGroups: vi.fn(() => {}),
      getUserGroups: vi.fn(() => undefined),
    };

    provider = new GithubAuthProvider(config, store);
  });

  async function callback(query: string): Promise<Request> {
    return { url: `/-/oauth/callback${query}` } as Request;
  }

  describe("getId", () => {
    it("namespaces its state under github", () => {
      expect(provider.getId()).toBe("github");
    });
  });

  describe("getLoginUrl", () => {
    it("keeps the state the login flow generated and stores the PKCE verifier", async () => {
      const url = new URL(await provider.getLoginUrl("https://registry.example.com/-/oauth/callback", "flow-state"));

      expect(url.origin + url.pathname).toBe(authorizePath);
      expect(url.searchParams.get("state")).toBe("flow-state");
      expect(url.searchParams.get("redirect_uri")).toBe("https://registry.example.com/-/oauth/callback");
      expect(url.searchParams.get("client_id")).toBe("github-client-id");
      expect(url.searchParams.get("scope")).toBe("read:org");
      expect(url.searchParams.get("code_challenge_method")).toBe("S256");

      const [, verifier, providerId] = vi.mocked(store.setOpenIDState).mock.calls[0];
      expect(providerId).toBe("github");
      expect(verifier).toHaveLength(43);
      expect(url.searchParams.get("code_challenge")).toBe(createHash("sha256").update(verifier).digest("base64url"));
    });

    it("generates its own state when the flow does not pass one", async () => {
      const url = new URL(await provider.getLoginUrl("https://registry.example.com/-/oauth/callback"));
      const state = url.searchParams.get("state");

      expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(vi.mocked(store.setOpenIDState).mock.calls[0][0]).toBe(state);
    });
  });

  describe("GitHub Enterprise Server", () => {
    /** A provider pointed at an instance instead of github.com. */
    function ghesProvider(host: string): GithubAuthProvider {
      return new GithubAuthProvider({ ...config, providerHost: host } as any, store);
    }

    it("derives every endpoint from the instance host", async () => {
      const ghe = "https://github.example.com";
      const provider = ghesProvider(ghe);
      const url = new URL(await provider.getLoginUrl("https://registry.example.com/-/oauth/callback", "state"));

      expect(url.origin + url.pathname).toBe(`${ghe}/login/oauth/authorize`);

      const states: string[] = [];
      tokenResponse = () => {
        states.push(tokenRequests[0]);
        return HttpResponse.json({ access_token: "gho-access", token_type: "bearer" });
      };

      server.use(
        http.post(`${ghe}/login/oauth/access_token`, async ({ request }) => {
          requests.push(request.url);
          tokenRequests.push(await request.text());

          return tokenResponse();
        }),
        http.get(`${ghe}/api/v3/user`, ({ request }) => {
          requests.push(request.url);

          return HttpResponse.json(account);
        }),
        http.get(`${ghe}/api/v3/user/teams`, ({ request }) => {
          requests.push(request.url);

          return HttpResponse.json(teams);
        }),
      );

      await provider.getToken(await callback("?state=state&code=the-code"));
      await provider.getUserinfo("gho-access");

      expect(states).toHaveLength(1);
      expect(tokenRequests[0]).toContain("code=the-code");
      expect(tokenRequests[0]).toContain("code_verifier=");

      expect(requests).toContain(`${ghe}/api/v3/user`);
      expect(requests).toContain(`${ghe}/api/v3/user/teams?per_page=100&page=1`);
    });

    it("skips the issuer check without a documented GHES value", async () => {
      const provider = ghesProvider("https://github.example.com");

      server.use(
        http.post("https://github.example.com/login/oauth/access_token", async () =>
          HttpResponse.json({ access_token: "gho-access", token_type: "bearer" }),
        ),
        http.get("https://github.example.com/api/v3/user", () => HttpResponse.json(account)),
        http.get("https://github.example.com/api/v3/user/teams", () => HttpResponse.json(teams)),
      );

      await expect(provider.getToken(await callback("?state=state&code=the-code"))).resolves.toEqual({
        accessToken: "gho-access",
        subject: "12345",
      });
    });

    it("keeps the api.github.com base for github.com", async () => {
      const provider = ghesProvider("https://github.com/");

      const url = new URL(await provider.getLoginUrl("https://registry.example.com/-/oauth/callback", "state"));

      expect(url.origin).toBe("https://github.com");
      expect(requests).toEqual([]);
    });
  });

  describe("getToken", () => {
    it("exchanges the code with the stored verifier and returns the account id", async () => {
      await expect(
        provider.getToken(
          await callback("?state=flow-state&code=the-code&iss=https%3A%2F%2Fgithub.com%2Flogin%2Foauth"),
        ),
      ).resolves.toEqual({
        accessToken: "gho-access",
        subject: "12345",
      });

      const body = new URLSearchParams(tokenRequests[0]);
      expect(body.get("client_id")).toBe("github-client-id");
      expect(body.get("client_secret")).toBe("github-client-secret");
      expect(body.get("code")).toBe("the-code");
      expect(body.get("redirect_uri")).toBe("https://registry.example.com/-/oauth/callback");
      expect(body.get("code_verifier")).toBe("stored-verifier");
    });

    it("consumes the state before exchanging the code", async () => {
      await provider.getToken(
        await callback("?state=flow-state&code=the-code&iss=https%3A%2F%2Fgithub.com%2Flogin%2Foauth"),
      );

      expect(stateCalls).toEqual(["get:flow-state", "delete:flow-state"]);
    });

    it("rejects a callback without a state", async () => {
      await expect(
        provider.getToken(await callback("?code=the-code&iss=https%3A%2F%2Fgithub.com%2Flogin%2Foauth")),
      ).rejects.toThrow(ERRORS.NO_STATE);
      expect(requests).toEqual([]);
    });

    it("rejects a state it did not issue without calling GitHub", async () => {
      vi.mocked(store.getOpenIDState).mockReturnValue(undefined);

      await expect(
        provider.getToken(await callback("?state=replayed&code=the-code&iss=https%3A%2F%2Fgithub.com%2Flogin%2Foauth")),
      ).rejects.toThrow(ERRORS.STATE_NOT_FOUND);
      expect(requests).toEqual([]);
      expect(store.deleteOpenIDState).not.toHaveBeenCalled();
    });

    it("rejects a callback without a code", async () => {
      await expect(
        provider.getToken(await callback("?state=flow-state&iss=https%3A%2F%2Fgithub.com%2Flogin%2Foauth")),
      ).rejects.toThrow(ERRORS.NO_CODE);
      expect(requests).toEqual([]);
      expect(stateCalls).toEqual([]);
    });

    it("rejects a denied login without touching the state store", async () => {
      await expect(
        provider.getToken(
          await callback(
            "?error=access_denied&error_description=forged&state=flow-state&iss=https%3A%2F%2Fgithub.com%2Flogin%2Foauth",
          ),
        ),
      ).rejects.toThrow(ERRORS.GITHUB_ACCESS_DENIED);
      expect(requests).toEqual([]);
      expect(stateCalls).toEqual([]);
    });

    it("rejects other provider errors without echoing the description", async () => {
      await expect(
        provider.getToken(
          await callback(
            "?error=server_error&error_description=forged&state=flow-state&iss=https%3A%2F%2Fgithub.com%2Flogin%2Foauth",
          ),
        ),
      ).rejects.toThrow(ERRORS.GITHUB_AUTHORIZATION_FAILED);
    });

    it("accepts the github.com response issuer", async () => {
      await expect(
        provider.getToken(
          await callback("?state=flow-state&code=the-code&iss=https%3A%2F%2Fgithub.com%2Flogin%2Foauth"),
        ),
      ).resolves.toEqual({ accessToken: "gho-access", subject: "12345" });
    });

    it.each([
      ["without an issuer"],
      ["with an empty issuer", "&iss="],
      ["with a wrong issuer", "&iss=https%3A%2F%2Fevil.example.com"],
    ])("rejects a github.com response %s without calling GitHub", async (_label, suffix = "") => {
      await expect(provider.getToken(await callback(`?state=flow-state&code=the-code${suffix}`))).rejects.toThrow(
        ERRORS.GITHUB_AUTHORIZATION_FAILED,
      );
      expect(requests).toEqual([]);
      expect(stateCalls).toEqual([]);
    });

    it("rejects a github.com error response with an unexpected issuer", async () => {
      await expect(
        provider.getToken(await callback("?error=server_error&state=flow-state&iss=https%3A%2F%2Fevil.example.com")),
      ).rejects.toThrow(ERRORS.GITHUB_AUTHORIZATION_FAILED);
      expect(requests).toEqual([]);
      expect(stateCalls).toEqual([]);
    });

    it("rejects a token response without an access token", async () => {
      tokenResponse = () => HttpResponse.json({ error: "bad_verification_code" });

      await expect(
        provider.getToken(
          await callback("?state=flow-state&code=the-code&iss=https%3A%2F%2Fgithub.com%2Flogin%2Foauth"),
        ),
      ).rejects.toThrow(ERRORS.TOKEN_EXCHANGE_FAILED);
    });

    it("rejects a refused token request", async () => {
      tokenResponse = () => new HttpResponse(null, { status: 400 });

      await expect(
        provider.getToken(
          await callback("?state=flow-state&code=the-code&iss=https%3A%2F%2Fgithub.com%2Flogin%2Foauth"),
        ),
      ).rejects.toThrow(ERRORS.TOKEN_EXCHANGE_FAILED);
    });
  });

  describe("getUserinfo", () => {
    it("reads the account and the teams, and caches both under the same hashed token", async () => {
      await expect(provider.getUserinfo("gho-access")).resolves.toEqual({
        name: "octocat",
        groups: ["acme/front-end"],
        subject: "12345",
      });

      const key = signHmac("gho-access", "test-secret");
      expect(key).not.toBe("gho-access");
      expect(vi.mocked(store.setUserInfo).mock.calls[0]).toEqual([key, { id: "12345", login: "octocat" }, "github"]);
      expect(vi.mocked(store.setUserGroups).mock.calls[0]).toEqual([key, ["acme/front-end"], "github"]);
    });

    it("serves a cached account and cached teams without calling GitHub", async () => {
      vi.mocked(store.getUserInfo).mockReturnValue({ id: "12345", login: "octocat" });
      vi.mocked(store.getUserGroups).mockReturnValue(["acme/front-end"]);

      await expect(provider.getUserinfo("gho-access")).resolves.toEqual({
        name: "octocat",
        groups: ["acme/front-end"],
        subject: "12345",
      });
      expect(requests).toEqual([]);
    });

    it("keeps the subject the token already carries", async () => {
      await expect(
        provider.getUserinfo({ accessToken: "gho-access", subject: "provider-subject" }),
      ).resolves.toMatchObject({ subject: "provider-subject" });
    });

    it("does not share cached teams between two tokens of one account", async () => {
      await provider.getUserinfo("first-token");
      await provider.getUserinfo("second-token");

      const keys = vi.mocked(store.setUserGroups).mock.calls.map(([key]) => key);
      expect(keys).toEqual([signHmac("first-token", "test-secret"), signHmac("second-token", "test-secret")]);
      expect(requests.filter((url) => url.startsWith(teamsPath))).toHaveLength(2);
      expect(vi.mocked(store.setUserInfo).mock.calls.map(([key]) => key)).toEqual(keys);
    });

    it("refetches the teams once the cache is gone", async () => {
      vi.mocked(store.getUserInfo).mockReturnValue({ id: "12345", login: "octocat" });
      vi.mocked(store.getUserGroups).mockReturnValueOnce(["acme/front-end"]).mockReturnValueOnce(undefined);

      await provider.getUserinfo("gho-access");
      await provider.getUserinfo("gho-access");

      expect(requests.filter((url) => url.startsWith(teamsPath))).toHaveLength(1);
    });

    it("fails without caching when GitHub refuses the teams read", async () => {
      server.use(http.get(teamsPath, () => new HttpResponse(null, { status: 403 })));

      await expect(provider.getUserinfo("gho-access")).rejects.toThrow(ERRORS.GITHUB_TEAMS_FORBIDDEN);
      expect(store.setUserGroups).not.toHaveBeenCalled();
      // The account is cached before the teams are read, as in the OpenID provider.
      expect(store.setUserInfo).toHaveBeenCalled();
    });

    it("reports a rejected token", async () => {
      server.use(http.get(userPath, () => new HttpResponse(null, { status: 401 })));

      await expect(provider.getUserinfo("gho-access")).rejects.toThrow(/status 401/);
      expect(store.setUserInfo).not.toHaveBeenCalled();
    });

    it("falls back to GitHub when the cached account is unusable", async () => {
      vi.mocked(store.getUserInfo).mockReturnValue({ login: 42 });

      await expect(provider.getUserinfo("gho-access")).resolves.toMatchObject({ name: "octocat" });
      expect(requests).toContain(userPath);
    });
  });
});
