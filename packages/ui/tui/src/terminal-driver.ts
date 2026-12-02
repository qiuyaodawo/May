import { PassThrough, type Writable } from "node:stream";
import TerminalEvents from "tty-events";
import { keyStroke, type KeyStroke } from "./keybindings/index.js";
import type { PointerEvent, RenderSize } from "./component.js";
import type { TerminalWriter } from "./renderer.js";
import { TerminalImageSupport } from "./image-support.js";
import { emitKeypressEventsWithEscapeTimeout } from "./readline-compat.js";

/** @experimental */
export interface TerminalInput extends NodeJS.ReadableStream {
  readonly isTTY?: boolean;
  readonly isRaw?: boolean;
  setRawMode?(enabled: boolean): this;
  ref?(): this;
  unref?(): this;
}

/** @experimental */
export interface TerminalOutput extends NodeJS.WritableStream {
  readonly isTTY?: boolean;
  readonly columns?: number;
  readonly rows?: number;
}

/** @experimental */
export interface NodeTerminalDriverOptions {
  readonly input?: TerminalInput;
  readonly output?: TerminalOutput;
  readonly requireTTY?: boolean;
}

type KeyListener = (stroke: KeyStroke) => void;
type ResizeListener = (size: RenderSize) => void;
type PointerListener = (event: PointerEvent) => void;

const BRACKETED_PASTE_START = Buffer.from("\x1b[200~");
const BRACKETED_PASTE_END = Buffer.from("\x1b[201~");
const ESCAPE_PREFIX_TIMEOUT_MS = 25;
const MAX_PASTE_BYTES = 4 * 1024 * 1024;
const PASTE_IDLE_TIMEOUT_MS = 1_500;

/** @experimental */
export class NodeTerminalDriver implements TerminalWriter {
  readonly imageSupport: TerminalImageSupport;
  private readonly input: TerminalInput;
  private readonly output: TerminalOutput;
  private readonly requireTTY: boolean;
  private readonly decodedInput = new PassThrough();
  private readonly pointerInput = new PassThrough();
  private pointerDecoder: TerminalEvents | undefined;
  private readonly inputDecoder = new BracketedPasteDecoder(
    (value) => this.pointerInput.write(value),
    (value) => this.emitPaste(value),
  );
  private readonly keyListeners = new Set<KeyListener>();
  private readonly resizeListeners = new Set<ResizeListener>();
  private readonly pointerListeners = new Set<PointerListener>();
  private started = false;
  private alternateScreen = false;
  private previousRawMode = false;
  private inputWasPaused = true;
  private keypressInitialized = false;
  private bracketedPaste = false;

  constructor(options: NodeTerminalDriverOptions = {}) {
    this.input = options.input ?? process.stdin;
    this.output = options.output ?? process.stdout;
    this.requireTTY = options.requireTTY ?? true;
    this.imageSupport = new TerminalImageSupport(this.output);
    this.imageSupport.onChange(() => {
      for (const listener of this.resizeListeners) listener(this.size);
    });
  }

  get size(): RenderSize {
    return {
      width: Math.max(1, this.output.columns ?? 80),
      height: Math.max(1, this.output.rows ?? 24),
    };
  }

  start(): void {
    if (this.started) return;
    if (this.requireTTY && (this.input.isTTY !== true || this.output.isTTY !== true)) {
      throw new Error("The TUI requires an interactive terminal");
    }
    this.previousRawMode = this.input.isRaw === true;
    this.inputWasPaused = this.input.isPaused();
    if (!this.keypressInitialized) {
      emitKeypressEventsWithEscapeTimeout(this.decodedInput, 30);
      this.keypressInitialized = true;
    }
    this.inputDecoder.reset();
    this.decodedInput.on("keypress", this.handleKeypress);
    this.pointerDecoder = new TerminalEvents(this.pointerInput, this.output as Writable, { timeout: 30 });
    this.pointerDecoder.on("keypress", (key) => this.decodedInput.write(key.sequence));
    this.pointerDecoder.on("unknownSequence", (sequence) => {
      let consumed = false;
      try {
        consumed = this.imageSupport.consume(sequence);
      } catch {
        // Ignore malformed terminal graphics probe responses.
      }
      if (!consumed) this.decodedInput.write(sequence);
    });
    this.pointerDecoder.on("wheel", (event) => {
      if (!this.alternateScreen) return;
      const stroke = keyStroke(event.direction === -1 ? "wheelup" : "wheeldown", {
        ctrl: event.ctrl,
        alt: event.alt,
        shift: event.shift,
      });
      for (const listener of this.keyListeners) listener(stroke);
    });
    this.pointerDecoder.on("mousedown", (event) => this.emitPointer("down", event));
    this.pointerDecoder.on("mousemove", (event) => this.emitPointer("move", event));
    this.pointerDecoder.on("mouseup", (event) => this.emitPointer("up", event));
    this.input.on("data", this.handleData);
    this.output.on("resize", this.handleResize);
    this.input.ref?.();
    this.input.setRawMode?.(true);
    this.input.resume();
    this.write("\x1b[?2004h");
    this.bracketedPaste = true;
    this.started = true;
    process.once("exit", this.handleProcessExit);
    this.imageSupport.query();
  }

  enterAlternateScreen(): void {
    if (this.alternateScreen) return;
    this.write("\x1b[?1049h\x1b[2J\x1b[H\x1b[?1000h\x1b[?1002h\x1b[?1006h");
    this.alternateScreen = true;
  }

  leaveAlternateScreen(): void {
    if (!this.alternateScreen) return;
    this.write("\x1b[?1002l\x1b[?1000l\x1b[?1006l\x1b[0m\x1b[?25h\x1b[?1049l");
    this.alternateScreen = false;
  }

  onKey(listener: KeyListener): () => void {
    this.keyListeners.add(listener);
    return () => this.keyListeners.delete(listener);
  }

  onResize(listener: ResizeListener): () => void {
    this.resizeListeners.add(listener);
    return () => this.resizeListeners.delete(listener);
  }

  onPointer(listener: PointerListener): () => void {
    this.pointerListeners.add(listener);
    return () => this.pointerListeners.delete(listener);
  }

  write(value: string): void {
    this.output.write(value);
  }

  close(): void {
    process.removeListener("exit", this.handleProcessExit);
    if (this.bracketedPaste) {
      this.write("\x1b[?2004l");
      this.bracketedPaste = false;
    }
    if (this.alternateScreen) this.leaveAlternateScreen();
    if (!this.started) return;
    this.inputDecoder.reset();
    this.pointerDecoder?.pause();
    this.pointerDecoder?.removeAllListeners();
    this.pointerDecoder = undefined;
    this.input.removeListener("data", this.handleData);
    this.decodedInput.removeListener("keypress", this.handleKeypress);
    this.output.removeListener("resize", this.handleResize);
    this.input.setRawMode?.(this.previousRawMode);
    if (this.inputWasPaused) this.input.pause();
    this.input.unref?.();
    this.started = false;
  }

  private readonly handleProcessExit = (): void => {
    this.restoreTerminalSync();
  };

  private restoreTerminalSync(): void {
    if (this.bracketedPaste) {
      this.bracketedPaste = false;
      try {
        this.write("\x1b[?2004l");
      } catch {
        // Output stream may already be closed during process exit.
      }
    }
    if (this.alternateScreen) {
      this.alternateScreen = false;
      try {
        this.write("\x1b[?1002l\x1b[?1000l\x1b[?1006l\x1b[0m\x1b[?25h\x1b[?1049l");
      } catch {
        // Output stream may already be closed during process exit.
      }
    }
    if (this.started) {
      this.started = false;
      try {
        this.input.setRawMode?.(this.previousRawMode);
      } catch {
        // Input stream may no longer support raw mode during process exit.
      }
    }
  }

  private readonly handleKeypress = (value: string | undefined, key: NodeKey = {}): void => {
    const stroke = toKeyStroke(value, key);
    for (const listener of this.keyListeners) listener(stroke);
  };

  private readonly handleData = (value: Buffer | string): void => {
    this.inputDecoder.push(value);
  };

  private readonly handleResize = (): void => {
    this.imageSupport.query();
    const size = this.size;
    for (const listener of this.resizeListeners) listener(size);
  };

  private emitPaste(value: string): void {
    if (value === "") return;
    const stroke = keyStroke("paste", { text: value });
    for (const listener of this.keyListeners) listener(stroke);
  }

  private emitPointer(type: PointerEvent["type"], event: TerminalEvents.MouseEvent): void {
    if (!this.alternateScreen) return;
    const pointer: PointerEvent = {
      type,
      x: event.x - 1,
      y: event.y - 1,
      button: event.button === undefined ? -1 : event.button - 1,
      ctrl: event.ctrl,
      alt: event.alt,
      shift: event.shift,
    };
    for (const listener of this.pointerListeners) listener(pointer);
  }
}

interface NodeKey {
  readonly name?: string;
  readonly ctrl?: boolean;
  readonly meta?: boolean;
  readonly shift?: boolean;
}

function toKeyStroke(value: string | undefined, key: NodeKey): KeyStroke {
  if (value === "\n") return keyStroke("j", { ctrl: true });
  const name = key.name ?? value ?? "unknown";
  const printable = value !== undefined && value.length > 0 && key.ctrl !== true && key.meta !== true;
  return keyStroke(name, {
    ctrl: key.ctrl === true,
    alt: key.meta === true && name !== "escape",
    shift: key.shift === true,
    ...(printable ? { text: value } : {}),
  });
}

class BracketedPasteDecoder {
  private pending = Buffer.alloc(0);
  private paste = false;
  private prefixTimer: NodeJS.Timeout | undefined;
  private pasteTimer: NodeJS.Timeout | undefined;

  constructor(
    private readonly onInput: (value: Buffer) => void,
    private readonly onPaste: (value: string) => void,
  ) {}

  push(value: Buffer | string): void {
    this.clearPrefixTimer();
    this.clearPasteTimer();
    const incoming = Buffer.from(value);
    if (this.paste && incoming.length === 1 && incoming[0] === 0x03) {
      const buffered = this.pending;
      this.pending = Buffer.alloc(0);
      this.paste = false;
      if (buffered.length > 0) this.onPaste(buffered.toString("utf8"));
      this.onInput(incoming);
      return;
    }
    this.pending = this.pending.length === 0 ? incoming : Buffer.concat([this.pending, incoming]);
    this.process();
  }

  reset(): void {
    this.clearPrefixTimer();
    this.clearPasteTimer();
    this.pending = Buffer.alloc(0);
    this.paste = false;
  }

  private process(): void {
    while (this.pending.length > 0) {
      const marker = this.paste ? BRACKETED_PASTE_END : BRACKETED_PASTE_START;
      const markerIndex = this.pending.indexOf(marker);
      if (markerIndex >= 0) {
        this.emit(this.pending.subarray(0, markerIndex));
        this.pending = this.pending.subarray(markerIndex + marker.length);
        this.paste = !this.paste;
        continue;
      }

      if (this.paste) {
        if (this.pending.length >= MAX_PASTE_BYTES) {
          const buffered = this.pending.subarray(0, MAX_PASTE_BYTES);
          this.pending = Buffer.alloc(0);
          this.paste = false;
          this.onPaste(buffered.toString("utf8"));
          return;
        }
        this.schedulePasteTimeout();
        return;
      }
      const retained = markerPrefixLength(this.pending, marker);
      const inputEnd = this.pending.length - retained;
      if (inputEnd > 0) this.onInput(this.pending.subarray(0, inputEnd));
      this.pending = this.pending.subarray(inputEnd);
      if (this.pending.length > 0) this.schedulePrefixFlush();
      return;
    }
    if (this.paste) this.schedulePasteTimeout();
  }

  private emit(value: Buffer): void {
    if (value.length === 0) return;
    if (this.paste) this.onPaste(value.toString("utf8"));
    else this.onInput(value);
  }

  private schedulePrefixFlush(): void {
    this.prefixTimer = setTimeout(() => {
      this.prefixTimer = undefined;
      const pending = this.pending;
      this.pending = Buffer.alloc(0);
      if (pending.length > 0) this.onInput(pending);
    }, ESCAPE_PREFIX_TIMEOUT_MS);
    this.prefixTimer.unref?.();
  }

  private schedulePasteTimeout(): void {
    this.clearPasteTimer();
    this.pasteTimer = setTimeout(() => {
      this.pasteTimer = undefined;
      if (!this.paste) return;
      const pending = this.pending;
      this.pending = Buffer.alloc(0);
      this.paste = false;
      if (pending.length > 0) this.onPaste(pending.toString("utf8"));
    }, PASTE_IDLE_TIMEOUT_MS);
    this.pasteTimer.unref?.();
  }

  private clearPrefixTimer(): void {
    if (this.prefixTimer !== undefined) clearTimeout(this.prefixTimer);
    this.prefixTimer = undefined;
  }

  private clearPasteTimer(): void {
    if (this.pasteTimer !== undefined) clearTimeout(this.pasteTimer);
    this.pasteTimer = undefined;
  }
}

function markerPrefixLength(value: Buffer, marker: Buffer): number {
  const maximum = Math.min(value.length, marker.length - 1);
  for (let length = maximum; length > 0; length--) {
    if (value.subarray(value.length - length).equals(marker.subarray(0, length))) {
      return length;
    }
  }
  return 0;
}
