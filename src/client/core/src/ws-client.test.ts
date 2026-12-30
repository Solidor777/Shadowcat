import { describe, it, expect, vi } from "vitest";
import { WsClient, NotConnectedError, RequestTimeoutError, PathfindError, SessionPausedError, UndoError } from "./ws-client";
import { TabToolImage } from "./tab-tools";
import type { MoveStream, WsClientHandlers } from "./ws-client";
import { MockServer } from "./mock-server";
import { DocumentStore } from "./store";
import type { ClientMsg, ServerMsg, WireOperation } from "./wire";
import type { Connect } from "./transport";
import { randomUuid } from "./uuid";

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const noop = { onCommand: () => {} };

async function waitFor(pred: () => boolean, tries = 100): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (pred()) return;
    await flush();
  }
  throw new Error("waitFor timed out");
}

function createOp(id: string): WireOperation {
  return {
    op: "create",
    doc: {
      id,
      scope: { kind: "world", world_id: "test-world" },
      doc_type: "actor",
      schema_version: 1,
      name: null,
      source: null,
      owner: null,
      permissions: {
        default: "none",
        users: {},
        property_overrides: {},
        capabilities: { by_role: {}, by_user: {} },
        gm_role: null,
      },
      embedded: {},
      parent_id: null,
      system: {},
      created_at: 0,
      updated_at: 0,
    },
  };
}

function intent(n: number, ops: WireOperation[]): ClientMsg {
  return { type: "intent", intent_id: `i${n}`, ops };
}

/** A minimal well-formed Welcome frame for tests that only need it to parse. */
function welcomeFrame(): ServerMsg {
  return {
    type: "welcome",
    world: "w",
    current_seq: 0,
    server_time: 0,
    server_version: "0.0.0-test",
    keeps_deleted_files: true,
    world_default_grants: { by_role: {}, by_user: {} },
    user_role: "player",
    capability_requirements: [],
    contract_declarations: [],
    schema_declarations: [],
    online_users: [],
    agent_users: [],
    role_capabilities: { all: [], by_type: {} },
  };
}

describe("WsClient", () => {
  it("syncs existing events on join", async () => {
    const server = new MockServer();
    const pub = new WsClient({
      world: "w1",
      connect: server.connector("u1"),
      handlers: noop,
    });
    await pub.start();
    await flush();
    pub.send(intent(1, [createOp("d1")]));
    pub.send(intent(2, [createOp("d2")]));
    await flush();

    const store = new DocumentStore();
    const sub = new WsClient({
      world: "w1",
      connect: server.connector("u2"),
      handlers: { onCommand: (c) => store.applyCommand(c) },
    });
    await sub.start();
    await waitFor(() => sub.appliedSeq === 2);

    expect(store.get("d1")).toBeDefined();
    expect(store.get("d2")).toBeDefined();
  });

  it("dispatches asset_changed frames to onAssetChanged", async () => {
    const seen: Array<{ uuid: string; op: string; version: number }> = [];
    // A bare transport whose handlers we capture, so the test can push an
    // arbitrary out-of-band server frame.
    let push!: (frame: ServerMsg) => void;
    const connect: Connect = (handlers) => {
      push = (frame) => handlers.onMessage(JSON.stringify(frame));
      return Promise.resolve({ send: () => {}, close: () => {} });
    };
    const client = new WsClient({
      world: "w1",
      connect,
      handlers: { onCommand: () => {}, onAssetChanged: (m) => seen.push(m) },
    });
    await client.start();
    push({ type: "asset_changed", uuid: "a1", op: "replaced", version: 3 });
    await flush();
    expect(seen).toEqual([{ uuid: "a1", op: "replaced", version: 3 }]);
  });

  it("passes an event's intent id to onCommand", async () => {
    const seen: Array<string | null> = [];
    let push!: (frame: ServerMsg) => void;
    const connect: Connect = (handlers) => {
      push = (frame) => handlers.onMessage(JSON.stringify(frame));
      return Promise.resolve({ send: () => {}, close: () => {} });
    };
    const client = new WsClient({
      world: "w1",
      connect,
      handlers: { onCommand: (_c, intentId) => seen.push(intentId) },
    });
    await client.start();
    const command = (seq: number) => ({ seq, world_id: "w1", author: "u1", ts: 0, ops: [] });
    push({ type: "event", command: command(1), intent_id: "i9" });
    push({ type: "event", command: command(2), intent_id: null });
    await flush();
    expect(seen).toEqual(["i9", null]);
  });

  it("onDisconnected fires when the live transport closes and not for a replaced one", async () => {
    const opened: Array<{ onClose: () => void }> = [];
    const connect: Connect = (handlers) => {
      opened.push(handlers);
      return Promise.resolve({ send: () => {}, close: () => {} });
    };
    const onDisconnected = vi.fn();
    const client = new WsClient({
      world: "w1",
      connect,
      handlers: { onCommand: () => {}, onDisconnected },
      sleep: () => Promise.resolve(),
    });
    await client.start();
    opened[0].onClose();
    expect(onDisconnected).toHaveBeenCalledTimes(1);

    await waitFor(() => opened.length === 2);
    opened[0].onClose(); // the replaced transport's late close
    expect(onDisconnected).toHaveBeenCalledTimes(1);
    opened[1].onClose();
    expect(onDisconnected).toHaveBeenCalledTimes(2);
    client.stop();
  });

  it("onReplayGap fires when the replay starts above the watermark and not when it starts at it", async () => {
    let push!: (frame: ServerMsg) => void;
    const connect: Connect = (handlers) => {
      push = (frame) => handlers.onMessage(JSON.stringify(frame));
      return Promise.resolve({ send: () => {}, close: () => {} });
    };
    const onReplayGap = vi.fn();
    const client = new WsClient({ world: "w1", connect, handlers: { onCommand: () => {}, onReplayGap } });
    await client.start();
    push({ type: "resync_begin", from_seq: 1 });
    expect(onReplayGap).not.toHaveBeenCalled();
    push({ type: "resync_begin", from_seq: 5 });
    expect(onReplayGap).toHaveBeenCalledTimes(1);
    client.stop();
  });

  it("evicted frame stops the client (no reconnect) and fires onEvicted", async () => {
    let push!: (frame: ServerMsg) => void;
    let opens = 0;
    const connect: Connect = (handlers) => {
      opens += 1;
      push = (frame) => handlers.onMessage(JSON.stringify(frame));
      return Promise.resolve({ send: () => {}, close: () => {} });
    };
    const reasons: Array<string | undefined> = [];
    const client = new WsClient({
      world: "w1",
      connect,
      handlers: { onCommand: () => {}, onEvicted: (reason) => reasons.push(reason) },
    });
    await client.start();
    push({ type: "evicted", user: "u1", reason: "removed" });
    await flush();
    expect(reasons).toEqual(["removed"]);
    expect(client.running).toBe(false);
    await flush();
    expect(opens).toBe(1); // no reconnect attempt followed
  });

  it("applies live events in order", async () => {
    const server = new MockServer();
    const store = new DocumentStore();
    const sub = new WsClient({
      world: "w1",
      connect: server.connector("u2"),
      handlers: { onCommand: (c) => store.applyCommand(c) },
    });
    await sub.start();
    await flush();

    const pub = new WsClient({
      world: "w1",
      connect: server.connector("u1"),
      handlers: noop,
    });
    await pub.start();
    pub.send(intent(1, [createOp("d1")]));
    await waitFor(() => sub.appliedSeq === 1);

    expect(store.get("d1")).toBeDefined();
  });

  it("drops duplicate replayed events", async () => {
    const server = new MockServer();
    let applied = 0;
    const store = new DocumentStore();
    const sub = new WsClient({
      world: "w1",
      connect: server.connector("u2"),
      handlers: {
        onCommand: (c) => {
          applied++;
          store.applyCommand(c);
        },
      },
    });
    await sub.start();
    await flush();
    const pub = new WsClient({
      world: "w1",
      connect: server.connector("u1"),
      handlers: noop,
    });
    await pub.start();
    await flush();
    pub.send(intent(1, [createOp("d1")]));
    await waitFor(() => applied === 1);

    // Re-request a range we already have; the sequence guard drops it.
    sub.send({ type: "resync_request", from_seq: 1 });
    await flush();
    await flush();
    expect(applied).toBe(1);
    expect(sub.appliedSeq).toBe(1);
  });

  it("stop() during a pending connect discards the resolved transport instead of adopting it", async () => {
    let resolveConnect!: (t: { send: () => void; close: () => void }) => void;
    let onCloseHandler!: () => void;
    let closed = false;
    const connect: Connect = (handlers) => {
      onCloseHandler = handlers.onClose;
      return new Promise((resolve) => {
        resolveConnect = resolve;
      });
    };
    const delays: number[] = [];
    const client = new WsClient({
      world: "w1",
      connect,
      handlers: noop,
      sleep: (ms) => {
        delays.push(ms);
        return Promise.resolve();
      },
    });
    const startPromise = client.start();
    client.stop();
    resolveConnect({
      send: () => {},
      close: () => {
        closed = true;
        onCloseHandler();
      },
    });
    await startPromise;
    expect(closed).toBe(true);
    expect(client.connected).toBe(false);
    // close() invoked the real onClose handler, running handleClose() end-to-end — but running_
    // is false, so handleClose()'s own `if (this.running_) this.scheduleReconnect()` guard must
    // skip scheduling a reconnect. An empty `delays` array proves that guard held, not just that
    // the two flags above happened to be set correctly.
    expect(delays).toHaveLength(0);
  });

  it("reconnects and catches up after a dropped connection", async () => {
    const server = new MockServer();
    const store = new DocumentStore();
    const sub = new WsClient({
      world: "w1",
      connect: server.connector("u2"),
      handlers: { onCommand: (c) => store.applyCommand(c) },
      sleep: () => Promise.resolve(),
    });
    await sub.start();
    await flush();
    const pub = new WsClient({
      world: "w1",
      connect: server.connector("u1"),
      handlers: noop,
    });
    await pub.start();
    await flush();
    pub.send(intent(1, [createOp("d1")]));
    await waitFor(() => sub.appliedSeq === 1);

    server.drop("u2");
    // Publish while the subscriber is down; it catches up via resync on
    // reconnect (immediate backoff) regardless of timing.
    pub.send(intent(2, [createOp("d2")]));
    await waitFor(() => sub.appliedSeq === 2);
    expect(store.get("d2")).toBeDefined();
  });

  it("a connection that never receives Welcome is closed and reconnected after welcomeTimeoutMs", async () => {
    let opens = 0;
    const closes: number[] = [];
    const connect: Connect = (h) => {
      const id = ++opens;
      return Promise.resolve({
        send: () => {},
        // A real Transport's close() fires onClose (see `webSocketConnect`); the mock
        // mirrors that so the watchdog's close() actually engages reconnect.
        close: () => {
          closes.push(id);
          h.onClose();
        },
      });
    };
    const client = new WsClient({
      world: "w1",
      connect,
      handlers: noop,
      sleep: () => Promise.resolve(),
      welcomeTimeoutMs: 5,
    });
    await client.start();
    await waitFor(() => opens === 2);
    expect(closes).toEqual([1]);
    // Without this, connection #2 (never welcomed) keeps watchdog-closing and
    // reconnecting unbounded in the vitest worker after the test completes.
    client.stop();
  });

  it("a Welcome inside the window disarms the watchdog (no spurious close)", async () => {
    let opens = 0;
    let onMessage: (d: string) => void = () => {};
    const closes: number[] = [];
    const connect: Connect = (h) => {
      const id = ++opens;
      onMessage = h.onMessage;
      return Promise.resolve({
        send: () => {},
        close: () => {
          closes.push(id);
          h.onClose();
        },
      });
    };
    const client = new WsClient({
      world: "w1",
      connect,
      handlers: noop,
      sleep: () => Promise.resolve(),
      welcomeTimeoutMs: 5,
    });
    await client.start();
    onMessage(JSON.stringify(welcomeFrame()));
    // Give the (now-disarmed) watchdog window time to elapse.
    await new Promise((r) => setTimeout(r, 30));
    expect(closes).toEqual([]);
    expect(opens).toBe(1);
  });

  it("the watchdog re-arms on reconnect and a stale timer from a superseded transport no-ops", async () => {
    let opens = 0;
    let onMessage: (d: string) => void = () => {};
    const closes: number[] = [];
    const connect: Connect = (h) => {
      const id = ++opens;
      onMessage = h.onMessage;
      return Promise.resolve({
        send: () => {},
        close: () => {
          closes.push(id);
          h.onClose();
        },
      });
    };
    const client = new WsClient({
      world: "w1",
      connect,
      handlers: noop,
      sleep: () => Promise.resolve(),
      welcomeTimeoutMs: 5,
    });
    await client.start();
    // First connection times out and reconnects.
    await waitFor(() => opens === 2);
    // Second connection welcomes immediately, before its own watchdog fires.
    onMessage(JSON.stringify(welcomeFrame()));
    // Advance well past both connections' windows.
    await new Promise((r) => setTimeout(r, 30));
    expect(closes).toEqual([1]); // only the first (superseded) transport ever closed
    expect(opens).toBe(2); // no further reconnect triggered by the stale timer
  });

  it("a stale Welcome delivered after reconnect does not disarm the successor's watchdog", async () => {
    // Pins the interleaving: connection N's Welcome is already queued as a
    // message task when the watchdog closes N; the client reconnects to
    // N+1; the stale Welcome then delivers. It must not disarm N+1's
    // watchdog — if N+1's own Welcome never arrives, N+1 must still time out
    // and reconnect (else the silent hang this task exists to close would be
    // reintroduced).
    let opens = 0;
    const onMessageByGen: Record<number, (d: string) => void> = {};
    const closes: number[] = [];
    const connect: Connect = (h) => {
      const id = ++opens;
      onMessageByGen[id] = h.onMessage;
      return Promise.resolve({
        send: () => {},
        close: () => {
          closes.push(id);
          h.onClose();
        },
      });
    };
    const client = new WsClient({
      world: "w1",
      connect,
      handlers: noop,
      sleep: () => Promise.resolve(),
      welcomeTimeoutMs: 5,
    });
    await client.start();
    // Connection 1 times out and reconnects to connection 2.
    await waitFor(() => opens === 2);
    // Connection 1's Welcome arrives late (it was in flight before its close).
    onMessageByGen[1](JSON.stringify(welcomeFrame()));
    // If the stale Welcome incorrectly disarmed connection 2's watchdog,
    // connection 2 would never time out and `opens` would stay at 2.
    await waitFor(() => opens === 3);
    expect(closes).toEqual([1, 2]);
    client.stop();
  });

  it("an opens-but-never-welcomes server backs off with growing reconnect delays, not a fixed watchdog-only cadence", async () => {
    const delays: number[] = [];
    let opens = 0;
    const connect: Connect = (h) => {
      opens += 1;
      return Promise.resolve({
        send: () => {},
        close: () => h.onClose(),
      });
    };
    const client = new WsClient({
      world: "w1",
      connect,
      handlers: noop,
      sleep: (ms) => {
        delays.push(ms);
        return Promise.resolve();
      },
      welcomeTimeoutMs: 5,
      backoffBaseMs: 10,
      backoffMaxMs: 40,
    });
    // Full jitter picks a delay in [ceiling/2, ceiling); pin it to the ceiling
    // itself so the growth assertion below is deterministic.
    const randomSpy = vi.spyOn(Math, "random").mockReturnValue(1);
    try {
      await client.start();
      await waitFor(() => opens >= 4);
    } finally {
      client.stop();
      randomSpy.mockRestore();
    }
    // Each watchdog-close reconnects at the CURRENT attempt's backoff
    // (10 -> 20 -> 40, capped at backoffMaxMs), never resetting to the base
    // delay merely because the socket opened — only a Welcome resets it.
    expect(delays.slice(0, 3)).toEqual([10, 20, 40]);
  });

  it("a welcomed connection resets the reconnect attempt counter — a later drop backs off from the base delay again", async () => {
    const delays: number[] = [];
    let opens = 0;
    const closers: Array<() => void> = [];
    const connect: Connect = (h) => {
      opens += 1;
      const close = () => h.onClose();
      closers.push(close);
      if (opens === 2) {
        // Deliver connection 2's Welcome SYNCHRONOUSLY, inside `connect`,
        // before this call even returns its promise — deterministically
        // welcomed before its own watchdog can possibly arm (armWelcomeWatchdog
        // runs only after `connect`'s promise resolves). Avoids racing a real
        // watchdog timer with a real-time `onMessage` delivery (with real
        // timers, a 5ms-class window leaves ~0ms of margin for the latter).
        h.onMessage(JSON.stringify(welcomeFrame()));
      }
      return Promise.resolve({ send: () => {}, close });
    };
    const client = new WsClient({
      world: "w1",
      connect,
      handlers: noop,
      sleep: (ms) => {
        delays.push(ms);
        return Promise.resolve();
      },
      welcomeTimeoutMs: 5,
      backoffBaseMs: 10,
      backoffMaxMs: 40,
    });
    const randomSpy = vi.spyOn(Math, "random").mockReturnValue(1);
    try {
      await client.start();
      // Connection 1 never welcomes; the watchdog closes it -> one reconnect
      // at the base delay (attempt 0). Connection 2 is welcomed synchronously
      // (above) as soon as it opens, resetting the attempt counter.
      await waitFor(() => opens === 2);
      expect(delays).toEqual([10]);
      // A later drop of the now-WELCOMED connection (not a watchdog close)
      // must back off from the base delay again, not continue growing from a
      // stale attempt count carried over from before the Welcome.
      closers[1]();
      await waitFor(() => opens === 3);
      expect(delays).toEqual([10, 10]);
    } finally {
      client.stop();
      randomSpy.mockRestore();
    }
  });

  it("a Connect delivering Welcome before its own continuation runs does not leave a permanently-doomed watchdog", async () => {
    // Pins the out-of-order-delivery contract structurally: if a Welcome is
    // processed before armWelcomeWatchdog's own call site runs (a Connect
    // that resolves handlers.onMessage in a microtask ahead of resolving its
    // returned promise), the watchdog must not arm at all — arming would
    // create a timer nothing will ever disarm, closing a healthy connection.
    let opens = 0;
    const closes: number[] = [];
    const connect: Connect = (h) => {
      const id = ++opens;
      return new Promise((resolve) => {
        queueMicrotask(() => h.onMessage(JSON.stringify(welcomeFrame())));
        queueMicrotask(() =>
          resolve({
            send: () => {},
            close: () => {
              closes.push(id);
              h.onClose();
            },
          }),
        );
      });
    };
    const client = new WsClient({
      world: "w1",
      connect,
      handlers: noop,
      sleep: () => Promise.resolve(),
      welcomeTimeoutMs: 5,
    });
    await client.start();
    // Give a (wrongly) armed watchdog's window plenty of time to elapse.
    await new Promise((r) => setTimeout(r, 30));
    expect(closes).toEqual([]);
    client.stop();
  });

  it("a stale resync_end from a superseded connection does not fire onResyncComplete on the successor", async () => {
    // Mirrors the "stale Welcome" test above but for resync_end: connection
    // 1's queued resync_end must not fire the callback once the client has
    // moved on to connection 2.
    let opens = 0;
    const onMessageByGen: Record<number, (d: string) => void> = {};
    const closes: number[] = [];
    const connect: Connect = (h) => {
      const id = ++opens;
      onMessageByGen[id] = h.onMessage;
      return Promise.resolve({
        send: () => {},
        close: () => {
          closes.push(id);
          h.onClose();
        },
      });
    };
    let resyncCompletes = 0;
    const client = new WsClient({
      world: "w1",
      connect,
      handlers: { onCommand: () => {}, onResyncComplete: () => resyncCompletes++ },
      sleep: () => Promise.resolve(),
      welcomeTimeoutMs: 5,
    });
    await client.start();
    // Connection 1 times out and reconnects to connection 2.
    await waitFor(() => opens === 2);
    expect(resyncCompletes).toBe(0);
    // Connection 1's resync_end arrives late (queued before its watchdog close).
    onMessageByGen[1](JSON.stringify({ type: "resync_end", current_seq: 5 }));
    await flush();
    expect(resyncCompletes).toBe(0);
    client.stop();
  });

  it("a throwing onCommand is surfaced, not thrown into the socket loop", async () => {
    const server = new MockServer();
    const errors: unknown[] = [];
    let seen = 0;
    const sub = new WsClient({
      world: "w1",
      connect: server.connector("u2"),
      handlers: {
        onCommand: () => {
          seen++;
          if (seen === 1) throw new Error("apply failed");
        },
        onError: (e) => errors.push(e),
      },
    });
    await sub.start();
    await flush();
    const pub = new WsClient({
      world: "w1",
      connect: server.connector("u1"),
      handlers: noop,
    });
    await pub.start();
    pub.send(intent(1, [createOp("d1")]));
    pub.send(intent(2, [createOp("d2")]));
    // First apply throws → surfaced via onError; loop survives and advances,
    // so the second command is still delivered.
    await waitFor(() => sub.appliedSeq === 2);
    expect(errors).toHaveLength(1);
    expect(seen).toBe(2);
  });

  it("computes the server time offset from Welcome", async () => {
    const server = new MockServer({ now: () => 5000 });
    const c = new WsClient({
      world: "w1",
      connect: server.connector("u1"),
      handlers: noop,
      now: () => 1000,
    });
    await c.start();
    await waitFor(() => c.serverNow() === 5000);
    expect(c.serverNow()).toBe(5000);
  });

  it("subscribeSearch sends the live search frame and resolves the first result to onUpdate", async () => {
    const sent: string[] = [];
    let onMessage: (d: string) => void = () => {};
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: (d) => sent.push(d), close: () => {} });
      },
      handlers: noop,
    });
    await client.start();
    const first: unknown[][] = [];
    const p = client.subscribeSearch("dragon", { limit: 5 }, (hits) => first.push(hits));
    const req = JSON.parse(sent.find((s) => JSON.parse(s).type === "search")!);
    expect(req).toEqual({ type: "search", request_id: req.request_id, query: "dragon", limit: 5, doc_types: [] });
    onMessage(JSON.stringify({ type: "search_result", request_id: req.request_id, hits: [] }));
    await p;
    expect(first).toEqual([[]]);
  });

  it("subscribeSearch sends the given docTypes on the wire", async () => {
    const sent: string[] = [];
    const client = new WsClient({
      world: "w1",
      connect: () => Promise.resolve({ send: (d) => sent.push(d), close: () => {} }),
      handlers: noop,
    });
    await client.start();
    void client.subscribeSearch("dragon", { limit: 5, docTypes: ["actor"] }, () => {});
    const req = JSON.parse(sent.find((s) => JSON.parse(s).type === "search")!);
    expect(req.doc_types).toEqual(["actor"]);
  });

  it("subscribeSearch rejects on a search_error frame", async () => {
    const sent: string[] = [];
    let onMessage: (d: string) => void = () => {};
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: (d) => sent.push(d), close: () => {} });
      },
      handlers: noop,
    });
    await client.start();
    const p = client.subscribeSearch("x", {}, () => {});
    const req = JSON.parse(sent.find((s) => JSON.parse(s).type === "search")!);
    onMessage(
      JSON.stringify({
        type: "search_error",
        request_id: req.request_id,
        message: "boom",
      }),
    );
    await expect(p).rejects.toThrow("boom");
  });

  it("subscribeSearch rejects on timeout", async () => {
    const client = new WsClient({
      world: "w1",
      connect: () => Promise.resolve({ send: () => {}, close: () => {} }),
      handlers: noop,
    });
    await client.start();
    await expect(client.subscribeSearch("x", { timeoutMs: 1 }, () => {})).rejects.toThrow(/timeout/i);
  });

  it("subscribeSearch fires onUpdate for initial + updates, and unsubscribe stops dispatch", async () => {
    const sent: string[] = [];
    let onMessage: (d: string) => void = () => {};
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: (d) => sent.push(d), close: () => {} });
      },
      handlers: noop,
    });
    await client.start();
    let calls = 0;
    const p = client.subscribeSearch("dragon", { limit: 5 }, () => {
      calls += 1;
    });
    const req = JSON.parse(sent.find((s) => JSON.parse(s).type === "search")!);
    expect(req.doc_types).toEqual([]); // default when docTypes is omitted
    onMessage(
      JSON.stringify({ type: "search_result", request_id: req.request_id, hits: [] }),
    );
    const handle = await p;
    expect(calls).toBe(1); // initial fired via onUpdate

    onMessage(JSON.stringify({ type: "search_update", request_id: req.request_id, hits: [] }));
    expect(calls).toBe(2);

    handle.unsubscribe();
    expect(sent.some((s) => JSON.parse(s).type === "unsubscribe")).toBe(true);
    onMessage(JSON.stringify({ type: "search_update", request_id: req.request_id, hits: [] }));
    expect(calls).toBe(2); // no further dispatch after unsubscribe
  });

  it("stop() rejects in-flight searches instead of leaving them hanging", async () => {
    const client = new WsClient({
      world: "w1",
      connect: () => Promise.resolve({ send: () => {}, close: () => {} }),
      handlers: noop,
    });
    await client.start();
    const p = client.subscribeSearch("x", { timeoutMs: 60_000 }, () => {});
    client.stop();
    await expect(p).rejects.toThrow(/stopped/i);
  });

  it("subscribeSearch rejects immediately when there is no live transport", async () => {
    const client = new WsClient({
      world: "w1",
      connect: () => Promise.resolve({ send: () => {}, close: () => {} }),
      handlers: noop,
    });
    await expect(
      client.subscribeSearch("x", { timeoutMs: 60_000 }, () => {}),
    ).rejects.toThrow(/not connected/i);
  });

  it("a throwing onUpdate is surfaced, not thrown into the socket loop", async () => {
    const sent: string[] = [];
    let onMessage: (d: string) => void = () => {};
    const errors: unknown[] = [];
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: (d) => sent.push(d), close: () => {} });
      },
      handlers: { onCommand: () => {}, onError: (e) => errors.push(e) },
    });
    await client.start();
    let calls = 0;
    const p = client.subscribeSearch("dragon", { limit: 5 }, () => {
      calls += 1;
      if (calls === 1) throw new Error("handler boom");
    });
    const req = JSON.parse(sent.find((s) => JSON.parse(s).type === "search")!);
    // Initial result fires onUpdate, which throws. The throw must not prevent the
    // subscription promise from resolving, and must be routed to onError.
    onMessage(
      JSON.stringify({ type: "search_result", request_id: req.request_id, hits: [] }),
    );
    const handle = await p;
    expect(calls).toBe(1);
    expect(errors).toHaveLength(1);
    // The subscription is still live: a later update still dispatches.
    onMessage(JSON.stringify({ type: "search_update", request_id: req.request_id, hits: [] }));
    expect(calls).toBe(2);
    handle.unsubscribe();
  });

  it("subscribeScene fires onUpdate on each scene_derived; unsubscribe stops dispatch", async () => {
    const sent: string[] = [];
    let onMessage: (d: string) => void = () => {};
    const client = new WsClient({
      world: "w1",
      connect: (h) => { onMessage = h.onMessage; return Promise.resolve({ send: (d) => sent.push(d), close: () => {} }); },
      handlers: noop,
    });
    await client.start();
    const frames: Array<{ payload: unknown; computedAtSeq: number }> = [];
    const p = client.subscribeScene("identity", (f) => frames.push(f));
    const req = JSON.parse(sent.find((s) => JSON.parse(s).type === "scene_subscribe")!);
    expect(req.channel).toBe("identity");
    onMessage(JSON.stringify({ type: "scene_derived", request_id: req.request_id, channel: "identity", computed_at_seq: 3, payload: { entity_count: 0 } }));
    const handle = await p;
    expect(frames).toEqual([{ payload: { entity_count: 0 }, computedAtSeq: 3 }]);
    onMessage(JSON.stringify({ type: "scene_derived", request_id: req.request_id, channel: "identity", computed_at_seq: 4, payload: { entity_count: 2 } }));
    expect(frames).toHaveLength(2);
    handle.unsubscribe();
    expect(sent.some((s) => JSON.parse(s).type === "scene_unsubscribe")).toBe(true);
    onMessage(JSON.stringify({ type: "scene_derived", request_id: req.request_id, channel: "identity", computed_at_seq: 5, payload: {} }));
    expect(frames).toHaveLength(2); // no dispatch after unsubscribe
  });

  it("subscribeScene sends level only when set", async () => {
    const sent: string[] = [];
    const client = new WsClient({
      world: "w1",
      connect: () => Promise.resolve({ send: (d) => sent.push(d), close: () => {} }),
      handlers: noop,
    });
    await client.start();
    client.subscribeScene("vision", () => {}, { level: "l2" });
    const withLevel = JSON.parse(sent.find((s) => JSON.parse(s).type === "scene_subscribe")!);
    expect(withLevel.level).toBe("l2");

    sent.length = 0;
    client.subscribeScene("vision", () => {});
    const withoutLevel = JSON.parse(sent.find((s) => JSON.parse(s).type === "scene_subscribe")!);
    expect(withoutLevel.level).toBeUndefined();
  });

  it("subscribeScene rejects on a scene_error frame", async () => {
    const sent: string[] = [];
    let onMessage: (d: string) => void = () => {};
    const client = new WsClient({
      world: "w1",
      connect: (h) => { onMessage = h.onMessage; return Promise.resolve({ send: (d) => sent.push(d), close: () => {} }); },
      handlers: noop,
    });
    await client.start();
    const p = client.subscribeScene("nope", () => {});
    const req = JSON.parse(sent.find((s) => JSON.parse(s).type === "scene_subscribe")!);
    onMessage(JSON.stringify({ type: "scene_error", request_id: req.request_id, message: "unknown channel" }));
    await expect(p).rejects.toThrow(/unknown channel/);
  });

  it("subscribeScene rejects immediately with no live transport", async () => {
    const client = new WsClient({ world: "w1", connect: () => Promise.resolve({ send: () => {}, close: () => {} }), handlers: noop });
    await expect(client.subscribeScene("identity", () => {}, { timeoutMs: 60_000 })).rejects.toThrow(/not connected/i);
  });

  it("pathfind resolves on path_result and rejects on path_error", async () => {
    const sent: string[] = [];
    let onMessage: (d: string) => void = () => {};
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: (d) => sent.push(d), close: () => {} });
      },
      handlers: noop,
    });
    await client.start();

    const p = client.pathfind("scene-1", [50, 50], [[250, 50]], 0.5);
    const firstIndex = sent.findIndex((s) => JSON.parse(s).type === "pathfind");
    const sentFrame = JSON.parse(sent[firstIndex]);
    expect(sentFrame.type).toBe("pathfind");
    onMessage(
      JSON.stringify({
        type: "path_result",
        request_id: sentFrame.request_id,
        path: [[50, 50], [250, 50]],
        cost: 2,
        arrested: false,
        truncated: false,
        budget_cells: 6,
      }),
    );
    await expect(p).resolves.toEqual({
      path: [[50, 50], [250, 50]],
      cost: 2,
      arrested: false,
      truncated: false,
      budgetCells: 6,
    });

    const p2 = client.pathfind("scene-1", [50, 50], [[9999, 9999]], 0.5);
    const sentFrame2 = JSON.parse(sent.find((s, i) => i > firstIndex && JSON.parse(s).type === "pathfind")!);
    onMessage(
      JSON.stringify({
        type: "path_error",
        request_id: sentFrame2.request_id,
        message: "unreachable",
        reason: "unreachable",
      }),
    );
    await expect(p2).rejects.toThrow("unreachable");
    await expect(p2).rejects.toMatchObject({ name: "PathfindError", reason: "unreachable" });
  });

  it("pathfind rejects with a typed PathfindError carrying each wire reason", async () => {
    const sent: string[] = [];
    let onMessage: (d: string) => void = () => {};
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: (d) => sent.push(d), close: () => {} });
      },
      handlers: noop,
    });
    await client.start();
    for (const reason of ["unreachable", "invalid", "exceeded"] as const) {
      const p = client.pathfind("scene-1", [0, 0], [[1, 1]], 0.5);
      const frame = JSON.parse(sent.filter((x) => JSON.parse(x).type === "pathfind").at(-1)!);
      onMessage(JSON.stringify({ type: "path_error", request_id: frame.request_id, message: "text", reason }));
      const err = await p.catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PathfindError);
      expect((err as PathfindError).reason).toBe(reason);
    }
  });

  it("pathfind rejects with RequestTimeoutError when no reply arrives, and NotConnectedError without a transport", async () => {
    const client = new WsClient({
      world: "w1",
      connect: () => Promise.resolve({ send: () => {}, close: () => {} }),
      handlers: noop,
    });
    await client.start();
    const err = await client.pathfind("scene-1", [0, 0], [[1, 1]], 0.5, undefined, { timeoutMs: 1 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RequestTimeoutError);
    expect(err).not.toBeInstanceOf(NotConnectedError);
    const idle = new WsClient({ world: "w1", connect: () => Promise.reject(new Error("no")), handlers: noop });
    await expect(idle.pathfind("scene-1", [0, 0], [[1, 1]], 0.5)).rejects.toBeInstanceOf(NotConnectedError);
  });

  it("pathfind sends the token id when given, and omits it when absent", async () => {
    const sent: string[] = [];
    const client = new WsClient({
      world: "w1",
      connect: () => Promise.resolve({ send: (d) => sent.push(d), close: () => {} }),
      handlers: noop,
    });
    await client.start();

    client.pathfind("scene-1", [0, 0], [[100, 0]], 0.4, "t1");
    const withToken = JSON.parse(sent.find((s) => JSON.parse(s).type === "pathfind")!);
    expect(withToken).toMatchObject({ type: "pathfind", footprint_radius: 0.4, token: "t1" });

    client.pathfind("scene-1", [0, 0], [[100, 0]], 0.4);
    const withoutToken = JSON.parse(sent.filter((s) => JSON.parse(s).type === "pathfind").at(-1)!);
    expect(withoutToken).not.toHaveProperty("token");
  });

  it("move_stream resolves moveRequest AND fires onMoveStream for mover", async () => {
    const sent: string[] = [];
    let onMessage: (d: string) => void = () => {};
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: (d) => sent.push(d), close: () => {} });
      },
      handlers: noop,
    });
    await client.start();

    const streams: MoveStream[] = [];
    const unsub = client.onMoveStream((s) => streams.push(s));

    const p = client.moveRequest("scene1", [{ tokenId: "tok1", path: [[0, 0], [100, 0]] }]);
    const sentFrame = JSON.parse(sent.find((s) => JSON.parse(s).type === "move_request")!);
    expect(sentFrame.type).toBe("move_request");
    expect(sentFrame.moves).toEqual([{ token_id: "tok1", path: [[0, 0], [100, 0]] }]);

    onMessage(
      JSON.stringify({
        type: "move_stream",
        request_id: sentFrame.request_id,
        token_id: "tok1",
        mover: "user1",
        scene: "scene1",
        start_server_ms: 1000,
        duration_ms: 500,
        stop: [100, 0],
        samples: [{ t_ms: 0, pos: [0, 0] }, { t_ms: 500, pos: [100, 0] }],
        mover_vision: null,
        mover_light: [
          { t_ms: 0, pos: [0, 0], bright: 200, dim: 600, color: 0xffd9a0, intensity: 1, falloff: "linear" as const, angle: 90, rotation: 45, polygons: [[[-600, -600], [600, -600], [600, 600]]] },
          { t_ms: 500, pos: [100, 0], bright: 200, dim: 600, color: 0xffd9a0, intensity: 1, falloff: "linear" as const, angle: 90, rotation: 45, polygons: [[[-500, -600], [700, -600], [700, 600]]] },
        ],
        cost: 2,
        truncated: true,
      }),
    );

    // Promise resolves with camelCase-mapped MoveStream.
    const { streams: [result], refused } = await p;
    expect(refused).toBeNull();
    expect(result.tokenId).toBe("tok1");
    // The mapper must copy the flag across; an omitted key here is invisible at parse time.
    expect(result.truncated).toBe(true);
    // The mapper must copy the light timeline field for field, camelCased.
    expect(result.moverLight).toEqual([
      { tMs: 0, pos: [0, 0], bright: 200, dim: 600, color: 0xffd9a0, intensity: 1, falloff: "linear" as const, angle: 90, rotation: 45, polygons: [[[-600, -600], [600, -600], [600, 600]]] },
      { tMs: 500, pos: [100, 0], bright: 200, dim: 600, color: 0xffd9a0, intensity: 1, falloff: "linear" as const, angle: 90, rotation: 45, polygons: [[[-500, -600], [700, -600], [700, 600]]] },
    ]);
    expect(result.startServerMs).toBe(1000);
    expect(result.durationMs).toBe(500);
    expect(result.stop).toEqual([100, 0]);
    expect(result.samples).toEqual([{ tMs: 0, pos: [0, 0] }, { tMs: 500, pos: [100, 0] }]);
    expect(result.moverVision).toBeNull();

    // Listener fires for BOTH mover and observers.
    expect(streams).toHaveLength(1);
    expect(streams[0].tokenId).toBe("tok1");
    expect(streams[0].mover).toBe("user1");

    unsub();
  });

  it("move_stream maps a glow-only frame: empty samples, light photometry copied field for field", async () => {
    let onMessage: (d: string) => void = () => {};
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: () => {}, close: () => {} });
      },
      handlers: noop,
    });
    await client.start();
    const streams: MoveStream[] = [];
    const unsub = client.onMoveStream((s) => streams.push(s));
    onMessage(
      JSON.stringify({
        type: "move_stream",
        request_id: "req-glow",
        token_id: "tok1",
        mover: "user2",
        scene: "s1",
        start_server_ms: 1000,
        duration_ms: 500,
        stop: [100, 0],
        samples: [],
        mover_vision: null,
        mover_light: [
          { t_ms: 500, pos: [100, 0], bright: 200, dim: 600, color: 0xffd9a0, intensity: 0.5, falloff: "none", polygons: [[[-500, -600], [700, -600], [700, 600]]] },
        ],
        cost: null,
        truncated: null,
      }),
    );
    expect(streams).toHaveLength(1);
    expect(streams[0].samples).toEqual([]);
    expect(streams[0].moverLight).toEqual([
      { tMs: 500, pos: [100, 0], bright: 200, dim: 600, color: 0xffd9a0, intensity: 0.5, falloff: "none", polygons: [[[-500, -600], [700, -600], [700, 600]]] },
    ]);
    unsub();
  });

  it("move_stream with unknown request_id (observer) fires onMoveStream without rejecting", async () => {
    let onMessage: (d: string) => void = () => {};
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: () => {}, close: () => {} });
      },
      handlers: noop,
    });
    await client.start();

    const streams: MoveStream[] = [];
    const unsub = client.onMoveStream((s) => streams.push(s));

    // Simulate observer receiving a move_stream with no pending request.
    onMessage(
      JSON.stringify({
        type: "move_stream",
        request_id: "00000000-0000-0000-0000-000000000099",
        token_id: "tok2",
        mover: "user2",
        scene: "scene1",
        start_server_ms: 2000,
        duration_ms: 300,
        stop: [200, 0],
        samples: [{ t_ms: 0, pos: [0, 0] }, { t_ms: 300, pos: [200, 0] }],
        mover_vision: null,
        // No light reached this observer: the server sends null, never an empty list.
        mover_light: null,
        // A clipped observer's cost is server-nulled (secrecy: mirrors moverVision).
        cost: null,
        // Nulled on the same grounds — the flag would reveal whether anything stopped the
        // token beyond the observer's clipped view.
        truncated: null,
      }),
    );
    await flush();

    // No pending promise was rejected; listener fires with camelCase fields.
    expect(streams).toHaveLength(1);
    expect(streams[0].tokenId).toBe("tok2");
    expect(streams[0].truncated).toBeNull();
    expect(streams[0].mover).toBe("user2");
    expect(streams[0].moverVision).toBeNull();
    expect(streams[0].moverLight).toBeNull();
    expect(streams[0].cost).toBeNull();

    unsub();
  });

  it("moveRequest of several tokens waits for each, the refused ones named first", async () => {
    const sent: string[] = [];
    let onMessage: (d: string) => void = () => {};
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: (d) => sent.push(d), close: () => {} });
      },
      handlers: noop,
    });
    await client.start();

    const path: [number, number][] = [[0, 0], [100, 0]];
    const p = client.moveRequest("scene1", [{ tokenId: "tok1", path }, { tokenId: "tok2", path }]);
    const { request_id } = JSON.parse(sent.find((s) => JSON.parse(s).type === "move_request")!);
    // The server's direct reply may overtake the broadcast streams of the tokens that moved.
    onMessage(JSON.stringify({ type: "move_error", request_id, message: "token is locked", tokens: ["tok2"] }));
    onMessage(
      JSON.stringify({
        type: "move_stream", request_id, token_id: "tok1", mover: "user1", scene: "scene1",
        start_server_ms: 0, duration_ms: 5, stop: [100, 0], samples: [], mover_vision: null,
        mover_light: null, cost: 1, truncated: false,
      }),
    );

    const reply = await p;
    expect(reply.streams.map((s) => s.tokenId)).toEqual(["tok1"]);
    expect(reply.refused).toMatchObject({ tokens: ["tok2"], error: { message: "token is locked" } });
  });

  it("callCommand resolves a picture answer as a TabToolImage", async () => {
    const sent: string[] = [];
    let onMessage: (d: string) => void = () => {};
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: (d) => sent.push(d), close: () => {} });
      },
      handlers: noop,
    });
    await client.start();

    const p = client.callCommand("element_picture", { panel: "chat:panel" });
    const frame = JSON.parse(sent.find((s) => JSON.parse(s).type === "call_command")!);
    const image = { mime_type: "image/png", data: "aGk=" };
    onMessage(JSON.stringify({ type: "call_command_result", request_id: frame.request_id, result: { ok: true, value: { width: 2 }, image } }));

    await expect(p).resolves.toEqual(new TabToolImage("image/png", "aGk=", { width: 2 }));
  });

  it("moveRequest rejects on move_error", async () => {
    const sent: string[] = [];
    let onMessage: (d: string) => void = () => {};
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: (d) => sent.push(d), close: () => {} });
      },
      handlers: noop,
    });
    await client.start();

    const p = client.moveRequest("scene1", [{ tokenId: "tok1", path: [[0, 0], [100, 0]] }]);
    const sentFrame = JSON.parse(sent.find((s) => JSON.parse(s).type === "move_request")!);
    onMessage(
      JSON.stringify({
        type: "move_error",
        request_id: sentFrame.request_id,
        message: "move rejected",
        tokens: ["tok1"],
      }),
    );
    await expect(p).rejects.toThrow("move rejected");
  });

  it("moveRequest rejects immediately when there is no live transport", async () => {
    const client = new WsClient({
      world: "w1",
      connect: () => Promise.resolve({ send: () => {}, close: () => {} }),
      handlers: noop,
    });
    // Not started → transport is null. A long timeout would otherwise hang.
    await expect(
      client.moveRequest("scene1", [{ tokenId: "tok1", path: [[0, 0], [100, 0]] }]),
    ).rejects.toThrow(/not connected/i);
  });

  it("combat() resolves only after the event at its combat_result's seq is applied — reply before event", async () => {
    let onMessage: (d: string) => void = () => {};
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: () => {}, close: () => {} });
      },
      handlers: noop,
    });
    await client.start();

    const p = client.combat({ type: "combat_advance", request_id: "r1", combat_id: "c1" });
    let resolved = false;
    void p.then(() => (resolved = true));

    // combat_result arrives ahead of its event: seq 1 is not yet applied (nextExpected is 1).
    onMessage(JSON.stringify({ type: "combat_result", request_id: "r1", seq: 1 }));
    await flush();
    expect(resolved).toBe(false);

    // The event at that seq applies: the post-apply sweep resolves the pending entry.
    onMessage(
      JSON.stringify({
        type: "event",
        command: { seq: 1, world_id: "w1", author: "userA", ts: 0, ops: [] },
        intent_id: null,
      }),
    );
    await expect(p).resolves.toBeUndefined();
  });

  it("combat() resolves immediately when combat_result arrives after its event already applied", async () => {
    let onMessage: (d: string) => void = () => {};
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: () => {}, close: () => {} });
      },
      handlers: noop,
    });
    await client.start();

    const p = client.combat({ type: "combat_advance", request_id: "r1", combat_id: "c1" });

    // The event applies first (nextExpected advances to 2).
    onMessage(
      JSON.stringify({
        type: "event",
        command: { seq: 1, world_id: "w1", author: "userA", ts: 0, ops: [] },
        intent_id: null,
      }),
    );
    // combat_result names an already-applied seq: resolves right away.
    onMessage(JSON.stringify({ type: "combat_result", request_id: "r1", seq: 1 }));
    await expect(p).resolves.toBeUndefined();
  });

  it("an event authored by self with no combat_result resolves nothing (the old FIFO behaviour is gone)", async () => {
    let onMessage: (d: string) => void = () => {};
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: () => {}, close: () => {} });
      },
      handlers: noop,
    });
    await client.start();

    const p = client.combat(
      { type: "combat_advance", request_id: "r1", combat_id: "c1" },
      { timeoutMs: 20 },
    );
    let resolved = false;
    let rejected = false;
    void p.then(
      () => (resolved = true),
      () => (rejected = true),
    );

    // An ordinary self-authored write (e.g. a token drag), never a combat_result.
    onMessage(
      JSON.stringify({
        type: "event",
        command: { seq: 1, world_id: "w1", author: "userA", ts: 0, ops: [] },
        intent_id: null,
      }),
    );
    await flush();
    expect(resolved).toBe(false);
    expect(rejected).toBe(false);

    // Only combat_error or the timeout settles it — confirm the timeout path still fires.
    await expect(p).rejects.toThrow(/timeout/i);
  });

  it("combat_error rejects with the server's message", async () => {
    let onMessage: (d: string) => void = () => {};
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: () => {}, close: () => {} });
      },
      handlers: noop,
    });
    await client.start();

    const p = client.combat({ type: "combat_advance", request_id: "r1", combat_id: "c1" });
    onMessage(JSON.stringify({ type: "combat_error", request_id: "r1", message: "combat rejected" }));
    await expect(p).rejects.toThrow("combat rejected");
  });

  it("a combat_error and a move_error with the paused reason reject with SessionPausedError; others stay plain", async () => {
    const sent: string[] = [];
    let onMessage: (d: string) => void = () => {};
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: (d) => sent.push(d), close: () => {} });
      },
      handlers: noop,
    });
    await client.start();

    const combat = client.combat({ type: "combat_advance", request_id: "r1", combat_id: "c1" });
    onMessage(JSON.stringify({ type: "combat_error", request_id: "r1", message: "the game is paused", reason: "paused" }));
    await expect(combat).rejects.toBeInstanceOf(SessionPausedError);

    const move = client.moveRequest("scene1", [{ tokenId: "tok1", path: [[0, 0], [100, 0]] }]);
    const frame = JSON.parse(sent.find((s) => JSON.parse(s).type === "move_request")!);
    onMessage(JSON.stringify({ type: "move_error", request_id: frame.request_id, message: "the game is paused", tokens: ["tok1"], reason: "paused" }));
    await expect(move).rejects.toBeInstanceOf(SessionPausedError);

    const plain = client.combat({ type: "combat_advance", request_id: "r2", combat_id: "c1" });
    onMessage(JSON.stringify({ type: "combat_error", request_id: "r2", message: "combat rejected", reason: null }));
    const err = await plain.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(SessionPausedError);
  });

  it("combat() times out and clears its entry when neither combat_result nor combat_error arrives", async () => {
    const client = new WsClient({
      world: "w1",
      connect: () => Promise.resolve({ send: () => {}, close: () => {} }),
      handlers: noop,
    });
    await client.start();
    const p = client.combat(
      { type: "combat_advance", request_id: "r1", combat_id: "c1" },
      { timeoutMs: 20 },
    );
    await expect(p).rejects.toThrow(/timeout/i);
  });

  it("failPending rejects a pending combat() on disconnect", async () => {
    const client = new WsClient({
      world: "w1",
      connect: () => Promise.resolve({ send: () => {}, close: () => {} }),
      handlers: noop,
    });
    await client.start();
    const p = client.combat({ type: "combat_advance", request_id: "r1", combat_id: "c1" });
    client.stop();
    await expect(p).rejects.toThrow();
  });

  it("two in-flight combat intents resolve independently by request_id regardless of reply order", async () => {
    let onMessage: (d: string) => void = () => {};
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: () => {}, close: () => {} });
      },
      handlers: noop,
    });
    await client.start();

    const p1 = client.combat({ type: "combat_advance", request_id: "r1", combat_id: "c1" });
    const p2 = client.combat({ type: "combat_advance", request_id: "r2", combat_id: "c1" });

    // r2's event applies first, then its combat_result — r1 must remain pending.
    onMessage(
      JSON.stringify({
        type: "event",
        command: { seq: 1, world_id: "w1", author: "userA", ts: 0, ops: [] },
        intent_id: null,
      }),
    );
    onMessage(JSON.stringify({ type: "combat_result", request_id: "r2", seq: 1 }));
    await expect(p2).resolves.toBeUndefined();

    let p1Resolved = false;
    void p1.then(() => (p1Resolved = true));
    await flush();
    expect(p1Resolved).toBe(false);

    onMessage(
      JSON.stringify({
        type: "event",
        command: { seq: 2, world_id: "w1", author: "userA", ts: 0, ops: [] },
        intent_id: null,
      }),
    );
    onMessage(JSON.stringify({ type: "combat_result", request_id: "r1", seq: 2 }));
    await expect(p1).resolves.toBeUndefined();
  });

  it("sendChatMessage sends a send_message frame with defaulted audience and actor_owner", async () => {
    const sent: string[] = [];
    const client = new WsClient({
      world: "w1",
      connect: () => Promise.resolve({ send: (d) => sent.push(d), close: () => {} }),
      handlers: noop,
    });
    await client.start();

    void client.sendChatMessage({ channel: "ic", content: "hello" }).catch(() => {});
    const frame = JSON.parse(sent.find((s) => JSON.parse(s).type === "send_message")!);
    expect(frame).toMatchObject({
      type: "send_message",
      channel: "ic",
      content: "hello",
      actor_owner: null,
      audience: { kind: "public" },
    });
    expect(typeof frame.request_id).toBe("string");
    expect(frame.request_id.length).toBeGreaterThan(0);
    expect(frame).not.toHaveProperty("system");
  });

  it("sendChatMessage forwards an opaque system payload verbatim when given", async () => {
    const sent: string[] = [];
    const client = new WsClient({
      world: "w1",
      connect: () => Promise.resolve({ send: (d) => sent.push(d), close: () => {} }),
      handlers: noop,
    });
    await client.start();

    void client.sendChatMessage({ channel: "ic", content: "hi", system: { card: { hits: [1, 2] } } }).catch(() => {});
    const frame = JSON.parse(sent.find((s) => JSON.parse(s).type === "send_message")!);
    expect(frame.system).toEqual({ card: { hits: [1, 2] } });
  });

  it("sendChatMessage forwards actor_owner and audience when given", async () => {
    const sent: string[] = [];
    const client = new WsClient({
      world: "w1",
      connect: () => Promise.resolve({ send: (d) => sent.push(d), close: () => {} }),
      handlers: noop,
    });
    await client.start();

    void client.sendChatMessage({
      channel: "ic",
      content: "hi",
      actorOwner: { kind: "actor", actor_id: "a1" },
      audience: { kind: "whisper", recipients: ["u2"] },
    }).catch(() => {});
    const frame = JSON.parse(sent.find((s) => JSON.parse(s).type === "send_message")!);
    expect(frame).toMatchObject({
      type: "send_message",
      channel: "ic",
      content: "hi",
      actor_owner: { kind: "actor", actor_id: "a1" },
      audience: { kind: "whisper", recipients: ["u2"] },
    });
    expect(typeof frame.request_id).toBe("string");
  });

  it("editChatMessage sends an edit_message frame with a request_id", async () => {
    const sent: string[] = [];
    const client = new WsClient({
      world: "w1",
      connect: () => Promise.resolve({ send: (d) => sent.push(d), close: () => {} }),
      handlers: noop,
    });
    await client.start();

    void client.editChatMessage("m1", "edited text").catch(() => {});
    const frame = JSON.parse(sent.find((s) => JSON.parse(s).type === "edit_message")!);
    expect(frame).toMatchObject({ type: "edit_message", message_id: "m1", content: "edited text" });
    expect(typeof frame.request_id).toBe("string");
  });

  it("deleteChatMessage sends a delete_message frame with a request_id", async () => {
    const sent: string[] = [];
    const client = new WsClient({
      world: "w1",
      connect: () => Promise.resolve({ send: (d) => sent.push(d), close: () => {} }),
      handlers: noop,
    });
    await client.start();

    void client.deleteChatMessage("m1").catch(() => {});
    const frame = JSON.parse(sent.find((s) => JSON.parse(s).type === "delete_message")!);
    expect(frame).toMatchObject({ type: "delete_message", message_id: "m1" });
    expect(typeof frame.request_id).toBe("string");
  });

  it("recalcRoll sends a recalc_roll frame with a request_id", async () => {
    const sent: string[] = [];
    const client = new WsClient({
      world: "w1",
      connect: () => Promise.resolve({ send: (d) => sent.push(d), close: () => {} }),
      handlers: noop,
    });
    await client.start();

    void client.recalcRoll("msg-1", "roll-1", [{ kind: "remove_dice", ids: [2] }]).catch(() => {});
    const frame = JSON.parse(sent.find((s) => JSON.parse(s).type === "recalc_roll")!);
    expect(frame).toMatchObject({
      type: "recalc_roll",
      message_id: "msg-1",
      roll_id: "roll-1",
      ops: [{ kind: "remove_dice", ids: [2] }],
    });
    expect(typeof frame.request_id).toBe("string");
    expect(frame.request_id.length).toBeGreaterThan(0);
  });

  it("reviseAudience sends a revise_audience frame with a request_id", async () => {
    const sent: string[] = [];
    const client = new WsClient({
      world: "w1",
      connect: () => Promise.resolve({ send: (d) => sent.push(d), close: () => {} }),
      handlers: noop,
    });
    await client.start();

    void client.reviseAudience("msg-1", { kind: "whisper", recipients: ["u2"] }).catch(() => {});
    const frame = JSON.parse(sent.find((s) => JSON.parse(s).type === "revise_audience")!);
    expect(frame).toMatchObject({
      type: "revise_audience",
      message_id: "msg-1",
      audience: { kind: "whisper", recipients: ["u2"] },
    });
    expect(typeof frame.request_id).toBe("string");
    expect(frame.request_id.length).toBeGreaterThan(0);
  });

  it("drawTable sends a draw_table frame defaulting count/audience/actorOwner", async () => {
    const sent: string[] = [];
    const client = new WsClient({
      world: "w1",
      connect: () => Promise.resolve({ send: (d) => sent.push(d), close: () => {} }),
      handlers: noop,
    });
    await client.start();

    void client.drawTable({ tableId: "t1", channel: "general" }).catch(() => {});
    const frame = JSON.parse(sent.find((s) => JSON.parse(s).type === "draw_table")!);
    expect(frame).toMatchObject({
      type: "draw_table",
      table_id: "t1",
      channel: "general",
      count: 1,
      actor_owner: null,
      audience: { kind: "public" },
    });
    expect(typeof frame.request_id).toBe("string");
  });

  it("drawTable forwards an explicit count/actorOwner/audience", async () => {
    const sent: string[] = [];
    const client = new WsClient({
      world: "w1",
      connect: () => Promise.resolve({ send: (d) => sent.push(d), close: () => {} }),
      handlers: noop,
    });
    await client.start();

    void client
      .drawTable({
        tableId: "t1",
        channel: "general",
        count: 3,
        actorOwner: { kind: "actor", actor_id: "a1" },
        audience: { kind: "gm_only" },
      })
      .catch(() => {});
    const frame = JSON.parse(sent.find((s) => JSON.parse(s).type === "draw_table")!);
    expect(frame).toMatchObject({
      count: 3,
      actor_owner: { kind: "actor", actor_id: "a1" },
      audience: { kind: "gm_only" },
    });
  });

  it("a rejected draw_table rejects the correlated promise with the server reason", async () => {
    const sent: string[] = [];
    let onMessage: (d: string) => void = () => {};
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: (d) => sent.push(d), close: () => {} });
      },
      handlers: noop,
    });
    await client.start();
    const p = client.drawTable({ tableId: "t1", channel: "general" });
    const req = JSON.parse(sent.find((s) => JSON.parse(s).type === "draw_table")!);
    onMessage(
      JSON.stringify({
        type: "chat_error",
        request_id: req.request_id,
        message: "That table could not be found.",
      }),
    );
    await expect(p).rejects.toThrow(/could not be found/i);
  });

  it("a rejected chat op rejects the correlated promise with the server reason", async () => {
    const sent: string[] = [];
    let onMessage: (d: string) => void = () => {};
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: (d) => sent.push(d), close: () => {} });
      },
      handlers: noop,
    });
    await client.start();
    const p = client.sendChatMessage({ channel: "ic", content: "hi" });
    const req = JSON.parse(sent.find((s) => JSON.parse(s).type === "send_message")!);
    onMessage(
      JSON.stringify({
        type: "chat_error",
        request_id: req.request_id,
        message: "You are sending messages too quickly. Please wait a moment.",
      }),
    );
    await expect(p).rejects.toThrow(/too quickly/i);
  });

  it("toggleDoor sends a toggle_door frame (not an intent) and rejects on a correlated door_toggle_error", async () => {
    const sent: string[] = [];
    let onMessage: (d: string) => void = () => {};
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: (d) => sent.push(d), close: () => {} });
      },
      handlers: noop,
    });
    await client.start();
    const p = client.toggleDoor("s1", "wall-1", "open");
    const frame = JSON.parse(sent.find((s) => JSON.parse(s).type === "toggle_door")!);
    expect(frame).toMatchObject({
      type: "toggle_door",
      scene_id: "s1",
      wall_id: "wall-1",
      to: "open",
    });
    expect(typeof frame.request_id).toBe("string");
    // No document-write intent is involved — the door flip is a dedicated correlated request,
    // never an Operation::Update.
    expect(sent.some((s) => JSON.parse(s).type === "intent")).toBe(false);
    onMessage(
      JSON.stringify({
        type: "door_toggle_error",
        request_id: frame.request_id,
        message: "door rejected",
      }),
    );
    await expect(p).rejects.toThrow(/door rejected/);
  });

  it("a door_toggle_error for an unknown request id settles nothing", async () => {
    const sent: string[] = [];
    let onMessage: (d: string) => void = () => {};
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: (d) => sent.push(d), close: () => {} });
      },
      handlers: noop,
    });
    await client.start();
    const p = client.toggleDoor("s1", "wall-1", "closed");
    // An uncorrelated error frame must not reject the in-flight toggle.
    onMessage(
      JSON.stringify({
        type: "door_toggle_error",
        request_id: randomUuid(),
        message: "door rejected",
      }),
    );
    let settled: string | null = null;
    void p.then(
      () => (settled = "resolved"),
      () => (settled = "rejected"),
    );
    await new Promise((r) => setTimeout(r, 10));
    expect(settled).toBeNull();
    // Cleanup: stop rejects the still-pending toggle so the test leaves nothing dangling.
    client.stop();
    await expect(p).rejects.toThrow(/client stopped/);
  });

  it("placeEffect sends a place_effect frame carrying only the area and rejects on a correlated place_effect_error", async () => {
    const sent: string[] = [];
    let onMessage: (d: string) => void = () => {};
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: (d) => sent.push(d), close: () => {} });
      },
      handlers: noop,
    });
    await client.start();
    const p = client.placeEffect("spells", "fireball", "s1", { kind: "circle", points: [0, 0, 3] }, "tok-1");
    const frame = JSON.parse(sent.find((s) => JSON.parse(s).type === "place_effect")!);
    expect(frame).toMatchObject({
      type: "place_effect",
      module: "spells",
      placement: "fireball",
      scene_id: "s1",
      shape: { kind: "circle", points: [0, 0, 3] },
      caster: "tok-1",
    });
    // The frame has no field through which a client could choose what the placement does.
    expect(Object.keys(frame).sort()).toEqual(
      ["caster", "module", "placement", "request_id", "scene_id", "shape", "type"].sort(),
    );
    expect(sent.some((s) => JSON.parse(s).type === "intent")).toBe(false);
    onMessage(
      JSON.stringify({ type: "place_effect_error", request_id: frame.request_id, message: "placement rejected" }),
    );
    await expect(p).rejects.toThrow(/placement rejected/);
  });

  it("placeEffect omits the caster field when none is given", async () => {
    const sent: string[] = [];
    const client = new WsClient({
      world: "w1",
      connect: () => Promise.resolve({ send: (d) => sent.push(d), close: () => {} }),
      handlers: noop,
    });
    await client.start();
    const p = client.placeEffect("spells", "zone", "s1", { kind: "circle", points: [0, 0, 1] });
    const frame = JSON.parse(sent.find((s) => JSON.parse(s).type === "place_effect")!);
    expect("caster" in frame).toBe(false);
    client.stop();
    await expect(p).rejects.toThrow(/client stopped/);
  });

  describe("Hello / seedWatermark", () => {
    it("sends Hello{last_seq: null} as the first frame on a first socket open", async () => {
      const sent: string[] = [];
      const client = new WsClient({
        world: "w1",
        connect: () => Promise.resolve({ send: (d) => sent.push(d), close: () => {} }),
        handlers: noop,
      });
      await client.start();
      await flush();
      expect(sent.length).toBeGreaterThan(0);
      expect(JSON.parse(sent[0])).toEqual({ type: "hello", world: "w1", last_seq: null });
    });

    // The discriminating test: `seedWatermark` pre-advances `nextExpected` BEFORE the first
    // `open()`, exactly as `WorldSession.enter` does with a snapshot's `seq`. A `last_seq`
    // computed from `nextExpected`'s live value would ALWAYS report `Some(...)` at this point
    // (nextExpected is already > 1), never signaling cold start. Only `#hasEverOpened` — an
    // identity fact about the instance's own open history — gets this right.
    it("still sends Hello{last_seq: null} on the first open even after seedWatermark pre-advanced the watermark", async () => {
      const sent: string[] = [];
      const client = new WsClient({
        world: "w1",
        connect: () => Promise.resolve({ send: (d) => sent.push(d), close: () => {} }),
        handlers: noop,
      });
      client.seedWatermark(9); // nextExpected = 10, before any open() at all
      await client.start();
      await flush();
      expect(JSON.parse(sent[0])).toEqual({ type: "hello", world: "w1", last_seq: null });
    });

    it("sends Hello{last_seq: nextExpected - 1} (not null) on a second open of the same instance", async () => {
      const opens: string[][] = [];
      let onClose!: () => void;
      const connect: Connect = (h) => {
        const sent: string[] = [];
        opens.push(sent);
        onClose = h.onClose;
        return Promise.resolve({ send: (d) => sent.push(d), close: () => {} });
      };
      const client = new WsClient({
        world: "w1",
        connect,
        handlers: noop,
        sleep: () => Promise.resolve(),
      });
      client.seedWatermark(9); // nextExpected = 10
      await client.start();
      await flush();
      expect(opens.length).toBe(1);
      expect(JSON.parse(opens[0][0])).toEqual({ type: "hello", world: "w1", last_seq: null });

      // Simulate a dropped connection: the transport's own onClose fires, triggering a
      // reconnect (second open) on the SAME WsClient instance.
      onClose();
      await waitFor(() => opens.length === 2);
      expect(JSON.parse(opens[1][0])).toEqual({ type: "hello", world: "w1", last_seq: 9 });
    });

    it("seedWatermark(seq) makes a subsequent Welcome{current_seq: seq} trigger no resync, while current_seq: seq + 3 triggers a small resync_request from seq + 1", async () => {
      const sent: string[] = [];
      let onMessage: (d: string) => void = () => {};
      const client = new WsClient({
        world: "w1",
        connect: (h) => {
          onMessage = h.onMessage;
          return Promise.resolve({ send: (d) => sent.push(d), close: () => {} });
        },
        handlers: noop,
      });
      client.seedWatermark(42); // nextExpected = 43
      await client.start();
      await flush();
      onMessage(JSON.stringify({ ...welcomeFrame(), current_seq: 42 }));
      await flush();
      expect(sent.some((s) => (JSON.parse(s) as ClientMsg).type === "resync_request")).toBe(false);

      const opens2: string[] = [];
      let onMessage2: (d: string) => void = () => {};
      const client2 = new WsClient({
        world: "w1",
        connect: (h) => {
          onMessage2 = h.onMessage;
          return Promise.resolve({ send: (d) => opens2.push(d), close: () => {} });
        },
        handlers: noop,
      });
      client2.seedWatermark(42); // nextExpected = 43
      await client2.start();
      await flush();
      onMessage2(JSON.stringify({ ...welcomeFrame(), current_seq: 45 }));
      await flush();
      const resync = opens2.map((s) => JSON.parse(s) as ClientMsg).find((m) => m.type === "resync_request");
      expect(resync).toEqual({ type: "resync_request", from_seq: 43 });
    });

    it("seedWatermark called with a value lower than the current watermark does not move it backward", async () => {
      const sent: string[] = [];
      let onMessage: (d: string) => void = () => {};
      const client = new WsClient({
        world: "w1",
        connect: (h) => {
          onMessage = h.onMessage;
          return Promise.resolve({ send: (d) => sent.push(d), close: () => {} });
        },
        handlers: noop,
      });
      client.seedWatermark(100); // nextExpected = 101
      client.seedWatermark(5); // must NOT move nextExpected backward to 6
      await client.start();
      await flush();
      onMessage(JSON.stringify({ ...welcomeFrame(), current_seq: 100 }));
      await flush();
      expect(sent.some((s) => (JSON.parse(s) as ClientMsg).type === "resync_request")).toBe(false);
    });
  });

  it("an audio_error frame invokes onAudioError with the frame's reason", async () => {
    let onMessage: (d: string) => void = () => {};
    const onAudioError = vi.fn();
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: () => {}, close: () => {} });
      },
      handlers: { ...noop, onAudioError },
    });
    await client.start();
    onMessage(JSON.stringify({ type: "audio_error", reason: "no such playing track" }));
    expect(onAudioError).toHaveBeenCalledWith("no such playing track");
  });

  it("audioTransport sends the fire-and-forget audio_transport frame", async () => {
    const sent: string[] = [];
    const client = new WsClient({
      world: "w1",
      connect: () => Promise.resolve({ send: (d) => sent.push(d), close: () => {} }),
      handlers: noop,
    });
    await client.start();
    client.audioTransport({ type: "stop_all" });
    expect(sent.map((s) => JSON.parse(s))).toContainEqual({
      type: "audio_transport",
      op: { type: "stop_all" },
    });
    expect(sent.find((s) => JSON.parse(s).type === "audio_transport")).toBe(
      JSON.stringify({ type: "audio_transport", op: { type: "stop_all" } }),
    );
  });

  it("audioListenAs sends the fire-and-forget audio_listen_as frame (null clears)", async () => {
    const sent: string[] = [];
    const client = new WsClient({
      world: "w1",
      connect: () => Promise.resolve({ send: (d) => sent.push(d), close: () => {} }),
      handlers: noop,
    });
    await client.start();
    client.audioListenAs("tok-1");
    expect(sent.map((s) => JSON.parse(s))).toContainEqual({ type: "audio_listen_as", token: "tok-1" });
    client.audioListenAs(null);
    expect(sent.map((s) => JSON.parse(s))).toContainEqual({ type: "audio_listen_as", token: null });
  });

  it("resetExploredFog sends the fire-and-forget reset_explored_fog frame, scoped and unscoped", async () => {
    const sent: string[] = [];
    const client = new WsClient({
      world: "w1",
      connect: () => Promise.resolve({ send: (d) => sent.push(d), close: () => {} }),
      handlers: noop,
    });
    await client.start();
    client.resetExploredFog("scene-1");
    expect(sent.map((s) => JSON.parse(s))).toContainEqual({
      type: "reset_explored_fog",
      scene: "scene-1",
      user: undefined,
      level: undefined,
    });
    client.resetExploredFog("scene-1", { user: "u1", level: "l1" });
    expect(sent.map((s) => JSON.parse(s))).toContainEqual({
      type: "reset_explored_fog",
      scene: "scene-1",
      user: "u1",
      level: "l1",
    });
  });

  it("an explored_fog_reset server frame invokes onExploredFogReset with every field mapped", async () => {
    let onMessage: (d: string) => void = () => {};
    const received: unknown[] = [];
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: () => {}, close: () => {} });
      },
      handlers: { onCommand: () => {}, onExploredFogReset: (m) => received.push(m) },
    });
    await client.start();
    onMessage(
      JSON.stringify({ type: "explored_fog_reset", scene: "scene-1", user: "u1", level: "l1" }),
    );
    expect(received).toEqual([{ scene: "scene-1", user: "u1", level: "l1" }]);
  });

  it("a modules_changed server frame invokes onModulesChanged once", async () => {
    let onMessage: (d: string) => void = () => {};
    let calls = 0;
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: () => {}, close: () => {} });
      },
      handlers: { onCommand: () => {}, onModulesChanged: () => (calls += 1) },
    });
    await client.start();
    onMessage(JSON.stringify({ type: "modules_changed" }));
    expect(calls).toBe(1);
  });

  it("a presence server frame invokes onPresence with the user and online flag", async () => {
    let onMessage: (d: string) => void = () => {};
    const received: Array<[string, boolean]> = [];
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: () => {}, close: () => {} });
      },
      handlers: { onCommand: () => {}, onPresence: (user, online) => received.push([user, online]) },
    });
    await client.start();
    onMessage(JSON.stringify({ type: "presence", user: "u1", online: true }));
    onMessage(JSON.stringify({ type: "presence", user: "u1", online: false }));
    expect(received).toEqual([
      ["u1", true],
      ["u1", false],
    ]);
  });

  it("a member_profile server frame invokes onMemberProfile with camelCase fields", async () => {
    let onMessage: (d: string) => void = () => {};
    const received: unknown[] = [];
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: () => {}, close: () => {} });
      },
      handlers: { onCommand: () => {}, onMemberProfile: (p) => received.push(p) },
    });
    await client.start();
    onMessage(
      JSON.stringify({
        type: "member_profile",
        user: "u1",
        username: "Zara",
        colour: "#336699",
        pronouns: null,
        has_avatar: true,
      }),
    );
    expect(received).toEqual([
      { user: "u1", username: "Zara", colour: "#336699", pronouns: null, hasAvatar: true },
    ]);
  });
});

describe("WsClient present_note frames", () => {
  it("a present_note server frame invokes onPresentNote with camelCase fields", async () => {
    let onMessage: (d: string) => void = () => {};
    const received: unknown[] = [];
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: () => {}, close: () => {} });
      },
      handlers: { onCommand: () => {}, onPresentNote: (m) => received.push(m) },
    });
    await client.start();
    await flush();
    onMessage(JSON.stringify({ type: "present_note", note_id: "n1", presented_by: "gm-1" }));
    await flush();
    expect(received).toEqual([{ noteId: "n1", presentedBy: "gm-1" }]);
    client.stop();
  });

  it("presentNote sends a present_note frame and a chat_error rejects it with the reason", async () => {
    const sent: string[] = [];
    let onMessage: (d: string) => void = () => {};
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: (d) => sent.push(d), close: () => {} });
      },
      handlers: noop,
    });
    await client.start();
    const p = client.presentNote("n1");
    const frame = JSON.parse(sent.find((s) => JSON.parse(s).type === "present_note")!);
    expect(frame).toMatchObject({ type: "present_note", note_id: "n1" });
    expect(typeof frame.request_id).toBe("string");
    onMessage(JSON.stringify({ type: "chat_error", request_id: frame.request_id, message: "Share this note with players before presenting it." }));
    await expect(p).rejects.toThrow(/Share this note/);
  });
});

describe("WsClient presentNote settles on the server's own broadcast", () => {
  /** Starts a client whose sent frames and inbound pump the test drives. */
  async function started(): Promise<{ client: WsClient; sent: string[]; onMessage: (d: string) => void }> {
    const sent: string[] = [];
    const pump = { onMessage: (_d: string): void => {} };
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        pump.onMessage = h.onMessage;
        return Promise.resolve({ send: (d) => sent.push(d), close: () => {} });
      },
      handlers: noop,
    });
    await client.start();
    return { client, sent, onMessage: (d) => pump.onMessage(d) };
  }

  it("resolves when the present_note broadcast for that note arrives, long before the silence window", async () => {
    const { client, onMessage } = await started();
    let settled = false;
    const p = client.presentNote("n1").then(() => { settled = true; });
    await flush();
    expect(settled).toBe(false);
    onMessage(JSON.stringify({ type: "present_note", note_id: "n1", presented_by: "gm-1" }));
    await p;
    expect(settled).toBe(true);
    client.stop();
  });

  it("a broadcast for a different note leaves the request pending", async () => {
    const { client, onMessage } = await started();
    let settled = false;
    void client.presentNote("n1").then(() => { settled = true; }, () => {});
    onMessage(JSON.stringify({ type: "present_note", note_id: "n2", presented_by: "gm-1" }));
    await flush();
    expect(settled).toBe(false);
    client.stop();
  });
});

describe("WsClient VFX frames", () => {
  it("a vfx server frame invokes onVfx with every field mapped (incl. duration_ms → durationMs)", async () => {
    let onMessage: (d: string) => void = () => {};
    const received: unknown[] = [];
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: () => {}, close: () => {} });
      },
      handlers: { onCommand: () => {}, onVfx: (m) => received.push(m) },
    });
    await client.start();
    await flush();
    onMessage(
      JSON.stringify({
        type: "vfx", scene: "s1", user: "u1", asset: "a1", x: 1, y: 2,
        scale: 2, rotation: 90, duration_ms: 500, sound: "snd1", elevation: 10, id: "fx-1",
      }),
    );
    await flush();
    expect(received).toEqual([
      { scene: "s1", user: "u1", asset: "a1", x: 1, y: 2, scale: 2, rotation: 90, durationMs: 500, sound: "snd1", elevation: 10, id: "fx-1" },
    ]);
    client.stop();
  });

  it("playVfx sends a play_vfx frame; omitted optionals stay absent (never null)", async () => {
    const sent: string[] = [];
    const client = new WsClient({
      world: "w1",
      connect: () => Promise.resolve({ send: (d: string) => sent.push(d), close: () => {} }),
      handlers: noop,
    });
    await client.start();
    await flush();
    client.playVfx({ scene: "s1", asset: "a1", x: 1, y: 2 });
    const frame = JSON.parse(sent.find((s) => JSON.parse(s).type === "play_vfx")!);
    expect(frame).toEqual({
      type: "play_vfx", scene: "s1", asset: "a1", x: 1, y: 2,
      // JSON.stringify drops every undefined optional — the wire shape a
      // `#[serde(default)]` Rust field expects (absent, never null).
      scale: undefined, rotation: undefined, duration_ms: undefined, sound: undefined, elevation: undefined,
    });
    expect("scale" in frame).toBe(false);
    expect("duration_ms" in frame).toBe(false);
    client.playVfx({ scene: "s1", asset: "a1", x: 1, y: 2, scale: 2, rotation: 45, durationMs: 500, sound: "snd1", elevation: 5 });
    const full = JSON.parse(sent.filter((s) => JSON.parse(s).type === "play_vfx")[1]);
    expect(full).toEqual({
      type: "play_vfx", scene: "s1", asset: "a1", x: 1, y: 2,
      scale: 2, rotation: 45, duration_ms: 500, sound: "snd1", elevation: 5,
    });
    client.stop();
  });
});

describe("WsClient scrolling-text frames", () => {
  it("a scrolling_text server frame invokes onScrollingText with every field mapped (incl. gm_only → gmOnly)", async () => {
    let onMessage: (d: string) => void = () => {};
    const received: unknown[] = [];
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: () => {}, close: () => {} });
      },
      handlers: { onCommand: () => {}, onScrollingText: (m) => received.push(m) },
    });
    await client.start();
    await flush();
    onMessage(
      JSON.stringify({ type: "scrolling_text", scene: "s1", token: "t1", text: "You feel a chill.", gm_only: true }),
    );
    await flush();
    expect(received).toEqual([{ scene: "s1", token: "t1", text: "You feel a chill.", gmOnly: true }]);
    client.stop();
  });
});

describe("WsClient portal frames", () => {
  /** Start a client over a recording transport. */
  async function startPortalClient(handlers: Partial<WsClientHandlers> = {}): Promise<{
    /** The client under test. */
    client: WsClient;
    /** Every raw frame the client sent. */
    sent: string[];
    /** Feeds one raw server frame to the client. */
    deliver: (frame: object) => void;
  }> {
    const sent: string[] = [];
    let onMessage: (d: string) => void = () => {};
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: (d) => sent.push(d), close: () => {} });
      },
      handlers: { onCommand: () => {}, ...handlers },
    });
    await client.start();
    await flush();
    return { client, sent, deliver: (frame) => onMessage(JSON.stringify(frame)) };
  }

  it("a portal_offer frame invokes onPortalOffer with every field mapped (snake_case to camelCase)", async () => {
    const received: unknown[] = [];
    const { client, deliver } = await startPortalClient({ onPortalOffer: (m) => received.push(m) });
    deliver({
      type: "portal_offer",
      offer_id: "o1",
      scene: "s1",
      token: "t1",
      prompt: "Where to?",
      options: [{ index: 0, label: "The Cellar", destination_name: null, available: true }],
      gm_only: true,
      owner: "u1",
    });
    await flush();
    expect(received).toEqual([
      {
        offerId: "o1",
        scene: "s1",
        token: "t1",
        prompt: "Where to?",
        options: [{ index: 0, label: "The Cellar", destination_name: null, available: true }],
        gmOnly: true,
        owner: "u1",
      },
    ]);
    client.stop();
  });

  it("undoChange resolves on its own request_id and rejects on undo_error", async () => {
    const { client, sent, deliver } = await startPortalClient();
    const done = client.undoChange({ seq: 7, change: "c1" }, "r1");
    const refused = client.undoChange({ seq: 8, change: "c2" }, "r2");
    expect(JSON.parse(sent.at(-2)!)).toEqual({ type: "undo_change", request_id: "r1", seq: 7, change: "c1" });
    deliver({ type: "undo_error", request_id: "r2", reason: "conflict", detail: "wait" });
    deliver({ type: "undo_result", request_id: "r1", now: { seq: 9, change: "r1" }, warnings: [] });
    await expect(done).resolves.toEqual({ request_id: "r1", now: { seq: 9, change: "r1" }, warnings: [] });
    await expect(refused).rejects.toBeInstanceOf(UndoError);
    await expect(refused).rejects.toMatchObject({ reason: "conflict", detail: "wait" });
    client.stop();
  });

  it("choosePortal sends choose_portal with the option index and decline sends a null choice", async () => {
    const { client, sent } = await startPortalClient();
    const accept = client.choosePortal("o1", 2);
    const decline = client.choosePortal("o2", null);
    const frames = sent.map((s) => JSON.parse(s)).filter((f) => f.type === "choose_portal");
    expect(frames[0]).toMatchObject({ type: "choose_portal", offer_id: "o1", choice: 2 });
    expect(frames[1]).toMatchObject({ type: "choose_portal", offer_id: "o2", choice: null });
    expect(sent.some((s) => JSON.parse(s).type === "intent")).toBe(false);
    client.stop();
    await expect(accept).rejects.toThrow();
    await expect(decline).rejects.toThrow();
  });

  it("a correlated portal_choice_error rejects the request with the server's text", async () => {
    const { client, sent, deliver } = await startPortalClient();
    const p = client.choosePortal("o1", 0);
    const frame = JSON.parse(sent.find((s) => JSON.parse(s).type === "choose_portal")!);
    deliver({ type: "portal_choice_error", request_id: frame.request_id, message: "portal rejected" });
    await expect(p).rejects.toThrow(/portal rejected/);
    client.stop();
  });

  it("a portal_choice_error with reason paused rejects with SessionPausedError", async () => {
    const { client, sent, deliver } = await startPortalClient();
    const p = client.choosePortal("o1", 0);
    const frame = JSON.parse(sent.find((s) => JSON.parse(s).type === "choose_portal")!);
    deliver({ type: "portal_choice_error", request_id: frame.request_id, message: "paused", reason: "paused" });
    await expect(p).rejects.toBeInstanceOf(SessionPausedError);
    client.stop();
  });

  it("a portal_choice_error for an unknown request id settles nothing", async () => {
    const { client, deliver } = await startPortalClient();
    const p = client.openPortal("t1");
    deliver({ type: "portal_choice_error", request_id: randomUuid(), message: "portal rejected" });
    let settled: string | null = null;
    void p.then(
      () => (settled = "resolved"),
      () => (settled = "rejected"),
    );
    await new Promise((r) => setTimeout(r, 10));
    expect(settled).toBeNull();
    client.stop();
    await expect(p).rejects.toThrow(/client stopped/);
  });

  it("openPortal sends open_portal naming the token", async () => {
    const { client, sent } = await startPortalClient();
    const p = client.openPortal("t9");
    const frame = JSON.parse(sent.find((s) => JSON.parse(s).type === "open_portal")!);
    expect(frame).toMatchObject({ type: "open_portal", token: "t9" });
    expect(typeof frame.request_id).toBe("string");
    client.stop();
    await expect(p).rejects.toThrow();
  });

  it("door, portal and placement requests reject with NotConnectedError when no transport is open", async () => {
    const idle = new WsClient({ world: "w1", connect: () => Promise.reject(new Error("no")), handlers: noop });
    await expect(idle.toggleDoor("s1", "wall-1", "open")).rejects.toBeInstanceOf(NotConnectedError);
    await expect(idle.choosePortal("o1", 0)).rejects.toBeInstanceOf(NotConnectedError);
    await expect(idle.openPortal("t1")).rejects.toBeInstanceOf(NotConnectedError);
    await expect(
      idle.placeEffect("spells", "fireball", "s1", { kind: "circle", points: [0, 0, 3] }),
    ).rejects.toBeInstanceOf(NotConnectedError);
  });
});

describe("WsClient shared-ruler frames", () => {
  it("a ruler server frame invokes onRuler with every field mapped", async () => {
    let onMessage: (d: string) => void = () => {};
    const received: unknown[] = [];
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: () => {}, close: () => {} });
      },
      handlers: { onCommand: () => {}, onRuler: (m) => received.push(m) },
    });
    await client.start();
    await flush();
    onMessage(
      JSON.stringify({ type: "ruler", from: "u1", scene: "s1", points: [[1, 2], [3, 4]], active: true, origin: "o1" }),
    );
    onMessage(JSON.stringify({ type: "ruler", from: "u1", scene: "s1", points: [], active: false, origin: "o2" }));
    await flush();
    expect(received).toEqual([
      { from: "u1", scene: "s1", points: [[1, 2], [3, 4]], active: true, origin: "o1" },
      { from: "u1", scene: "s1", points: [], active: false, origin: "o2" },
    ]);
    client.stop();
  });

  it("sendRulerUpdate stamps this client's own origin token, distinct per client instance", async () => {
    const sentA: Array<Record<string, unknown>> = [];
    const sentB: Array<Record<string, unknown>> = [];
    const make = (sink: Array<Record<string, unknown>>) =>
      new WsClient({
        world: "w1",
        connect: () => Promise.resolve({ send: (d: string) => sink.push(JSON.parse(d)), close: () => {} }),
        handlers: { onCommand: () => {} },
      });
    const a = make(sentA);
    const b = make(sentB);
    await a.start();
    await b.start();
    await flush();
    a.sendRulerUpdate("s1", [[1, 2]], true);
    a.sendRulerUpdate("s1", [], false);
    b.sendRulerUpdate("s1", [[3, 4]], true);
    const rulersA = sentA.filter((m) => m.type === "ruler_update");
    const rulersB = sentB.filter((m) => m.type === "ruler_update");
    expect(rulersA.map((m) => m.origin)).toEqual([a.rulerOrigin, a.rulerOrigin]);
    expect(rulersA[0]).toEqual({ type: "ruler_update", scene: "s1", points: [[1, 2]], active: true, origin: a.rulerOrigin });
    expect(rulersB[0].origin).toBe(b.rulerOrigin);
    expect(a.rulerOrigin).not.toBe(b.rulerOrigin);
    expect(a.rulerOrigin.length).toBeGreaterThan(0);
    expect(a.rulerOrigin.length).toBeLessThanOrEqual(64);
    a.stop();
    b.stop();
  });

  it("constructs and sends a ruler frame where the native UUID generator is absent (plain-HTTP LAN origin)", async () => {
    const real = globalThis.crypto;
    vi.stubGlobal("crypto", { getRandomValues: real.getRandomValues.bind(real) });
    try {
      const sent: Array<Record<string, unknown>> = [];
      const client = new WsClient({
        world: "w1",
        connect: () => Promise.resolve({ send: (d: string) => sent.push(JSON.parse(d)), close: () => {} }),
        handlers: { onCommand: () => {} },
      });
      await client.start();
      await flush();
      client.sendRulerUpdate("s1", [[1, 2]], true);
      const frame = sent.find((m) => m.type === "ruler_update")!;
      expect(frame.origin).toBe(client.rulerOrigin);
      expect(client.rulerOrigin).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      client.stop();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("WsClient clock alignment", () => {
  /** Starts a client on a fake clock; `pump` delivers server frames, `pings` reads the sent `time_ping` frames. */
  async function clockClient(clock: { t: number }): Promise<{
    client: WsClient;
    pump: (frame: ServerMsg) => void;
    pings: () => Array<{ type: string; client_t0: number }>;
    restart: () => Promise<void>;
  }> {
    const sent: string[] = [];
    let onMessage: (d: string) => void = () => {};
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: (d) => sent.push(d), close: () => {} });
      },
      handlers: noop,
      now: () => clock.t,
    });
    await client.start();
    return {
      client,
      pump: (frame) => onMessage(JSON.stringify(frame)),
      pings: () => sent.map((s) => JSON.parse(s)).filter((f) => f.type === "time_ping"),
      restart: async () => {
        client.stop();
        await client.start();
      },
    };
  }

  it("tells the host what the server says was wrong with a frame it sent", async () => {
    let onMessage: (d: string) => void = () => {};
    const errors: string[] = [];
    const client = new WsClient({
      world: "w1",
      connect: (h) => {
        onMessage = h.onMessage;
        return Promise.resolve({ send: () => {}, close: () => {} });
      },
      handlers: { onCommand: () => {}, onError: (e) => errors.push((e as Error).message) },
    });
    await client.start();
    const message = "Tools refused: `demo__Roll` is not a name.";
    onMessage(JSON.stringify({ type: "error", code: "bad_message", message } satisfies ServerMsg));
    expect(errors).toEqual([message]);
    client.stop();
  });

  it("asks for the time when the resync completes and on each server ping", async () => {
    const clock = { t: 1000 };
    const { pump, pings } = await clockClient(clock);
    pump(welcomeFrame());
    expect(pings()).toEqual([{ type: "time_ping", client_t0: 1000 }]);
    clock.t = 2000;
    pump({ type: "ping" });
    expect(pings().at(-1)).toEqual({ type: "time_ping", client_t0: 2000 });
    clock.t = 3000;
    pump({ type: "resync_end", current_seq: 0 });
    expect(pings().at(-1)).toEqual({ type: "time_ping", client_t0: 3000 });
    expect(pings()).toHaveLength(3);
  });

  it("takes half the round trip off the offset", async () => {
    const clock = { t: 1000 };
    const { client, pump } = await clockClient(clock);
    pump(welcomeFrame());
    clock.t = 1100;
    pump({ type: "time_pong", client_t0: 1000, server_t: 5050 });
    expect(client.serverNow()).toBe(5100);
  });

  it("ignores a slow sample", async () => {
    const clock = { t: 1000 };
    const { client, pump } = await clockClient(clock);
    pump(welcomeFrame());
    clock.t = 1100;
    pump({ type: "time_pong", client_t0: 1000, server_t: 5050 });
    clock.t = 1201;
    pump({ type: "time_pong", client_t0: 1000, server_t: 9000 });
    expect(client.serverNow()).toBe(5201);
    clock.t = 1200;
    pump({ type: "time_pong", client_t0: 1000, server_t: 9000 });
    expect(client.serverNow()).toBe(9100);
  });

  it("accepts a sample of 20 ms or less however small the best round trip is", async () => {
    const clock = { t: 1000 };
    const { client, pump } = await clockClient(clock);
    pump(welcomeFrame());
    pump({ type: "time_pong", client_t0: 1000, server_t: 5000 }); // best round trip 0 ms
    expect(client.serverNow()).toBe(5000);
    clock.t = 1005;
    pump({ type: "time_pong", client_t0: 1000, server_t: 6000 }); // 5 ms, over twice the best
    expect(client.serverNow()).toBe(6002.5);
  });

  it("accepts the first sample of a new connection whatever its delay", async () => {
    const clock = { t: 1000 };
    const { client, pump, restart } = await clockClient(clock);
    pump(welcomeFrame());
    clock.t = 1100;
    pump({ type: "time_pong", client_t0: 1000, server_t: 5050 });
    await restart();
    pump(welcomeFrame());
    clock.t = 1900;
    pump({ type: "time_pong", client_t0: 1000, server_t: 9000 });
    expect(client.serverNow()).toBe(9450);
  });
});
