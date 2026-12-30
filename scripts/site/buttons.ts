/** The buttons of all pages, and the icons of the site. */

import { make } from "./dom.ts";

/** Drawn for this site, 16 × 16 */
const shapes = {
  search: '<circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5 14 14"/>',
  run: '<path fill="currentColor" d="M4.5 3v10l8-5z"/>',
  code: '<path d="M5 4.5 1.5 8 5 11.5M11 4.5 14.5 8 11 11.5"/>',
  copy: '<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5"/>',
  reset: '<path d="M2.5 2.5v4h4M2.8 6.2A5.5 5.5 0 1 1 2.6 9.1"/>',
  check: '<path d="M3 8.5 6.5 12 13 4.5"/>',
  cross: '<path d="m4 4 8 8M12 4l-8 8"/>',
  menu: '<path d="M2.5 4h11M2.5 8h11M2.5 12h11"/>',
  contents: '<path d="M2.5 4h11M5.5 8h8M5.5 12h8"/>',
  previous: '<path d="M13 8H3M7 4 3 8l4 4"/>',
  next: '<path d="M3 8h10M9 4l4 4-4 4"/>',
};

type Icon = keyof typeof shapes;

/**
 * As HTML, and not as a picture in the styles: that way, it takes the color of the text beside it, also where people
 * choose the colors of all pages themselves.
 */
export const iconOf = (icon: Icon): string =>
  `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true">${shapes[icon]}</svg>`;

export function setLabel(button: HTMLButtonElement, icon: Icon, words: string): void {
  button.innerHTML = iconOf(icon);
  button.append(words);
}

/** Only an icon. People see the words when they point at it, and screen readers read them. */
function setIcon(button: HTMLButtonElement, icon: Icon, words: string): void {
  button.innerHTML = iconOf(icon);
  button.title = words;
  button.ariaLabel = words;
}

/** Copies a text, and says for a moment whether that worked. */
export function makeCopyButton(
  textOf: () => string,
  { hasWords }: { hasWords: boolean },
): HTMLButtonElement {
  const button = make("button", { type: "button" });
  const show = hasWords ? setLabel : setIcon;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const tell = (icon: Icon, words: string) => {
    show(button, icon, words);
    clearTimeout(timer);
    timer = setTimeout(() => show(button, "copy", "Copy"), 2000);
  };

  button.addEventListener("click", () => {
    // Browsers can refuse it
    navigator.clipboard.writeText(`${textOf().trimEnd()}\n`).then(
      () => tell("check", "Copied"),
      () => tell("cross", "Not copied"),
    );
  });
  show(button, "copy", "Copy");

  return button;
}
