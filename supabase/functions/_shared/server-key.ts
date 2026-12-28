type ReadEnv = (name: string) => string | undefined;

/**
 * The key this function reaches the database with. The platform sets both kinds:
 * SUPABASE_SERVICE_ROLE_KEY (the old one, one string) and SUPABASE_SECRET_KEYS (JSON, key by name).
 * The old one is used until the secret ADDONE_SUPABASE_KEYS is "new". From then on it is never used:
 * without a new key named "default" the answer is empty and the function fails, so nobody
 * believes the change is done while the old key still works.
 */
export function serverKey(readEnv: ReadEnv) {
  const old = readEnv("SUPABASE_SERVICE_ROLE_KEY")?.trim() ?? "";
  if (old && readEnv("ADDONE_SUPABASE_KEYS")?.trim() !== "new") {
    return old;
  }
  try {
    const key = JSON.parse(readEnv("SUPABASE_SECRET_KEYS") ?? "{}")?.default;
    return typeof key === "string" ? key.trim() : "";
  } catch {
    return "";
  }
}
