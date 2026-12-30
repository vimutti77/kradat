/**
 * Lets people change and run the examples of the guides, right where they are.
 *
 * Without this, the page has the code and what it makes. The library is only loaded when somebody runs an example, and
 * so is PDF.js.
 */

import { make } from "../dom.ts";
import { tokensOf } from "../highlight.ts";
import type { Answer, Order } from "./messages.ts";
import { joinProgram, programOf } from "./program.ts";

/** What `build.ts` puts here: the names that each package exports, and its file. All files are beside this one */
declare const PACKAGES: Record<string, { file: string; names: string[] }>;
declare const WORKER: string;
declare const PDFJS: { worker: string; fonts: string };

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

/** As `highlight()`, but what people write never becomes HTML. */
function colorsOf(code: string): Array<Node | string> {
  return tokensOf(code).map(({ kind, text }) =>
    kind ? make("span", { className: kind, textContent: text }) : text,
  );
}

/** The files that people can see, and not only download */
const TYPES: Record<string, string> = { ".pdf": "application/pdf", ".png": "image/png" };

interface Written {
  name: string;
  data: Uint8Array<ArrayBuffer>;
}

const loadPages = () => import("./pages.ts");

async function drawFile(
  name: string,
  data: Uint8Array,
): Promise<{ drawn: HTMLElement[]; note?: string }> {
  try {
    const { drawPages } = await loadPages();
    const { pages, note } = await drawPages(data, {
      fonts: new URL(PDFJS.fonts, import.meta.url).href,
      worker: new URL(PDFJS.worker, import.meta.url).href,
    });
    const drawn = pages.map(({ canvas, width }, i) => {
      canvas.style.width = `${width}px`;
      canvas.role = "img";
      canvas.ariaLabel = `Page ${i + 1} of ${name}`;

      return canvas;
    });

    return { drawn, note };
  } catch (error) {
    // People can still download the file
    return { drawn: [], note: `The pages of ${name} cannot be shown here: ${String(error)}` };
  }
}

function prepare(example: HTMLElement): void {
  const shown = example.querySelector(":scope > pre")!;
  const colored = shown.querySelector("code")!;
  const original = colored.textContent.trimEnd();
  const setups = example.dataset.setups!.split(",").filter(Boolean);
  const result = example.querySelector(".result")!;
  /** What the example shows until somebody runs it */
  const first = [...result.childNodes];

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
  const status = make("span", { className: "status", role: "status" });
  const problem = make("p", { className: "problem", role: "alert", hidden: true });

  // Screen readers read the text that can be changed
  shown.ariaHidden = "true";
  shown.replaceWith(editor);
  editor.append(shown, input);
  editor.before(make("div", { className: "tools" }, run, status, expand, copy, reset), rest[0]);
  editor.after(rest[1], problem);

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
  /** Counts what was started, so that nothing older comes after it */
  let current = 0;
  /** The addresses of the files that are there, to give their memory back */
  let addresses: string[] = [];

  const stop = () => {
    current++;
    clearTimeout(timer);
    worker?.terminate();
    worker = undefined;
  };

  const showResult = (elements: Node[], newAddresses: string[] = []) => {
    // All at once, so that nothing flickers
    result.replaceChildren(...elements);

    for (const address of addresses) {
      URL.revokeObjectURL(address);
    }

    addresses = newAddresses;
  };

  /** Shows what the program has made, as `results.ts` does it when the site is made. */
  const showWritten = async (written: Written[], lines: string[]) => {
    const own = current;
    const elements: HTMLElement[] = [];
    const pages = make("div", { className: "pages" });
    const files = make("p", { className: "files" });
    const newAddresses: string[] = [];

    for (const { name, data } of written) {
      const type = TYPES[name.slice(name.lastIndexOf("."))] as string | undefined;
      const href = URL.createObjectURL(new Blob([data], { type }));

      newAddresses.push(href);
      files.append(
        make("a", { href, download: name, textContent: `Download ${name}` }),
        ` ${Math.ceil(data.length / 1024)} KB `,
      );

      if (type === "application/pdf") {
        const { note, drawn } = await drawFile(name, data);

        pages.append(...drawn);
        elements.push(...(note ? [make("p", { className: "note", textContent: note })] : []));
      } else if (type) {
        pages.append(make("img", { src: href, alt: name }));
      }
    }

    if (pages.childElementCount > 0) {
      elements.unshift(pages);
    }

    if (lines.length > 0) {
      elements.push(make("pre", { className: "log", textContent: lines.join("\n") }));
    }

    if (own === current) {
      showResult([...elements, files], newAddresses);
      status.textContent = "";
    } else {
      newAddresses.forEach(address => URL.revokeObjectURL(address));
    }
  };

  const start = () => {
    stop();
    // Together with the packages. If it does not work, `drawFile()` says so
    loadPages().catch(() => {});

    const parts = program();
    const lines: string[] = [];
    const written: Written[] = [];
    const order: Order = { code: joinProgram(parts, input.value), places };

    const end = (error?: string) => {
      stop();
      problem.textContent = error ?? "";
      problem.hidden = error === undefined;

      // After a mistake, the last result stays
      if (error === undefined) {
        void showWritten(written, lines);
      } else {
        status.textContent = "";
      }
    };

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
    problem.hidden = true;
    showResult(first);
    show();
    input.focus();
  });
  show();
}
