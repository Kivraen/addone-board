type Of = { userId: string };

/** Nudges or cheers, without those from and to a person who was just blocked. */
export function withoutPerson<T extends { open?: Of[]; received: Of[]; sent: Of[] }>(list: T, userId: string): T {
  const others = (of: Of) => of.userId !== userId;
  return { ...list, received: list.received.filter(others), sent: list.sent.filter(others), ...(list.open ? { open: list.open.filter(others) } : null) };
}
