export type PlexConnection = {
  uri?: string;
  local?: boolean;
  relay?: boolean;
  protocol?: string;
  address?: string;
  port?: number;
};

/**
 * A server's addresses, best first. A shared server's local addresses are on its
 * owner's network, so they come after its public and relay addresses.
 */
export function orderPlexConnections(
  connections: readonly PlexConnection[],
  owned: boolean,
): string[] {
  const rank = (c: PlexConnection) => (c.relay ? 2 : c.local ? (owned ? 0 : 3) : 1);
  const ordered = [...connections].sort((a, b) => rank(a) - rank(b));
  const origins: string[] = [];
  for (const c of ordered) {
    const origin =
      c.uri ?? (c.address && c.port ? `${c.protocol ?? "http"}://${c.address}:${c.port}` : "");
    if (origin && !origins.includes(origin)) origins.push(origin);
  }
  return origins;
}
