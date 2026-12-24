export type VendorDeletion = { email: string | null; id: string; updated_at: string };

type DeletionStore = {
  /** True when this run may take the row; false when another run was faster. */
  claim: (row: VendorDeletion) => Promise<boolean>;
  listDue: () => Promise<VendorDeletion[]>;
  markDeleted: (id: string) => Promise<void>;
  markFailed: (id: string, error: string) => Promise<void>;
};

/** Every address gets its try. One that fails is behind the others next time, because the list starts with the longest untried. */
export async function purgeVendorContacts(
  store: DeletionStore,
  mayTouch: (email: string) => boolean,
  deleteContact: (email: string) => Promise<void>,
) {
  const results: { blocked?: true; deleted?: true; queueId: string; reason?: string }[] = [];
  let failed = 0;
  for (const row of await store.listDue()) {
    const email = row.email?.trim().toLowerCase() ?? "";
    if (!mayTouch(email)) {
      results.push({ blocked: true, queueId: row.id, reason: "test_only_guard" });
      continue;
    }
    try {
      if (!(await store.claim(row))) continue;
      await deleteContact(email);
      await store.markDeleted(row.id);
      results.push({ deleted: true, queueId: row.id });
    } catch (error) {
      failed += 1;
      await store.markFailed(row.id, error instanceof Error ? error.message : String(error)).catch(() => {});
    }
  }
  if (failed > 0) {
    throw new Error(`${failed} contacts were not deleted; ${results.filter((result) => result.deleted).length} were.`);
  }
  return results;
}
