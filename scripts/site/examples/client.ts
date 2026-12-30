/**
 * Lets people change and run the examples of the guides, right where they are.
 *
 * Without this, the page has the code and a picture of the result, as on GitHub. The library is only loaded when
 * somebody runs an example.
 */

import { tokensOf } from "../highlight.ts";
import type { Answer, Order } from "./messages.ts";
import { joinProgram, programOf } from "./program.ts";

/** What `build.ts` puts here: the names that each package exports, and its file. All files are beside this one */
declare const PACKAGES: Record<string, { file: string; names: string[] }>;
declare const WORKER: string;

/** Nobody can tell whether a program ends at all, and one that does not would fill the memory */
const MAX_SECONDS = 10;
/** So long after the last key, an example runs again */
const PAUSE = 400;

const names = Object.fromEntries(
  Object.entries(PACKAGES).map(([name, item]) => [name, item.names]),
);
const places = Object.fromEntries(
  Object.entries(PACKAGES).map(([name, { file }]) => [name, new URL(file, import.meta.url).href]),
);

for (const example of document.querySelectorAll<HTMLElement>(".example")) {
  prepare(example);
}

function make<K extends keyof HTMLElementTagNameMap>(
  name: K,
  properties: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: Array<Node | string>
): HTMLElementTagNameMap[K] {
  const element = Object.assign(document.createElement(name), properties);

  element.append(...children);

  return element;
}

/** As `highlight()`, but what people write never becomes HTML. */
function colorsOf(code: string): Array<Node | string> {
  return tokensOf(code).map(({ kind, text }) =>
    kind ? make("span", { className: kind, textContent: text }) : text,
  );
}

function prepare(example: HTMLElement): void {
  const shown = example.querySelector("pre")!;
  const colored = shown.querySelector("code")!;
  const original = colored.textContent.trimEnd();
  const setups = example.dataset.setups!.split(",").filter(Boolean);
  /** What the guide shows until somebody runs the example */
  const picture = example.nextElementSibling?.matches("img, :has(> img:only-child)")
    ? (example.nextElementSibling as HTMLElement)
    : undefined;

  const input = make("textarea", {
    value: original,
    rows: 1,
    spellcheck: false,
    autocapitalize: "off",
    autocomplete: "off",
    ariaLabel: "Code of the example",
  });
  const editor = make("div", { className: "editor" });
  const before = make("code");
  const after = make("code");
  const rest = [make("pre", { hidden: true }, before), make("pre", { hidden: true }, after)];
  const run = make("button", { type: "button", textContent: "Run" });
  const expand = make("button", { type: "button" });
  const copy = make("button", { type: "button", textContent: "Copy" });
  const reset = make("button", { type: "button", textContent: "Reset", hidden: true });
  const status = make("p", { className: "status", role: "status" });
  const log = make("pre", { className: "log", hidden: true });
  const view = make("div", { className: "view", hidden: true });
  const files = make("p", { className: "files" });

  // Screen readers read the text that can be changed
  shown.ariaHidden = "true";
  shown.replaceWith(editor);
  editor.append(shown, input);
  example.prepend(rest[0]);
  example.append(rest[1], make("div", { className: "tools" }, run, expand, copy, reset));
  example.after(make("div", { className: "result" }, status, log, view, files));

  /** Whether people see all of the program */
  let whole = false;
  const program = () => programOf({ code: original, setups }, names, input.value);

  const show = () => {
    const parts = program();

    colored.replaceChildren(...colorsOf(input.value), "\n");
    before.replaceChildren(...colorsOf(parts.before));
    after.replaceChildren(...colorsOf(parts.after));
    rest[0].hidden = !whole || !parts.before;
    rest[1].hidden = !whole || !parts.after;
    expand.hidden = !parts.before && !parts.after;
    expand.ariaExpanded = String(whole);
    expand.textContent = whole ? "Show less code" : "Show all code";
  };

  let worker: Worker | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** The addresses of the files that are there, to give their memory back */
  let addresses: string[] = [];

  const stop = () => {
    clearTimeout(timer);
    worker?.terminate();
    worker = undefined;
  };

  const isPdf = (name: string): boolean => name.endsWith(".pdf");

  const showFiles = (written: Array<{ name: string; data: Uint8Array<ArrayBuffer> }>) => {
    const old = addresses;

    addresses = [];
    files.replaceChildren();

    for (const { name, data } of written) {
      const blob = new Blob([data], isPdf(name) ? { type: "application/pdf" } : {});
      const href = URL.createObjectURL(blob);

      addresses.push(href);
      files.append(
        make("a", { href, download: name, textContent: `Download ${name}` }),
        ` ${Math.ceil(data.length / 1024)} KB `,
      );
    }

    const first = written.findIndex(({ name }) => isPdf(name));

    if (first >= 0 && navigator.pdfViewerEnabled) {
      showPdf(addresses[first], written[first].name);
    } else {
      // Nothing of an older program stays
      view.replaceChildren();
      view.hidden = true;
    }

    for (const address of old) {
      URL.revokeObjectURL(address);
    }
  };

  const showPdf = (href: string, title: string) => {
    const previous = [...view.children];
    // Without the buttons of the viewer, and as wide as the page. Those that do not know these words leave them out
    const frame = make("iframe", { title, src: `${href}#toolbar=0&navpanes=0&view=FitH` });

    // The old one stays until the new one is there, so that nothing flickers
    frame.onload = () => {
      for (const element of previous) {
        element.remove();
      }
    };
    view.append(frame);
    view.hidden = false;

    if (picture) {
      picture.hidden = true;
    }
  };

  const start = () => {
    stop();

    const parts = program();
    const lines: string[] = [];
    const written: Array<{ name: string; data: Uint8Array<ArrayBuffer> }> = [];
    const order: Order = { code: joinProgram(parts, input.value), places };

    const end = (error?: string) => {
      stop();
      status.textContent = error ?? "";
      status.classList.toggle("problem", error !== undefined);
      log.textContent = lines.join("\n");
      log.hidden = lines.length === 0;

      // After a mistake, the last result stays
      if (error === undefined) {
        showFiles(written);
      }
    };

    status.classList.remove("problem");
    status.textContent = "Loading …";
    worker = new Worker(new URL(WORKER, import.meta.url), { type: "module" });
    worker.onerror = ({ message }) => end(message || "The example could not be loaded");
    worker.onmessage = ({ data }: MessageEvent<Answer>) => {
      if (data.type === "start") {
        status.textContent = "Running …";
        timer = setTimeout(
          () => end(`Stopped, because it took longer than ${MAX_SECONDS} seconds`),
          MAX_SECONDS * 1000,
        );
      } else if (data.type === "log") {
        lines.push(data.text);
      } else if (data.type === "file") {
        written.push(data);
      } else {
        end(data.error && data.error + placeOf(data.line, parts.before));
      }
    };
    worker.postMessage(order);
  };

  /** Where a line of the program is in what people see. */
  const placeOf = (line: number | undefined, before: string): string => {
    const hidden = before ? before.split("\n").length + 1 : 0;

    return line !== undefined && line > hidden && line <= hidden + input.value.split("\n").length
      ? `, in line ${line - hidden} of the example`
      : "";
  };

  input.addEventListener("input", () => {
    stop();
    show();
    reset.hidden = input.value === original;
    timer = setTimeout(start, PAUSE);
  });
  input.addEventListener("keydown", event => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      start();
    }
  });
  run.addEventListener("click", start);
  expand.addEventListener("click", () => {
    whole = !whole;
    show();
  });
  copy.addEventListener("click", () => {
    const text = whole ? joinProgram(program(), input.value) : input.value;

    const tell = (label: string) => {
      copy.textContent = label;
      setTimeout(() => (copy.textContent = "Copy"), 2000);
    };

    // Browsers can refuse it
    navigator.clipboard.writeText(`${text}\n`).then(
      () => tell("Copied"),
      () => tell("Not copied"),
    );
  });
  reset.addEventListener("click", () => {
    stop();
    input.value = original;
    reset.hidden = true;
    status.textContent = "";
    log.hidden = true;
    showFiles([]);

    if (picture) {
      picture.hidden = false;
    }

    show();
    input.focus();
  });
  show();
}
