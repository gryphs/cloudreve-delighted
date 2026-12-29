// The server sends invalidations only. Re-read each affected view through
// its normal API, including after any gap in the stream.
export const fileEventProtocol = "cloudreve.file-events.v1";
const kinds = ["files", "discussion", "shares", "received", "starred", "recent", "pins", "storage", "links"] as const;
export type FileChange = {
  kind: (typeof kinds)[number] | "resync" | "revoked";
  root?: string;
};
type Ticket = (signal: AbortSignal) => Promise<string | undefined>;
type Notify = (changes: FileChange[]) => void;

const heartbeatTimeout = 65000;
const retryLimit = 30000;
const fallbackInterval = 30000;

export class FileEventConnection {
  private socket?: WebSocket;
  private request?: AbortController;
  private retry?: number;
  private fallback?: number;
  private watchdog?: number;
  private attempts = 0;
  private lastMessage = 0;
  private running = false;
  private ready = false;
  private sequence = 0;
  private roots = new Set<string>();
  private watches = new Map<number, string>();

  constructor(
    private ticket: Ticket,
    private notify: Notify,
    private endpoint: string,
  ) {}

  start() {
    if (this.running) return;
    this.running = true;
    window.addEventListener("online", this.resume);
    window.addEventListener("offline", this.disconnect);
    window.addEventListener("pagehide", this.disconnect);
    window.addEventListener("pageshow", this.onPageShow);
    document.addEventListener("visibilitychange", this.onVisibility);
    void this.connect();
  }

  stop() {
    this.running = false;
    window.removeEventListener("online", this.resume);
    window.removeEventListener("offline", this.disconnect);
    window.removeEventListener("pagehide", this.disconnect);
    window.removeEventListener("pageshow", this.onPageShow);
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.disconnect();
    this.clearFallback();
  }

  setRoots(roots: string[]) {
    this.roots = new Set(roots);
    if (!this.ready) return;
    for (const [watch, root] of this.watches) {
      if (!this.roots.has(root)) {
        this.watches.delete(watch);
        this.send({ type: "unsubscribe", watch });
      }
    }
    const current = new Set(this.watches.values());
    for (const uri of this.roots) {
      if (!this.ready || current.has(uri) || this.watches.size >= 8) continue;
      const watch = ++this.sequence;
      this.watches.set(watch, uri);
      this.send({ type: "subscribe", watch, uri });
    }
  }

  private send(command: { type: string; watch: number; uri?: string }) {
    try {
      this.socket?.send(JSON.stringify(command));
    } catch {
      this.failed();
    }
  }

  private connect = async () => {
    if (!this.running || this.request || this.socket || !navigator.onLine) return;
    if (typeof WebSocket === "undefined") {
      this.startFallback();
      return;
    }
    const request = new AbortController();
    this.request = request;
    this.watchdog = window.setTimeout(this.failed, 15000);
    try {
      const ticket = await this.ticket(request.signal);
      if (request.signal.aborted) return;
      this.request = undefined;
      if (!ticket) {
        this.stop();
        return;
      }
      const url = new URL(this.endpoint, window.location.href);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      const socket = new WebSocket(url, [fileEventProtocol, "ticket." + ticket]);
      this.socket = socket;
      socket.onmessage = (event) => {
        if (this.socket !== socket) return;
        try {
          this.message(JSON.parse(event.data));
        } catch {
          this.failed();
        }
      };
      socket.onclose = (event) => {
        if (this.socket !== socket) return;
        if (event.code === 4003) this.stop();
        else this.failed();
      };
      socket.onerror = () => {
        if (this.socket === socket) this.failed();
      };
    } catch {
      if (!request.signal.aborted) this.failed();
    }
  };

  private message(frame: {
    type: string;
    watch?: number;
    changes?: { kind: (typeof kinds)[number]; watch?: number }[];
  }) {
    this.lastMessage = Date.now();
    window.clearTimeout(this.watchdog);
    this.watchdog = window.setTimeout(this.failed, heartbeatTimeout);
    if (frame.type === "ready") {
      this.ready = true;
      this.attempts = 0;
      this.clearFallback();
      this.setRoots([...this.roots]);
      this.notify([{ kind: "resync" }]);
      return;
    }
    if (!this.ready || frame.type === "heartbeat") return;
    if (frame.type === "subscribed" || frame.type === "revoked") {
      const root = this.watches.get(frame.watch!);
      if (!root) return;
      if (frame.type === "revoked") this.watches.delete(frame.watch!);
      this.notify([{ kind: frame.type === "revoked" ? "revoked" : "resync", root }]);
    } else if (frame.type === "changed" && Array.isArray(frame.changes)) {
      const changes: FileChange[] = [];
      for (const change of frame.changes) {
        const root = change.watch ? this.watches.get(change.watch) : undefined;
        if (change.watch && !root) continue;
        if (kinds.includes(change.kind)) changes.push({ kind: change.kind, root });
      }
      if (changes.length) this.notify(changes);
    } else if (frame.type === "resync") {
      this.resync();
    }
  }

  private disconnect = () => {
    window.clearTimeout(this.retry);
    window.clearTimeout(this.watchdog);
    this.request?.abort();
    this.request = undefined;
    this.ready = false;
    this.watches.clear();
    const socket = this.socket;
    this.socket = undefined;
    socket?.close();
  };

  private failed = () => {
    this.disconnect();
    if (!this.running) return;
    this.startFallback();
    const delay = Math.min(retryLimit, 1000 * 2 ** Math.min(this.attempts++, 5));
    this.retry = window.setTimeout(this.connect, delay * (0.8 + Math.random() * 0.2));
  };

  private startFallback() {
    if (this.fallback === undefined) {
      this.fallback = window.setInterval(() => {
        if (!document.hidden && navigator.onLine) this.resync();
      }, fallbackInterval);
    }
  }

  private clearFallback() {
    window.clearInterval(this.fallback);
    this.fallback = undefined;
  }

  private resync() {
    this.notify([{ kind: "resync" }, ...Array.from(this.roots, (root) => ({ kind: "resync" as const, root }))]);
  }

  private onPageShow = (event: PageTransitionEvent) => {
    if (event.persisted) this.resume();
  };

  private onVisibility = () => {
    if (!document.hidden) this.resume();
  };

  private resume = () => {
    if (!this.running || !navigator.onLine) return;
    if (this.ready && Date.now() - this.lastMessage < heartbeatTimeout) {
      this.resync();
      return;
    }
    this.disconnect();
    this.resync();
    void this.connect();
  };
}
