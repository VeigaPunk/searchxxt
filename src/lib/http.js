// The one place this extension turns a `fetch` failure into a user-facing error,
// and the one place that refuses to follow a redirect (a redirect to another host
// would carry the API key with it), as the app does.

import { SearchError, isAbort } from "./contract.js";

/**
 * Runs one provider request.
 *
 * @param {typeof fetch} fetchImpl
 * @param {string} url
 * @param {RequestInit} init
 * @param {string} label provider label used in messages, e.g. "Exa"
 * @returns {Promise<Response>} the response, whatever its status
 * @throws {SearchError} kind `network` when the host is unreachable or redirects
 */
export async function providerFetch(fetchImpl, url, init, label) {
  let response;
  try {
    response = await fetchImpl(url, { ...init, redirect: "manual", cache: "no-store" });
  } catch (error) {
    if (isAbort(error)) throw error;
    throw new SearchError("network", `Could not reach ${label}. Check your connection and try again.`);
  }
  // `redirect: "manual"` answers a redirect with an opaque response (status 0).
  if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
    throw new SearchError("network", `${label} redirected the request. Try again later.`);
  }
  return response;
}

/** Parses a JSON body, or null when it is not a JSON object. Never throws. */
export async function readJsonObject(response) {
  let text;
  try {
    text = await response.text();
  } catch {
    return null;
  }
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/** Body text of a failed response, for an error message; empty when unreadable. */
export async function readErrorText(response) {
  try {
    return (await response.text()).slice(0, 2000);
  } catch {
    return "";
  }
}
