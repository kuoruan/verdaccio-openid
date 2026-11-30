import { sleep } from "@/timers";
import { isNonEmptyString, parseUrl } from "@/utils";

/** Extra tries on 429/502. */
const PAGE_FETCH_RETRIES = 3;

/** A page the provider refused, carrying the status so a caller can explain it. */
export class PageFetchError extends Error {
  constructor(readonly status: number) {
    super(`request failed with status ${String(status)}`);
  }
}

/** What a `rel="next"` link says: absent is `end`, present but unusable is `bad`. */
export type NextLink = { kind: "end" } | { kind: "bad" } | { kind: "page"; page: number };

/**
 * Fetch one page, retrying 429/502 with an abortable 1s/2s/4s backoff.
 *
 * The page walk only sends bodyless GETs, so every attempt is retryable.
 * Any other failure — or the last retry — throws after releasing the
 * failed body.
 *
 * @param url the page URL, rebuilt from the trusted template
 * @param accessToken the provider token
 * @param signal the walk deadline, checked before every attempt
 * @param customFetch the fetch to use, already bound to the proxy transport
 * @param headers extra request headers, such as the API version a provider expects
 * @returns the first successful response
 */
export async function fetchPage(
  url: URL,
  accessToken: string,
  signal: AbortSignal,
  customFetch: typeof fetch,
  headers: Record<string, string> = {},
): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    const requestHeaders = new Headers(headers);
    // The token is set last so a caller-supplied header cannot silently
    // replace it under another case.
    requestHeaders.set("authorization", `Bearer ${accessToken}`);
    const response = await customFetch(url, {
      headers: requestHeaders,
      redirect: "manual",
      signal,
    });

    if (response.ok) return response;

    await response.body?.cancel().catch(() => {});

    if ((response.status !== 429 && response.status !== 502) || attempt >= PAGE_FETCH_RETRIES) {
      throw new PageFetchError(response.status);
    }

    await sleep(1_000 * 2 ** attempt, signal);
  }
}

/**
 * What `walkPages` needs: the trusted template and the per-provider details.
 *
 * The walk owns the template rebuild, the page increment, the retry (via
 * `fetchPage`) and the no-partial-result rule; the adapter owns the fixed
 * query params, the page decode and the error translation.
 */
export interface WalkOptions<T> {
  /** The URL template the walk rebuilds every page from. */
  template: string;
  /** Fixed query params; `page` is set by the walk. */
  params: Record<string, string>;
  accessToken: string;
  signal: AbortSignal;
  customFetch: typeof fetch;
  headers?: Record<string, string>;
  /** Decode one page; throw when the body cannot be trusted. */
  decode: (response: Response) => Promise<T[]>;
  /** Translate a fetch failure before it leaves the walk. */
  mapError?: (error: unknown) => unknown;
  /** The message for a bad link or a page number that does not move forward. */
  unexpected: string;
}

/**
 * Walk every page from the trusted template into one list.
 *
 * Only a strictly increasing page number is followed; a bad link rejects
 * the whole result instead of caching a partial list.
 *
 * @param options the template and the per-provider details
 * @returns every decoded item across all pages
 */
export async function walkPages<T>(options: WalkOptions<T>): Promise<T[]> {
  const { template, params, accessToken, signal, customFetch, headers, decode, mapError, unexpected } = options;
  const base = parseUrl(template);

  if (!base) throw new Error(unexpected);

  for (const [key, value] of Object.entries(params)) {
    base.searchParams.set(key, value);
  }

  const items: T[] = [];
  // The first request is the logical page 1; a next link must move forward.
  let page = 1;

  for (;;) {
    // Rebuilt from the trusted template every page so a hostile link cannot
    // redirect the bearer token; the link only carries the page number.
    const url = new URL(base.href);
    url.searchParams.set("page", String(page));

    let response: Response;
    try {
      response = await fetchPage(url, accessToken, signal, customFetch, headers);
    } catch (error) {
      throw mapError ? mapError(error) : error;
    }

    items.push(...(await decode(response)));

    const link = parseNextLink(response, base);

    if (link.kind === "end") return items;
    if (link.kind === "bad" || link.page <= page) throw new Error(unexpected);

    page = link.page;
  }
}

/**
 * Parse the `rel="next"` link into a same-instance, same-path page number.
 *
 * Only the absence of a `rel="next"` entry is a normal end; a link that
 * is present but unusable (unparseable URL, another instance or path, no
 * page number) is reported so the caller can reject it instead of caching
 * a partial list.
 *
 * @param response the page the link came from
 * @param base the parsed URL template the walk rebuilds every page from
 * @returns what the link says about the next page
 */
export function parseNextLink(response: Response, base: URL): NextLink {
  // Providers may list relations in any order — GitLab puts next first, GitHub
  // does not promise an order — so every entry is scanned before deciding.
  const link = response.headers.get("link") ?? "";
  const entries = /<([^<>]*)>\s*;\s*rel\s*=\s*(?:"([^"]*)"|([^;,\s]*))/gi;

  for (let match = entries.exec(link); match; match = entries.exec(link)) {
    const rel = match[2] ?? match[3];

    if (rel?.toLowerCase() === "next") return pageOf(match[1].trim(), base);
  }

  return { kind: "end" };
}

/**
 * Check that a next target stays on the page template and moves forward.
 *
 * @param target the link target, already trimmed
 * @param base the URL template the walk rebuilds every page from
 * @returns the page number, or why the link cannot be trusted
 */
function pageOf(target: string, base: URL): NextLink {
  if (!isNonEmptyString(target)) return { kind: "bad" };

  const next = parseUrl(target);

  if (!next) return { kind: "bad" };

  const rawPage = next.searchParams.get("page");
  const page = isNonEmptyString(rawPage) ? Number(rawPage) : Number.NaN;

  if (next.origin !== base.origin || next.pathname !== base.pathname || !Number.isSafeInteger(page)) {
    return { kind: "bad" };
  }

  return { kind: "page", page };
}
