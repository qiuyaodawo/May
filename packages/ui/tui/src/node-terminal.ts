import stringWidth from "string-width";
import { clearLine, cursorTo, moveCursor } from "node:readline";
import { createInterface } from "node:readline/promises";
import { keyStroke, type KeyStroke } from "./keybindings/index.js";
import { PassThrough, type Readable, Writable } from "node:stream";
import { setImmediate as waitImmediate } from "node:timers/promises";
import TerminalEvents from "tty-events";
import { TerminalImageSupport } from "./image-support.js";
import {
  NodeTerminalSuggestions,
  type TerminalSuggestion,
  type TerminalSuggestionProvider,
} from "./node-terminal-suggestions.js";
import { readlineHistory } from "./readline-compat.js";
import type { TerminalInput } from "./terminal-driver.js";

export type { TerminalSuggestion, TerminalSuggestionProvider };

/** @experimental */
export interface TerminalQuestionOptions {
  readonly signal?: AbortSignal;
  /** 在交互终端中按 Esc 时调用；调用方可以通过 signal 取消当前问题。 */
  readonly onEscape?: () => void;
  /** 隐藏输入字符，隔离输入历史；需要交互终端，禁止使用 suggestions。 */
  readonly password?: boolean;
  /** Keep this answer in interactive input history. */
  readonly history?: boolean;
  /** Live suggestions displayed while editing this answer in an interactive TTY. */
  readonly suggestions?: TerminalSuggestionProvider;
}

/**
 * Line-oriented terminal I/O used by prompt-driven applications.
 *
 * This is separate from {@link NodeTerminalDriver}, which owns raw input and
 * retained full-screen rendering.
 * @experimental
 */
export interface TerminalIO {
  readonly imageSupport?: TerminalImageSupport;
  readonly colors?: boolean;
  readonly interactive?: boolean;
  question(prompt: string, options?: TerminalQuestionOptions): Promise<string>;
  /** 更新当前问题的提示文字，保留输入内容和光标。 */
  updatePrompt?(prompt: string): void;
  /** Read one normalized key while no line question is active. */
  readKey?(options?: { readonly signal?: AbortSignal }): Promise<KeyStroke>;
  /** Render a temporary full-screen view. */
  renderView?(text: string): void;
  /** Close the temporary view and restore the previous terminal contents. */
  closeView?(): void;
  addHistory?(value: string): void;
  write(text: string): void;
  onInterrupt?(listener: () => void): () => void;
  close(): void | Promise<void>;
}

/** @experimental */
export interface NodeTerminalOptions {
  readonly input?: NodeJS.ReadableStream;
  readonly output?: NodeJS.WritableStream & {
    readonly isTTY?: boolean;
    readonly columns?: number;
  };
  readonly colors?: boolean;
}

/**
 * Create a readline-backed, line-oriented Node terminal adapter.
 * @experimental
 */
export function createNodeTerminal(options: NodeTerminalOptions = {}): TerminalIO {
  const source: TerminalInput = options.input ?? process.stdin;
  source.ref?.();
  const output = options.output ?? process.stdout;
  const interactive = output.isTTY === true;
  const imageSupport = new TerminalImageSupport(output);
  const filtered = interactive && imageSupport.protocol === "sixel" ? new PassThrough() : undefined;
  const input: NodeJS.ReadableStream = filtered ?? source;
  const reports = filtered ? new TerminalEvents(source as Readable, output as Writable, { timeout: 100 }) : undefined;
  const endFilteredInput = () => filtered?.end();
  if (filtered && reports) {
    const terminalSource = source as NodeJS.ReadStream;
    Object.assign(filtered, {
      isTTY: terminalSource.isTTY,
      setRawMode: (enabled: boolean) => terminalSource.setRawMode?.(enabled),
    });
    reports.on("keypress", (key) => filtered.write(key.sequence));
    reports.on("paste", (text) => filtered.write(`\x1b[200~${text}\x1b[201~`));
    reports.on("unknownSequence", (sequence) => {
      let consumed = false;
      try {
        consumed = imageSupport.consume(sequence);
      } catch {
        // Ignore malformed terminal graphics probe responses.
      }
      if (!consumed) filtered.write(sequence);
    });
    source.on("end", endFilteredInput);
  }
  const historySize = 200;
  let passwordActive = false;
  let viewActive = false;
  let keyInputActive = false;
  const readlineOutput = new Writable({
    write(chunk, encoding, callback) {
      if (!passwordActive && !viewActive && !keyInputActive) output.write(chunk, encoding);
      callback();
    },
  });
  Object.defineProperties(readlineOutput, {
    isTTY: { get: () => output.isTTY },
    columns: { get: () => output.columns },
  });
  const lifetime = new AbortController();
  const interruptListeners = new Set<() => void>();
  const onReadlineClose = () => lifetime.abort(new Error("Terminal closed"));
  const createReadline = (size: number) =>
    createInterface({
      input,
      output: readlineOutput,
      terminal: interactive,
      historySize: size,
      removeHistoryDuplicates: true,
      escapeCodeTimeout: 100,
    })
      .on("SIGINT", () => {
        for (const listener of interruptListeners) listener();
      })
      .on("close", onReadlineClose);
  let readline = createReadline(historySize);
  let history = readlineHistory(readline);
  const replaceReadline = async (size: number) => {
    readline.removeListener("close", onReadlineClose);
    // 等待输入完成暂停，再恢复读取和终端模式。
    input.pause();
    await waitImmediate();
    readline.close();
    if (closed || lifetime.signal.aborted) return;
    readline = createReadline(size);
    history = readlineHistory(readline);
  };
  let activePrompt: string | undefined;
  let activeEscape: (() => void) | undefined;
  let activeKeyRead: KeyRead | undefined;
  let suppressInterrupt = false;
  let closed = false;
  let questionReserved = false;
  const inputWaiters = new Set<() => void>();
  const wakeInputWaiters = () => {
    for (const wake of [...inputWaiters]) wake();
  };
  const waitForInput = async (signal?: AbortSignal): Promise<void> => {
    while (activePrompt !== undefined || activeKeyRead !== undefined || viewActive || questionReserved) {
      if (closed) throw new Error("Terminal closed");
      signal?.throwIfAborted();
      await new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          inputWaiters.delete(wake);
          signal?.removeEventListener("abort", abort);
        };
        const wake = () => {
          cleanup();
          resolve();
        };
        const abort = () => {
          cleanup();
          reject(abortError(signal?.reason));
        };
        inputWaiters.add(wake);
        signal?.addEventListener("abort", abort, { once: true });
      });
    }
    if (closed) throw new Error("Terminal closed");
    signal?.throwIfAborted();
    questionReserved = true;
  };

  const inputColumn = (): number => {
    const prompt = activePrompt?.replace(/^\r?\n/u, "") ?? "";
    return stringWidth(prompt) + stringWidth(readline.line.slice(0, readline.cursor));
  };

  const suggestions = new NodeTerminalSuggestions({
    interactive,
    output,
    isClosed: () => closed,
    hasActivePrompt: () => activePrompt !== undefined,
    getLine: () => readline.line,
    getInputColumn: inputColumn,
    replaceLine: (value) => {
      readline.write(undefined, { ctrl: true, name: "u" });
      readline.write(value);
    },
    onFatalError: (error) => lifetime.abort(error),
  });

  const onKeypress = (value: string | undefined, key: NodeKey = {}): void => {
    if (activeKeyRead !== undefined) {
      const read = activeKeyRead;
      activeKeyRead = undefined;
      read.cleanup();
      if (key.ctrl === true && key.name === "c") {
        suppressInterrupt = true;
        setImmediate(() => (suppressInterrupt = false));
      }
      read.resolve(toKeyStroke(value, key));
      wakeInputWaiters();
      queueMicrotask(() => {
        if (!closed && !questionReserved && activePrompt === undefined) {
          readline.write(undefined, { ctrl: true, name: "u" });
        }
        keyInputActive = activeKeyRead !== undefined;
      });
      return;
    }
    if (activePrompt === undefined) return;
    if (key.name === "escape" && activeEscape !== undefined) {
      activeEscape();
      return;
    }
    if (key.name === "tab" && suggestions.hasProvider) {
      const line = readline.line;
      const completed = suggestions.complete(line);
      const expected = readline.line;
      queueMicrotask(() => {
        if (readline.line === `${expected}\t`) {
          readline.write(undefined, { ctrl: true, name: "u" });
          readline.write(expected);
        }
        suggestions.scheduleTabRefresh(!completed, line);
      });
      return;
    }
    if (key.name === "return" || key.name === "enter" || (key.ctrl === true && key.name === "c")) {
      suggestions.cancelPending();
      return;
    }
    queueMicrotask(() => {
      suggestions.scheduleRefresh();
    });
  };
  if (interactive) input.prependListener("keypress", onKeypress);
  const updateImageSize = () => {
    imageSupport.query();
    readlineOutput.emit("resize");
  };
  output.on("resize", updateImageSize);

  const restoreViewOnExit = (): void => {
    if (!viewActive) return;
    viewActive = false;
    try {
      output.write("\x1b[?1049l");
    } catch {
      // Output stream may already be closed during process exit.
    }
  };

  return {
    imageSupport,
    colors: options.colors ?? interactive,
    interactive,
    async question(prompt, questionOptions = {}) {
      const signal =
        questionOptions.signal === undefined
          ? lifetime.signal
          : AbortSignal.any([lifetime.signal, questionOptions.signal]);
      if (activePrompt !== undefined || activeKeyRead !== undefined || viewActive || questionReserved)
        await waitForInput(signal);
      try {
        if (closed) throw new Error("Terminal closed");
        signal.throwIfAborted();
        if (questionOptions.password && (!interactive || (source as NodeJS.ReadStream).isTTY !== true)) {
          throw new Error("Password input requires an interactive terminal");
        }
        if (questionOptions.password && questionOptions.suggestions !== undefined) {
          throw new Error("Password input does not support suggestions");
        }
      } catch (error) {
        questionReserved = false;
        wakeInputWaiters();
        throw error;
      }
      const previousHistory =
        interactive && (questionOptions.history === false || questionOptions.password) ? [...history] : undefined;
      passwordActive = questionOptions.password === true;
      if (passwordActive) {
        // 密码使用独立 readline，输入历史和删除缓冲区随问题结束清除。
        questionReserved = true;
        await replaceReadline(0);
        output.write(prompt);
      }
      activePrompt = prompt;
      activeEscape = questionOptions.onEscape;
      questionReserved = false;
      suggestions.beginQuestion(questionOptions.suggestions);
      try {
        return await readline.question(prompt, { signal });
      } finally {
        if (passwordActive) {
          if (!closed && !lifetime.signal.aborted) await replaceReadline(historySize);
          output.write("\n");
          passwordActive = false;
        }
        suggestions.endQuestion();
        activePrompt = undefined;
        activeEscape = undefined;
        wakeInputWaiters();
        if (previousHistory !== undefined) {
          history.splice(0, history.length, ...previousHistory);
        }
      }
    },
    updatePrompt(prompt) {
      if (activePrompt === undefined) return;
      suggestions.erase();
      activePrompt = prompt;
      readline.setPrompt(prompt.replace(/^\r?\n/u, ""));
      if (interactive) readline.prompt(true);
      if (passwordActive) {
        clearLine(output, 0);
        cursorTo(output, 0);
        output.write(prompt);
      }
      suggestions.draw();
    },
    readKey({ signal } = {}) {
      signal = signal === undefined ? lifetime.signal : AbortSignal.any([lifetime.signal, signal]);
      if (!interactive) {
        return Promise.reject(new Error("Key input requires an interactive terminal"));
      }
      if (activePrompt !== undefined || activeKeyRead !== undefined || questionReserved) {
        return Promise.reject(new Error("The terminal input is already active"));
      }
      if (signal?.aborted) return Promise.reject(abortError(signal.reason));
      return new Promise<KeyStroke>((resolve, reject) => {
        const onAbort = () => {
          if (activeKeyRead !== read) return;
          activeKeyRead = undefined;
          keyInputActive = false;
          read.cleanup();
          reject(abortError(signal?.reason));
          wakeInputWaiters();
        };
        const read: KeyRead = {
          resolve,
          reject,
          cleanup: () => signal?.removeEventListener("abort", onAbort),
        };
        activeKeyRead = read;
        keyInputActive = true;
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    },
    renderView(text) {
      if (!interactive) {
        output.write(text);
        return;
      }
      if (!viewActive) {
        output.write("\x1b[?1049h");
        viewActive = true;
        process.once("exit", restoreViewOnExit);
      }
      output.write(`\x1b[2J\x1b[H${text}`);
    },
    closeView() {
      if (!viewActive) return;
      process.removeListener("exit", restoreViewOnExit);
      output.write("\x1b[?1049l");
      viewActive = false;
      wakeInputWaiters();
    },
    addHistory(value) {
      if (!interactive) return;
      const entry = value.replace(/\r?\n/gu, " ").trim();
      if (entry === "") return;
      const existing = history.indexOf(entry);
      if (existing >= 0) history.splice(existing, 1);
      history.unshift(entry);
      if (history.length > historySize) {
        history.splice(historySize);
      }
    },
    write(text) {
      if (!interactive || activePrompt === undefined) {
        output.write(text);
        return;
      }

      suggestions.erase();
      const line = passwordActive ? "" : readline.line;
      const position = passwordActive ? 0 : readline.cursor;
      clearLine(output, 0);
      cursorTo(output, 0);
      const update = text.replace(/^\r?\n/u, "");
      output.write(update);
      if (update !== "" && !update.endsWith("\n")) output.write("\n");
      output.write(`${activePrompt.replace(/^\r?\n/u, "")}${line}`);
      const trailing = stringWidth(line.slice(position));
      if (trailing > 0) moveCursor(output, -trailing, 0);
      suggestions.draw();
    },
    onInterrupt(listener) {
      const wrapped = () => {
        if (suppressInterrupt) {
          suppressInterrupt = false;
          return;
        }
        listener();
      };
      interruptListeners.add(wrapped);
      return () => {
        interruptListeners.delete(wrapped);
      };
    },
    async close() {
      closed = true;
      lifetime.abort(new Error("Terminal closed"));
      wakeInputWaiters();
      activeKeyRead?.reject(new Error("Terminal closed"));
      activeKeyRead?.cleanup();
      activeKeyRead = undefined;
      process.removeListener("exit", restoreViewOnExit);
      if (viewActive) {
        output.write("\x1b[?1049l");
        viewActive = false;
      }
      if (interactive) input.removeListener("keypress", onKeypress);
      readline.close();
      interruptListeners.clear();
      output.removeListener("resize", updateImageSize);
      reports?.pause();
      reports?.removeAllListeners();
      source.removeListener("end", endFilteredInput);
      filtered?.destroy();
      source.unref?.();
      await suggestions.close();
    },
  };
}

interface NodeKey {
  readonly name?: string;
  readonly ctrl?: boolean;
  readonly meta?: boolean;
  readonly shift?: boolean;
}

interface KeyRead {
  readonly resolve: (stroke: KeyStroke) => void;
  readonly reject: (error: Error) => void;
  readonly cleanup: () => void;
}

function toKeyStroke(value: string | undefined, key: NodeKey): KeyStroke {
  const name = key.name ?? value ?? "unknown";
  const standaloneEscape = name === "escape";
  const printable = value !== undefined && value.length > 0 && key.ctrl !== true && key.meta !== true;
  return keyStroke(name, {
    ctrl: key.ctrl === true,
    alt: key.meta === true && !standaloneEscape,
    shift: key.shift === true,
    ...(printable ? { text: value } : {}),
  });
}

function abortError(reason: unknown): Error {
  const error = new Error(typeof reason === "string" ? reason : "The operation was aborted");
  error.name = "AbortError";
  return error;
}
