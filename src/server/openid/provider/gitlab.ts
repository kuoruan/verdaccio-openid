import type { OpenIDToken } from "@/server/plugin/AuthProvider";
import { isNonEmptyString, isObject, stripTrailingSlashes } from "@/utils";

import { walkPages } from "./paging";

const GITLAB_GROUPS_TIMEOUT_MS = 300_000; // one deadline shared by the whole page walk
const GITLAB_GROUPS_PER_PAGE = 100;

/** Rejects a page whose body or page link cannot be trusted. */
const UNEXPECTED_RESPONSE = "GitLab groups request returned an unexpected response";

/** Read the page body; anything that is not an array of groups rejects the page. */
async function readGroupPaths(response: Response): Promise<string[]> {
  const entries: unknown = await response.json();

  if (!Array.isArray(entries)) {
    throw new Error(UNEXPECTED_RESPONSE);
  }

  return entries.map((entry) => {
    if (!isObject(entry) || !isNonEmptyString(entry.full_path)) {
      throw new Error(UNEXPECTED_RESPONSE);
    }

    return entry.full_path;
  });
}

/**
 * Read the groups of the user from the GitLab API.
 *
 * Returns the full path of each group, not its name: a name is neither unique
 * nor reserved, so anyone who may create a group could name it like a group
 * they do not belong to and match `authorized-groups` with it. The full path
 * is unique across GitLab (`parent/child`, or just `group` at the top level).
 *
 * @param providerHost the GitLab instance; a trailing slash is ignored
 * @param token the provider token
 * @param customFetch the fetch to use, already bound to the proxy transport
 * @returns the full paths of the groups the user is in
 */
export async function getGitlabGroups(
  providerHost: string,
  token: OpenIDToken,
  customFetch: typeof fetch = fetch,
): Promise<string[]> {
  const accessToken = typeof token === "string" ? token : token.accessToken;
  // One deadline for the whole walk instead of one per page.
  const signal = AbortSignal.timeout(GITLAB_GROUPS_TIMEOUT_MS);

  // GitLab defaults `all_available` to false for users but to true for
  // administrators, which would let an administrator token match every group
  // on the instance. Pass it so the list is always the groups the user is in.
  // https://docs.gitlab.com/api/groups/#list-groups
  return walkPages({
    template: `${stripTrailingSlashes(providerHost)}/api/v4/groups`,
    params: { all_available: "false", per_page: String(GITLAB_GROUPS_PER_PAGE) },
    accessToken,
    signal,
    customFetch,
    decode: readGroupPaths,
    unexpected: UNEXPECTED_RESPONSE,
  });
}
