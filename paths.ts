/**
 * The paths the page may read through the module (`api/get`). The page names
 * a path under `/api/v1/`; only these get through, and anything that could
 * climb out of it, address another host or hide a slash is refused before a
 * request is made: `products`, `products?…`, `product/<one segment>`,
 * `queue?…`, `match/<digits>`, `thread/<digits>` and `page`. (The one write,
 * POST `act`, has no path to choose.)
 */

const QUERY = "[A-Za-z0-9_.~%=&+,:\\-]*";
const ALLOWED = [
  new RegExp(`^products(\\?${QUERY})?$`),
  /^product\/[A-Za-z0-9_.~%-]+$/,
  new RegExp(`^queue\\?${QUERY}$`),
  /^match\/\d{1,15}$/,
  /^thread\/\d{1,15}$/,
  /^page$/,
];

/** The path as it may be requested, or null when the page may not read it. */
export function allowedGet(path: unknown): string | null {
  if (typeof path !== "string" || path.length === 0 || path.length > 600) return null;
  if (/[^\x21-\x7e]/.test(path)) return null;
  if (path.includes("..") || path.includes("//") || path.includes("\\") || path.includes("#")) {
    return null;
  }
  if (/%(2f|5c|2e)/i.test(path)) return null;
  return ALLOWED.some((each) => each.test(path)) ? path : null;
}
