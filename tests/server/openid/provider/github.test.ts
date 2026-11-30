import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { ERRORS } from "@/server/constants";
import { getGithubTeams, getGithubUser, resolveGithubEndpoints } from "@/server/openid/provider/github";

const apiBase = "https://api.github.com";
const userPath = `${apiBase}/user`;
const teamsPath = `${apiBase}/user/teams`;

const account = { id: 12_345, login: "octocat", name: "The Octocat" };

/** Requests the walk made, so the tests can check the contract and the page order. */
const seen: { url: string; authorization: string | null; accept: string | null; version: string | null }[] = [];

const server = setupServer();

beforeAll(() => {
  server.listen({ onUnhandledFrame: "error" });
});

afterEach(() => {
  server.resetHandlers();
  seen.length = 0;
});

afterAll(() => {
  server.close();
});

/** Record the request and check the headers every GitHub call must carry. */
function recordRequest(request: { url: string; headers: Headers }): URL {
  seen.push({
    url: request.url,
    authorization: request.headers.get("authorization"),
    accept: request.headers.get("accept"),
    version: request.headers.get("x-github-api-version"),
  });

  return new URL(request.url);
}

function linkTo(page: number): string {
  return `<${teamsPath}?per_page=100&page=${String(page)}>; rel="next"`;
}

describe("resolveGithubEndpoints", () => {
  it("derives the github.com issuer from RFC 9207", () => {
    expect(resolveGithubEndpoints("https://github.com")).toEqual({
      loginHost: "https://github.com",
      apiBase: "https://api.github.com",
      issuer: "https://github.com/login/oauth",
    });
  });

  it("leaves the GHES issuer unknown without a documented value", () => {
    expect(resolveGithubEndpoints("https://github.example.com/")).toEqual({
      loginHost: "https://github.example.com",
      apiBase: "https://github.example.com/api/v3",
      issuer: null,
    });
  });
});

describe("getGithubUser", () => {
  it("returns the account id and login", async () => {
    server.use(
      http.get(userPath, ({ request }) => {
        recordRequest(request);
        return HttpResponse.json(account);
      }),
    );

    await expect(getGithubUser(apiBase, "gho-token")).resolves.toEqual({ id: "12345", login: "octocat" });
    expect(seen).toEqual([
      {
        url: userPath,
        authorization: "Bearer gho-token",
        accept: "application/vnd.github+json",
        version: "2022-11-28",
      },
    ]);
  });

  it("accepts a token response as well as a bare token", async () => {
    server.use(
      http.get(userPath, ({ request }) => {
        recordRequest(request);
        return HttpResponse.json(account);
      }),
    );

    await expect(getGithubUser(apiBase, { accessToken: "gho-token", subject: "ignored" })).resolves.toEqual({
      id: "12345",
      login: "octocat",
    });
  });

  it("reports a rejected token with its status", async () => {
    server.use(http.get(userPath, () => new HttpResponse(null, { status: 401 })));

    await expect(getGithubUser(apiBase, "gho-token")).rejects.toThrow(/status 401/);
  });

  it("rejects a body without a login", async () => {
    server.use(http.get(userPath, () => HttpResponse.json({ id: 12_345 })));

    await expect(getGithubUser(apiBase, "gho-token")).rejects.toThrow(ERRORS.GITHUB_USER_FAILED);
  });

  it("rejects a body that is not an object", async () => {
    server.use(http.get(userPath, () => HttpResponse.json([])));

    await expect(getGithubUser(apiBase, "gho-token")).rejects.toThrow(ERRORS.GITHUB_USER_FAILED);
  });
});

describe("getGithubTeams", () => {
  it("reads one page and names each team by its organization and slug", async () => {
    server.use(
      http.get(teamsPath, ({ request }) => {
        recordRequest(request);
        return HttpResponse.json([
          { slug: "front-end", name: "Front End", organization: { login: "acme" } },
          { slug: "backend", name: "Back End", organization: { login: "other" } },
        ]);
      }),
    );

    await expect(getGithubTeams(apiBase, "gho-token")).resolves.toEqual(["acme/front-end", "other/backend"]);
    expect(seen).toEqual([
      {
        url: `${teamsPath}?per_page=100&page=1`,
        authorization: "Bearer gho-token",
        accept: "application/vnd.github+json",
        version: "2022-11-28",
      },
    ]);
  });

  it("keeps teams that share a slug in different organizations apart", async () => {
    server.use(
      http.get(teamsPath, () =>
        HttpResponse.json([
          { slug: "front-end", organization: { login: "acme" } },
          { slug: "front-end", organization: { login: "other" } },
        ]),
      ),
    );

    await expect(getGithubTeams(apiBase, "gho-token")).resolves.toEqual(["acme/front-end", "other/front-end"]);
  });

  it("follows the Link header across pages", async () => {
    server.use(
      http.get(teamsPath, ({ request }) => {
        const url = recordRequest(request);

        if (url.searchParams.get("page") === "2") {
          return HttpResponse.json([{ slug: "backend", organization: { login: "acme" } }]);
        }

        return HttpResponse.json([{ slug: "front-end", organization: { login: "acme" } }], {
          headers: { link: linkTo(2) },
        });
      }),
    );

    await expect(getGithubTeams(apiBase, "gho-token")).resolves.toEqual(["acme/front-end", "acme/backend"]);
    expect(seen.map((request) => request.url)).toEqual([
      `${teamsPath}?per_page=100&page=1`,
      `${teamsPath}?per_page=100&page=2`,
    ]);
  });

  it("follows a next relation that is not the first entry", async () => {
    server.use(
      http.get(teamsPath, ({ request }) => {
        const url = recordRequest(request);

        if (url.searchParams.get("page") === "2") {
          return HttpResponse.json([{ slug: "backend", organization: { login: "acme" } }]);
        }

        return HttpResponse.json([{ slug: "front-end", organization: { login: "acme" } }], {
          headers: { link: `<${teamsPath}?page=1>; rel="prev", ${linkTo(2)}` },
        });
      }),
    );

    await expect(getGithubTeams(apiBase, "gho-token")).resolves.toEqual(["acme/front-end", "acme/backend"]);
  });

  it("returns an empty list when the user has no teams", async () => {
    server.use(http.get(teamsPath, () => HttpResponse.json([])));

    await expect(getGithubTeams(apiBase, "gho-token")).resolves.toEqual([]);
  });

  it("explains a refused teams read instead of a bare status", async () => {
    server.use(http.get(teamsPath, () => new HttpResponse(null, { status: 403 })));

    await expect(getGithubTeams(apiBase, "gho-token")).rejects.toThrow(ERRORS.GITHUB_TEAMS_FORBIDDEN);
  });

  it("rejects a bad next link instead of caching a partial list", async () => {
    server.use(
      http.get(teamsPath, ({ request }) => {
        recordRequest(request);
        return HttpResponse.json([{ slug: "front-end", organization: { login: "acme" } }], {
          headers: { link: `<${teamsPath}?page=>; rel="next"` },
        });
      }),
    );

    await expect(getGithubTeams(apiBase, "gho-token")).rejects.toThrow(/unexpected response/);
    expect(seen).toHaveLength(1);
  });

  it("rejects a next link on another origin without following it", async () => {
    server.use(
      http.get(teamsPath, ({ request }) => {
        recordRequest(request);
        return HttpResponse.json([{ slug: "front-end", organization: { login: "acme" } }], {
          headers: { link: `<https://evil.example.com/user/teams?page=2>; rel="next"` },
        });
      }),
    );

    await expect(getGithubTeams(apiBase, "gho-token")).rejects.toThrow(/unexpected response/);
    expect(seen).toHaveLength(1);
  });

  it("rejects a team without an organization", async () => {
    server.use(http.get(teamsPath, () => HttpResponse.json([{ slug: "front-end" }])));

    await expect(getGithubTeams(apiBase, "gho-token")).rejects.toThrow(/unexpected response/);
  });
});
