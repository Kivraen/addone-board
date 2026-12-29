/** What a widget asks: its key, the boards it shows and, from iOS 26 on, Apple's address for it. Null: not a question. */
export function readQuestion(body: string): { boards: string[]; key: string; token: string | null } | null {
  if (body.length > 4_000) return null;
  try {
    const { boards, key, token } = JSON.parse(body) ?? {};
    if (typeof key !== "string" || !/^[0-9a-f]{64}$/.test(key) || !Array.isArray(boards)) return null;
    return {
      boards: boards.filter((id) => typeof id === "string").slice(0, 20),
      key,
      token: typeof token === "string" && /^[0-9a-f]{32,200}$/.test(token) ? token : null,
    };
  } catch {
    return null;
  }
}
