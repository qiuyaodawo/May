import { element, icon } from "./dom.js";

export interface ChoiceMenuOption {
  readonly value: string;
  readonly label: string;
}

export interface ChoiceMenuConfig {
  readonly label: string;
  readonly value: string;
  readonly options: readonly ChoiceMenuOption[];
  readonly disabled: boolean;
  readonly onSelect: (value: string) => void;
}

export interface ChoiceMenuHandle {
  readonly root: HTMLElement;
  dispose(): void;
}

/** Accessible borderless dropdown control replacing native <select> in the workbench toolbar. */
export function createChoiceMenu(config: ChoiceMenuConfig): ChoiceMenuHandle {
  const root = element("div", "choice-control");
  const trigger = element("button", "choice-trigger");
  trigger.type = "button";
  trigger.disabled = config.disabled;
  trigger.dataset.value = config.value;
  trigger.setAttribute("role", "combobox");
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-label", config.label);
  trigger.title = config.label;

  const selectedOption = config.options.find((item) => item.value === config.value) ?? config.options[0];
  const labelSpan = element("span", "choice-trigger-label", selectedOption?.label ?? config.value);
  trigger.append(labelSpan, icon("expand"));
  root.append(trigger);

  let menu: HTMLElement | null = null;
  let menuController: AbortController | null = null;
  let optionButtons: HTMLButtonElement[] = [];
  let focusIndex = -1;

  const close = (restoreFocus = false): void => {
    if (!menu) return;
    menuController?.abort();
    menuController = null;
    menu.remove();
    menu = null;
    optionButtons = [];
    focusIndex = -1;
    trigger.setAttribute("aria-expanded", "false");
    trigger.removeAttribute("aria-controls");
    trigger.removeAttribute("aria-activedescendant");
    if (restoreFocus && trigger.isConnected) trigger.focus();
  };

  const setFocused = (index: number): void => {
    if (!optionButtons.length) return;
    focusIndex = (index + optionButtons.length) % optionButtons.length;
    optionButtons.forEach((btn, idx) => {
      btn.classList.toggle("is-focused", idx === focusIndex);
    });
    const activeBtn = optionButtons[focusIndex];
    if (activeBtn) {
      if (activeBtn.id) trigger.setAttribute("aria-activedescendant", activeBtn.id);
      activeBtn.scrollIntoView({ block: "nearest" });
    }
  };

  const choose = (value: string): void => {
    close(true);
    if (value !== config.value) config.onSelect(value);
  };

  const onOutsidePointer = (event: PointerEvent): void => {
    const target = event.target;
    if (!(target instanceof Node)) return;
    if (menu?.contains(target) || trigger.contains(target)) return;
    close(false);
  };

  const onViewportChange = (): void => close(false);

  const onKeyDown = (event: KeyboardEvent): void => {
    if (!menu) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setFocused(focusIndex + 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setFocused(focusIndex - 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      setFocused(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setFocused(optionButtons.length - 1);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      const targetBtn = optionButtons[focusIndex];
      if (targetBtn?.dataset.value !== undefined) choose(targetBtn.dataset.value);
    } else if (event.key === "Tab") {
      close(false);
    }
  };

  const open = (): void => {
    if (config.disabled || menu || !config.options.length) return;
    const listbox = element("div", "choice-menu");
    const listboxId = `choice-listbox-${Math.random().toString(36).slice(2, 9)}`;
    listbox.id = listboxId;
    listbox.setAttribute("role", "listbox");
    listbox.setAttribute("aria-label", config.label);

    optionButtons = config.options.map((opt, idx) => {
      const item = element("button", "choice-option");
      item.id = `${listboxId}-opt-${idx}`;
      item.type = "button";
      item.setAttribute("role", "option");
      item.dataset.value = opt.value;
      const isSelected = opt.value === config.value;
      item.setAttribute("aria-selected", String(isSelected));
      item.append(element("span", "choice-option-label", opt.label));
      if (isSelected) item.append(icon("check"));
      item.addEventListener("click", () => choose(opt.value));
      listbox.append(item);
      return item;
    });

    document.body.append(listbox);
    const triggerRect = trigger.getBoundingClientRect();
    const menuRect = listbox.getBoundingClientRect();
    const left = Math.min(Math.max(8, triggerRect.left), Math.max(8, window.innerWidth - menuRect.width - 8));
    const aboveTop = triggerRect.top - menuRect.height - 6;
    const top =
      aboveTop >= 8
        ? aboveTop
        : Math.min(triggerRect.bottom + 6, Math.max(8, window.innerHeight - menuRect.height - 8));
    listbox.style.left = `${left}px`;
    listbox.style.top = `${top}px`;

    menu = listbox;
    trigger.setAttribute("aria-expanded", "true");
    trigger.setAttribute("aria-controls", listboxId);
    const currentIndex = Math.max(
      0,
      config.options.findIndex((item) => item.value === config.value),
    );
    setFocused(currentIndex);

    menuController = new AbortController();
    const { signal } = menuController;
    window.addEventListener("pointerdown", onOutsidePointer, { capture: true, signal });
    window.addEventListener("keydown", onKeyDown, { capture: true, signal });
    window.addEventListener("resize", onViewportChange, { signal });
  };

  trigger.addEventListener("click", () => {
    if (menu) close(false);
    else open();
  });

  trigger.addEventListener("keydown", (event) => {
    if (menu) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      open();
    }
  });

  return {
    root,
    dispose(): void {
      close(false);
    },
  };
}
