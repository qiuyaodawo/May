import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import open from "open";
import { AsyncEventQueue, isStreamingMayEvent } from "@sortedyuan/may/core";
import type { MaybeCodeController } from "./controller.js";
import type { MaybeCodeEvent } from "./events.js";
import { createMaybeCodeWebHost, startMaybeCodeWebServer } from "./web-ui.js";

const LOGIN_LAUNCH_CLEANUP_MS = 60_000;

function eventQueue() {
  return new AsyncEventQueue<MaybeCodeEvent>({
    maxBufferedValues: 1024,
    isDroppable: (event) =>
      event.type === "mcp.resource.updated" || (event.type === "run.event" && isStreamingMayEvent(event.event)),
  });
}

export class MaybeCodeTerminalWeb {
  private readonly terminalEvents = eventQueue();
  private readonly webEvents = eventQueue();
  private readonly host;
  private readonly relay: Promise<void>;
  private readonly launchDirs = new Set<string>();
  private readonly launchTimers = new Set<NodeJS.Timeout>();
  private failure: unknown;
  private starting: ReturnType<typeof startMaybeCodeWebServer> | undefined;
  private closing: Promise<void> | undefined;
  readonly events: AsyncIterable<MaybeCodeEvent>;

  constructor(
    private readonly app: MaybeCodeController,
    private readonly exit?: () => void,
    private readonly openTarget: (target: string) => Promise<unknown> = open,
  ) {
    this.host = createMaybeCodeWebHost(app, { events: this.webEvents, closeApplication: false, terminal: true });
    this.events = this.readTerminalEvents();
    this.relay = this.forwardEvents().catch((error) => {
      this.failure = error;
    });
  }

  private async forwardEvents(): Promise<void> {
    try {
      for await (const event of this.app.events) {
        this.terminalEvents.push(event);
        this.webEvents.push(event);
      }
    } catch (error) {
      this.failure = error;
      throw error;
    } finally {
      this.terminalEvents.close();
      this.webEvents.close();
    }
  }

  private async *readTerminalEvents(): AsyncIterable<MaybeCodeEvent> {
    for await (const event of this.terminalEvents) yield event;
    if (this.failure !== undefined) throw this.failure;
  }

  async open(): Promise<string> {
    const server = await this.startServer();
    const url = server.createLoginUrl();
    const dir = await mkdtemp(join(tmpdir(), "maybecode-web-login-"));
    await chmod(dir, 0o700);
    const launchPath = join(dir, "login.html");
    const html = `<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url=${url}"><title>MaybeCode</title>`;
    await writeFile(launchPath, html, { flag: "wx", mode: 0o600 });
    this.launchDirs.add(dir);
    try {
      await this.openTarget(launchPath);
    } catch {
      this.launchDirs.delete(dir);
      await rm(dir, { recursive: true, force: true });
      throw new Error("无法打开默认浏览器，请检查系统浏览器设置后重新执行 /web。");
    }
    const timer = setTimeout(() => {
      this.launchTimers.delete(timer);
      this.launchDirs.delete(dir);
      void rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }, LOGIN_LAUNCH_CLEANUP_MS);
    timer.unref();
    this.launchTimers.add(timer);
    return server.url;
  }

  async startServer(): ReturnType<typeof startMaybeCodeWebServer> {
    if (this.closing) throw new Error("MaybeCode 正在关闭。");
    this.starting ??= startMaybeCodeWebServer(this.host, {
      token: randomBytes(32).toString("base64url"),
      port: 0,
      browserLogin: true,
      exit: () => {
        if (this.exit) this.exit();
        else this.beginClose();
      },
    });
    const server = await this.starting;
    if (this.closing) throw new Error("MaybeCode 正在关闭。");
    return server;
  }

  close(): Promise<void> {
    this.beginClose();
    const closing = this.closing;
    if (!closing) throw new Error("Terminal web shutdown did not start");
    return closing.then(() => {
      if (this.failure !== undefined) throw this.failure;
    });
  }

  private beginClose(): void {
    this.closing ??= this.closeOwnedResources().catch((error) => {
      this.failure = error;
    });
  }

  private async closeOwnedResources(): Promise<void> {
    for (const timer of this.launchTimers) clearTimeout(timer);
    this.launchTimers.clear();
    const dirs = [...this.launchDirs];
    this.launchDirs.clear();
    const results = await Promise.allSettled([
      this.app.close(),
      this.starting ? this.starting.then((server) => server.close()) : this.host.close(),
      ...dirs.map((dir) => rm(dir, { recursive: true, force: true })),
    ]);
    await this.relay;
    const failures = results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []));
    if (this.failure !== undefined) failures.push(this.failure);
    if (failures.length) throw new AggregateError(failures, "关闭 MaybeCode 时发生错误。");
  }
}
