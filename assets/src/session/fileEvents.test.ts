import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileEventConnection, fileEventProtocol } from "./fileEvents";

const root = "cloudreve://link:secret@share";
const endpoint = "/api/v4/file/events/ws";

class Socket {
  static opened: Socket[] = [];
  onmessage?: (event: { data: string }) => void;
  onerror?: () => void;
  onclose?: (event: { code: number }) => void;
  send = vi.fn();
  close = vi.fn();
  constructor(
    public url: URL,
    public protocols: string[],
  ) {
    Socket.opened.push(this);
  }
  message(data: unknown) {
    this.onmessage?.({ data: JSON.stringify(data) });
  }
}

describe("browser file events", () => {
  const notify = vi.fn();
  const ticket = vi.fn<(signal: AbortSignal) => Promise<string | undefined>>();
  let client: FileEventConnection;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", Socket);
    vi.spyOn(Math, "random").mockReturnValue(0);
    Socket.opened = [];
    notify.mockReset();
    ticket.mockReset().mockResolvedValue("nonce");
    client = new FileEventConnection(ticket, notify, endpoint);
  });

  afterEach(() => {
    client.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("only sends share credentials after authentication and ignores stale watch IDs", async () => {
    client.setRoots([root, root]);
    client.start();
    client.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(ticket).toHaveBeenCalledOnce();
    const [socket] = Socket.opened;
    expect(socket.url.pathname).toBe(endpoint);
    expect(socket.url.search).toBe("");
    expect(socket.protocols).toEqual([fileEventProtocol, "ticket.nonce"]);
    expect(socket.send).not.toHaveBeenCalled();
    socket.message({ type: "ready" });
    expect(socket.send).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ type: "subscribe", watch: 1, uri: root }));
    socket.message({ type: "subscribed", watch: 1 });
    expect(notify).toHaveBeenLastCalledWith([{ kind: "resync", root }]);
    socket.message({ type: "changed", changes: [{ kind: "files", watch: 1 }, { kind: "recent" }] });
    expect(notify).toHaveBeenLastCalledWith([{ kind: "files", root }, { kind: "recent" }]);
    client.setRoots([]);
    expect(socket.send).toHaveBeenLastCalledWith(JSON.stringify({ type: "unsubscribe", watch: 1 }));
    notify.mockClear();
    socket.message({ type: "changed", changes: [{ kind: "files", watch: 1 }, { kind: "unknown" }] });
    expect(notify).not.toHaveBeenCalled();
    client.setRoots([root]);
    socket.message({ type: "revoked", watch: 2 });
    expect(notify).toHaveBeenCalledExactlyOnceWith([{ kind: "revoked", root }]);
  });

  it("uses a fresh ticket after loss and resyncs without accepting late messages from the old socket", async () => {
    client.start();
    await vi.advanceTimersByTimeAsync(0);
    const [first] = Socket.opened;
    first.message({ type: "ready" });
    ticket.mockResolvedValue("second");
    first.onerror?.();
    first.onclose?.({ code: 1006 });
    await vi.advanceTimersByTimeAsync(799);
    expect(ticket).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(Socket.opened).toHaveLength(2);
    const second = Socket.opened[1];
    expect(second.protocols).toEqual([fileEventProtocol, "ticket.second"]);
    first.message({ type: "changed", changes: [{ kind: "files" }] });
    second.message({ type: "ready" });
    expect(notify.mock.calls).toEqual([[[{ kind: "resync" }]], [[{ kind: "resync" }]]]);
    second.message({ type: "heartbeat" });
    await vi.advanceTimersByTimeAsync(65000);
    expect(second.close).toHaveBeenCalledOnce();
  });

  it("backs off and refreshes visible views on prolonged failure, then stops fallback on recovery", async () => {
    ticket.mockRejectedValue(new Error("offline"));
    client.start();
    await vi.advanceTimersByTimeAsync(30001);
    expect(ticket.mock.calls.length).toBeLessThan(9);
    expect(notify).toHaveBeenCalledExactlyOnceWith([{ kind: "resync" }]);
    ticket.mockResolvedValue("new");
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);
    Socket.opened[0].message({ type: "ready" });
    notify.mockClear();
    await vi.advanceTimersByTimeAsync(31000);
    expect(notify).not.toHaveBeenCalled();
    document.dispatchEvent(new Event("visibilitychange"));
    expect(notify).toHaveBeenCalledExactlyOnceWith([{ kind: "resync" }]);
  });

  it("does not poll after disablement or reconnect after logout", async () => {
    client.start();
    await vi.advanceTimersByTimeAsync(0);
    Socket.opened[0].onclose?.({ code: 4003 });
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(120000);
    expect(ticket).toHaveBeenCalledOnce();
    expect(notify).not.toHaveBeenCalled();
    client.start();
    client.stop();
    await vi.advanceTimersByTimeAsync(120000);
    expect(ticket.mock.calls.at(-1)?.[0].aborted).toBe(true);
    expect(Socket.opened).toHaveLength(1);
  });

  it("does not connect to a server that declined a ticket", async () => {
    ticket.mockResolvedValue(undefined);
    client.start();
    await vi.advanceTimersByTimeAsync(120000);
    expect(ticket).toHaveBeenCalledOnce();
    expect(Socket.opened).toEqual([]);
    expect(notify).not.toHaveBeenCalled();
  });
});
