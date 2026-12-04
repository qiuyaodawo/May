import { Dialog, type DialogOptions, type InteractiveComponent } from "@sortedyuan/tui";

interface QueuedModal {
  readonly id?: string;
  readonly priority: number;
  readonly mount: () => Dialog;
  readonly cancel: () => void;
  readonly fail: (error: unknown) => void;
}

interface ModalRequestOptions {
  readonly id?: string;
  readonly priority?: number;
  readonly signal?: AbortSignal;
}

export class ModalDialogHost {
  private readonly queue: QueuedModal[] = [];
  private active: { readonly request: QueuedModal; dialog: Dialog | undefined } | undefined;
  private disposed = false;

  constructor(
    private readonly base: InteractiveComponent,
    private readonly changed: (open: boolean) => void,
  ) {}

  get dialog(): Dialog | undefined {
    return this.active?.dialog;
  }

  request<T>(
    options: () => DialogOptions,
    content: (finish: (value?: T) => void) => InteractiveComponent,
    queue?: ModalRequestOptions,
  ): Promise<T | undefined> {
    if (this.disposed || queue?.signal?.aborted === true) return Promise.resolve(undefined);
    if (queue === undefined && this.active !== undefined) {
      return Promise.reject(new Error("Another dialog is already open"));
    }
    return new Promise<T | undefined>((resolve, reject) => {
      const signal = queue?.signal;
      let settled = false;
      const complete = (deliver: () => void) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", cancel);
        const index = this.queue.indexOf(request);
        if (index >= 0) this.queue.splice(index, 1);
        const active = this.active;
        if (active?.request === request) this.active = undefined;
        deliver();
        if (active?.request === request) {
          active.dialog?.dispose();
          this.present();
        }
      };
      const finish = (value?: T) => complete(() => resolve(value));
      const cancel = () => finish();
      const request: QueuedModal = {
        ...(queue?.id === undefined ? {} : { id: queue.id }),
        priority: queue?.priority ?? 0,
        mount: () => new Dialog(this.base, content(finish), { ...options(), open: true, dismissOnEscape: false }),
        cancel,
        fail: (error) => complete(() => reject(error)),
      };
      const next = this.queue.findIndex((entry) => entry.priority < request.priority);
      this.queue.splice(next < 0 ? this.queue.length : next, 0, request);
      signal?.addEventListener("abort", cancel, { once: true });
      this.present();
    });
  }

  dismiss(id: string): boolean {
    const request = this.active?.request.id === id ? this.active.request : this.queue.find((entry) => entry.id === id);
    if (request === undefined) return false;
    request.cancel();
    return true;
  }

  dispose(): void {
    this.disposed = true;
    this.active?.request.cancel();
    for (const request of this.queue.splice(0)) request.cancel();
  }

  private present(): void {
    if (this.disposed || this.active !== undefined) return;
    const request = this.queue.shift();
    if (request === undefined) {
      this.changed(false);
      return;
    }
    const active = { request, dialog: undefined as Dialog | undefined };
    this.active = active;
    try {
      const dialog = request.mount();
      if (this.active !== active) {
        dialog.dispose();
        return;
      }
      active.dialog = dialog;
      this.changed(true);
    } catch (error) {
      request.fail(error);
    }
  }
}
