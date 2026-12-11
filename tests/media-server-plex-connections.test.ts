import assert from "node:assert/strict";
import test from "node:test";
import { orderPlexConnections } from "../src/lib/media-server/plex-connections.ts";

const connections = [
  { uri: "https://192-168-100-10.hash.plex.direct:32400", local: true, relay: false },
  { uri: "https://relay.plex.direct:8443", local: false, relay: true },
  { uri: "https://84-1-2-3.hash.plex.direct:32400", local: false, relay: false },
];

test("a shared server tries its public address, then the relay, then the owner's LAN", () => {
  assert.deepEqual(orderPlexConnections(connections, false), [
    "https://84-1-2-3.hash.plex.direct:32400",
    "https://relay.plex.direct:8443",
    "https://192-168-100-10.hash.plex.direct:32400",
  ]);
});

test("an owned server tries the local address first and the relay last", () => {
  assert.deepEqual(orderPlexConnections(connections, true), [
    "https://192-168-100-10.hash.plex.direct:32400",
    "https://84-1-2-3.hash.plex.direct:32400",
    "https://relay.plex.direct:8443",
  ]);
});

test("addresses without a uri are built from protocol, address and port, without duplicates", () => {
  assert.deepEqual(
    orderPlexConnections(
      [
        { address: "10.0.0.5", port: 32400, local: false },
        { address: "10.0.0.5", port: 32400, protocol: "http", local: false },
        { address: "", port: 32400 },
      ],
      true,
    ),
    ["http://10.0.0.5:32400"],
  );
});
