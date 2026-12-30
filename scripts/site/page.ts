/**
 * What all pages can do: search, copy code, show how to install something in other ways, and show in their contents where
 * somebody is. Without it, they can be read as well.
 */

import { makeCopyButton } from "./buttons.ts";
import { make } from "./dom.ts";
import { find, type Marked, type Section } from "./search.ts";

/** What `build.ts` puts here: the file with all texts. It is beside this one, at the top of the site */
declare const SECTIONS: string;

/** Nobody reads more, but writes another word */
const MAX_FOUND = 30;

/** What people install packages with. The texts have the one of npm */
const MANAGERS = {
  npm: "npm install",
  pnpm: "pnpm add",
  Yarn: "yarn add",
  Bun: "bun add",
};

type Manager = keyof typeof MANAGERS;

markContents();
closeWithRoom();
addCopyButtons();
prepareSearch();

/** For all code but the examples that people can run, which have more buttons. */
function addCopyButtons(): void {
  for (const code of document.querySelectorAll("main pre")) {
    if (!code.closest(".example")) {
      const box = make("div", { className: "code" });

      code.replaceWith(box);
      box.append(
        code,
        makeCopyButton(() => code.textContent, { hasWords: false }),
      );
      addManagers(box, code.querySelector("code"));
    }
  }
}

/** Shows a command for npm also for others, and remembers the one that somebody has chosen. */
function addManagers(box: HTMLElement, code: HTMLElement | null): void {
  const names = /^npm install (.+)\n?$/.exec(code?.textContent ?? "")?.[1];

  if (!code || !names) {
    return;
  }

  const key = "kradat manager";
  const managers = Object.keys(MANAGERS) as Manager[];

  const choose = (manager: Manager) => {
    code.textContent = `${MANAGERS[manager]} ${names}`;
    buttons.forEach((button, i) => (button.ariaPressed = String(managers[i] === manager)));
  };

  const buttons = managers.map(manager => {
    const button = make("button", { type: "button", textContent: manager });

    button.addEventListener("click", () => {
      choose(manager);
      localStorage.setItem(key, manager);
    });

    return button;
  });

  box.prepend(
    make("div", { className: "managers", role: "group", ariaLabel: "Package manager" }, ...buttons),
  );
  choose(managers.find(manager => manager === localStorage.getItem(key)) ?? "npm");
}

/** The menu and the contents lie on the page if there is little room, and beside it otherwise, such as after a turn. */
function closeWithRoom(): void {
  matchMedia("(max-width: 60rem)").addEventListener("change", () => {
    for (const part of document.querySelectorAll<HTMLElement>("[popover]")) {
      part.togglePopover(false);
    }
  });
}

function markContents(): void {
  const contents = document.querySelector<HTMLElement>(".contents");

  if (!contents) {
    return;
  }

  const parts = [...contents.querySelectorAll("a")].map(link => ({
    link,
    heading: document.getElementById(decodeURIComponent(link.hash.slice(1)))!,
  }));
  let marked: HTMLAnchorElement | undefined;

  /** Long contents scroll on their own */
  const showMarked = () => {
    const { offsetTop = 0 } = marked ?? {};

    if (offsetTop < contents.scrollTop || offsetTop > contents.scrollTop + contents.clientHeight) {
      contents.scrollTop = offsetTop - contents.clientHeight / 2;
    }
  };

  const mark = () => {
    const { scrollHeight, clientHeight, scrollTop } = document.documentElement;
    /** Browsers scroll a heading to here */
    const top = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop);
    /** A part begins for the reader when its heading comes up to here */
    const line = top + innerHeight / 8;
    let current = parts.findLast(({ heading }) => heading.getBoundingClientRect().top <= line);

    // The last parts cannot come up there if they are short
    if (scrollTop > 0 && scrollTop + clientHeight >= scrollHeight - 1) {
      const rest = parts.filter(({ heading }) => heading.getBoundingClientRect().top > line);

      current = rest.find(({ link }) => link.hash === location.hash) ?? rest.at(-1) ?? current;
    }

    if (current?.link === marked) {
      return;
    }

    marked?.removeAttribute("aria-current");
    marked = current?.link;
    marked?.setAttribute("aria-current", "true");
    showMarked();
  };

  let isWaiting = false;

  const markSoon = () => {
    if (!isWaiting) {
      isWaiting = true;
      requestAnimationFrame(() => {
        isWaiting = false;
        mark();
      });
    }
  };

  addEventListener("scroll", markSoon, { passive: true });
  addEventListener("resize", markSoon);
  addEventListener("hashchange", markSoon);
  // Where they lie on the page, they have no size until somebody opens them
  contents.addEventListener("toggle", showMarked);
  contents.addEventListener("click", event => {
    if ((event.target as Element).closest("a")) {
      contents.togglePopover(false);
    }
  });
  mark();
}

function prepareSearch(): void {
  const open = document.querySelector<HTMLButtonElement>("header .search")!;
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
  const input = make("input", {
    type: "search",
    placeholder: "Search",
    role: "combobox",
    ariaLabel: "Search the documentation",
    ariaExpanded: "false",
    ariaAutoComplete: "list",
    autocomplete: "off",
    spellcheck: false,
    enterKeyHint: "go",
  });
  const list = make("ul", { id: "found", role: "listbox", ariaLabel: "What was found" });
  const status = make("p", { className: "note", role: "status" });
  const dialog = make("dialog", { ariaLabel: "Search" }, input, status, list);
  /** The one that Enter opens */
  let chosen = 0;
  let sections: Promise<Section[]> | undefined;

  input.setAttribute("aria-controls", list.id);
  open.querySelector("kbd")!.textContent = isMac ? "⌘K" : "Ctrl+K";
  document.body.append(dialog);

  const load = () =>
    (sections ??= fetch(new URL(SECTIONS, import.meta.url)).then(response => {
      if (!response.ok) {
        throw new Error(String(response.status));
      }

      return response.json() as Promise<Section[]>;
    }));

  const choose = (index: number) => {
    list.children[chosen]?.setAttribute("aria-selected", "false");
    chosen = index;

    const item = list.children[chosen];

    item?.setAttribute("aria-selected", "true");
    item?.scrollIntoView({ block: "nearest" });
    input.setAttribute("aria-activedescendant", item?.id ?? "");
  };

  const show = async () => {
    const query = input.value;
    let found: ReturnType<typeof find> = [];

    try {
      found = find(await load(), query, MAX_FOUND);
      status.textContent =
        query.trim() && found.length === 0 ? `Nothing was found for “${query.trim()}”` : "";
    } catch {
      // The next letter tries it again
      sections = undefined;
      status.textContent = "The search could not be loaded";
    }

    // Somebody has written more in the meantime
    if (query !== input.value) {
      return;
    }

    list.replaceChildren(
      ...found.map(({ section, title, excerpt }, index) =>
        make(
          "li",
          { id: `found-${index}`, role: "option", ariaSelected: "false" },
          make(
            "a",
            { href: new URL(section.path || "./", import.meta.url).href, tabIndex: -1 },
            make("span", { className: "where", textContent: section.page }),
            make("strong", {}, ...elementsOf(title)),
            make("span", { className: "excerpt" }, ...elementsOf(excerpt)),
          ),
        ),
      ),
    );
    input.ariaExpanded = String(found.length > 0);
    choose(0);
  };

  const start = () => {
    if (!dialog.open) {
      dialog.showModal();
      input.select();
      void show();
    }
  };

  open.addEventListener("click", start);
  document.addEventListener("keydown", event => {
    const isShortcut = event.key.toLowerCase() === "k" && (isMac ? event.metaKey : event.ctrlKey);
    const isSlash =
      event.key === "/" && !(event.target as Element).closest("input, textarea, select, dialog");

    if (isShortcut || isSlash) {
      event.preventDefault();
      start();
    }
  });
  input.addEventListener("input", () => void show());
  input.addEventListener("keydown", event => {
    const { length } = list.children;

    if (length === 0 || event.isComposing) {
      return;
    }

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      choose((chosen + (event.key === "ArrowDown" ? 1 : length - 1)) % length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      list.children[chosen].querySelector("a")!.click();
    }
  });
  dialog.addEventListener("click", event => {
    // Beside the dialog, or on something that leads to a part of the same page
    if (event.target === dialog || (event.target as Element).closest("a")) {
      dialog.close();
    }
  });
}

const elementsOf = (parts: Marked): Array<Node | string> =>
  parts.map(({ text, isFound }) => (isFound ? make("mark", { textContent: text }) : text));
