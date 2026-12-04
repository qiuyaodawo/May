import { element } from "../dom.js";

let nextFieldId = 0;

/** @experimental */
export interface FormFieldOptions {
  readonly label: string;
  readonly id?: string;
  readonly className?: string;
  readonly labelClassName?: string;
  readonly controlClassName?: string;
  readonly kind?: "input" | "textarea" | "select";
  readonly type?: string;
  readonly value?: string;
  readonly placeholder?: string;
  readonly required?: boolean;
  readonly readOnly?: boolean;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly min?: string;
  readonly max?: string;
  readonly rows?: number;
  readonly autocomplete?: AutoFill;
  readonly options?: ReadonlyArray<readonly [string, string]>;
}

/** @experimental */
export interface FormFieldHandle<
  T extends HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement = HTMLInputElement,
> {
  readonly root: HTMLLabelElement;
  readonly control: T;
  setHidden(hidden: boolean): void;
}

/**
 * Accessible form field primitive pairing a `<label>` with an `<input>`, `<textarea>`, or `<select>`.
 * @experimental
 */
export function createFormField(
  options: FormFieldOptions & { readonly kind: "textarea" },
): FormFieldHandle<HTMLTextAreaElement>;
export function createFormField(
  options: FormFieldOptions & { readonly kind: "select" },
): FormFieldHandle<HTMLSelectElement>;
export function createFormField(
  options: FormFieldOptions & { readonly kind?: "input" },
): FormFieldHandle<HTMLInputElement>;
export function createFormField(
  options: FormFieldOptions,
): FormFieldHandle<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement> {
  const id = options.id ?? `may-field-${++nextFieldId}`;
  const root = element("label", options.labelClassName ?? "field-label");
  if (options.className) root.classList.add(...options.className.split(/\s+/u).filter(Boolean));
  root.htmlFor = id;
  root.append(document.createTextNode(options.label));

  let control: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  if (options.kind === "textarea") {
    const textarea = element("textarea", options.controlClassName ?? "token-input");
    textarea.rows = options.rows ?? 5;
    if (options.placeholder !== undefined) textarea.placeholder = options.placeholder;
    if (options.required !== undefined) textarea.required = options.required;
    if (options.readOnly !== undefined) textarea.readOnly = options.readOnly;
    if (options.maxLength !== undefined) textarea.maxLength = options.maxLength;
    textarea.value = options.value ?? "";
    control = textarea;
  } else if (options.kind === "select") {
    const select = element("select", options.controlClassName ?? "");
    for (const [value, text] of options.options ?? []) {
      const option = element("option", "", text);
      option.value = value;
      select.append(option);
    }
    if (options.value !== undefined) select.value = options.value;
    control = select;
  } else {
    const input = element("input", options.controlClassName ?? "token-input");
    if (options.type !== undefined) input.type = options.type;
    if (options.placeholder !== undefined) input.placeholder = options.placeholder;
    if (options.required !== undefined) input.required = options.required;
    if (options.readOnly !== undefined) input.readOnly = options.readOnly;
    if (options.minLength !== undefined) input.minLength = options.minLength;
    if (options.maxLength !== undefined) input.maxLength = options.maxLength;
    if (options.min !== undefined) input.min = options.min;
    if (options.max !== undefined) input.max = options.max;
    if (options.autocomplete !== undefined) input.autocomplete = options.autocomplete;
    input.value = options.value ?? "";
    control = input;
  }

  control.id = id;
  control.setAttribute("aria-label", options.label);
  root.append(control);

  return {
    root,
    control,
    setHidden(hidden: boolean) {
      root.hidden = hidden;
    },
  };
}
