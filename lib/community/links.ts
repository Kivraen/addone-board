// Person links. A link names a handle and nothing else: no board id, no
// share code. Opening one goes to the person page, which asks the database
// what the viewer may see.
//
//   addone://community/u/<handle>              app scheme (also addone-beta://)
//   https://<host>/community/u/<handle>        web path
//   @handle, handle                            typed or pasted into search
//
// Older links with a query (?board=...) still open the person; the query is ignored.

export const COMMUNITY_PERSON_PATH = "/community/u";
export const DEFAULT_WEB_ORIGIN = "https://app.justadd.one";

const HANDLE_RE = /^[a-z0-9_]{3,20}$/;

export interface CommunityLink {
  kind: "person";
  handle: string;
}

function cleanHandle(value: string | undefined | null) {
  if (!value) return null;
  let decoded = value;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return null;
  }
  const handle = decoded.trim().replace(/^@/, "").toLowerCase();
  return HANDLE_RE.test(handle) ? handle : null;
}

/**
 * Reads a person link, a bare path, or a typed handle. Returns null
 * for anything else (share codes, other paths, other apps' links).
 */
export function parseCommunityLink(input: string): CommunityLink | null {
  const value = input.trim();
  if (!value) return null;

  // A typed handle, with or without "@".
  if (/^@?[A-Za-z0-9_]{3,20}$/.test(value)) {
    const handle = cleanHandle(value);
    return handle ? { kind: "person", handle } : null;
  }

  let path = "";
  const schemeMatch = value.match(/^(addone(?:-beta)?):\/\/(.*)$/i);
  if (schemeMatch) {
    // addone://community/u/x: "community" is the URL host; the path follows.
    const rest = schemeMatch[2];
    path = `/${rest.split("?")[0].replace(/^\/+/, "")}`;
  } else if (/^https?:\/\//i.test(value)) {
    const withoutOrigin = value.replace(/^https?:\/\/[^/?#]+/i, "");
    path = withoutOrigin.split("?")[0] || "/";
  } else if (value.startsWith("/")) {
    path = value.split("?")[0];
  } else {
    return null;
  }

  path = path.split("#")[0].replace(/\/+$/, "");
  const match = path.match(/^\/(?:community\/)?u\/([^/]+)$/i);
  if (!match) return null;

  const handle = cleanHandle(match[1]);
  if (!handle) return null;

  return { kind: "person", handle };
}

/** The in-app route for a person. `boardId`: the board that is in front when their page opens. */
export function personRoute(handle: string, boardId?: string | null) {
  return `${COMMUNITY_PERSON_PATH}/${encodeURIComponent(handle.toLowerCase())}${boardId ? `?board=${encodeURIComponent(boardId)}` : ""}`;
}

/** A link to share: the web path, which the app also opens. */
export function personShareLink(handle: string, options?: { origin?: string | null }) {
  const origin = (options?.origin || DEFAULT_WEB_ORIGIN).replace(/\/+$/, "");
  return `${origin}${personRoute(handle)}`;
}

/** The app-scheme form of a person link. */
export function personAppLink(handle: string, options?: { scheme?: string }) {
  const scheme = options?.scheme ?? "addone";
  return `${scheme}:/${personRoute(handle)}`;
}
