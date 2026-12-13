/**
 * The docs script: what a docs page does that markup cannot. It searches
 * the docs, copies a code block, and marks the entry of "On this page"
 * whose section is being read.
 *
 * It is plain DOM, with no framework: a page is rendered on the server and
 * this only adds to it, so it imports nothing but the kit's search, which
 * is pure. It finds what it works on by the `data-docs-*` attributes the
 * views render (see the README), never by class, and it changes only
 * attributes and text: the look of every state is in the views' classes
 * and `styles.css`, and no `style` is ever set, so a policy without
 * `'unsafe-inline'` holds.
 *
 * Load it deferred, once per page. Without it the page reads the same, and
 * the controls it drives stay hidden.
 */
import { isIndex, type SearchIndex, search } from "../Search.ts";

const live = document.querySelector<HTMLElement>("[data-docs-live]");

/** Says something to a screen reader, through the page's announcer. */
const announce = (text: string) => {
  if (live !== null) {
    // Emptied first, so the same words said twice are heard twice.
    live.textContent = "";
    setTimeout(() => {
      live.textContent = text;
    }, 50);
  }
};

// ---------------------------------------------------------------------------
// Copying a code block
// ---------------------------------------------------------------------------

for (const button of document.querySelectorAll<HTMLButtonElement>(
  "button[data-docs-copy]",
)) {
  const code = button
    .closest("[data-docs-code]")
    ?.querySelector<HTMLElement>("pre code");
  if (
    code === null ||
    code === undefined ||
    navigator.clipboard === undefined
  ) {
    continue;
  }
  const prompt = button.hasAttribute("data-agent-prompt");
  const label = button.textContent ?? "Copy";
  let reset: ReturnType<typeof setTimeout> | undefined;
  button.hidden = false;
  button.addEventListener("click", () => {
    const show = (text: string, said: string) => {
      button.textContent = text;
      announce(said);
      clearTimeout(reset);
      reset = setTimeout(() => {
        button.textContent = label;
      }, 1500);
    };
    navigator.clipboard.writeText(code.textContent ?? "").then(
      () => show("Copied", prompt ? "Copied the prompt" : "Copied the code"),
      () => {
        if (prompt) code.closest("details")?.setAttribute("open", "");
        show(
          "Not copied",
          prompt
            ? "Select the prompt to copy it manually"
            : "The code could not be copied",
        );
      },
    );
  });
}

// ---------------------------------------------------------------------------
// The section being read
// ---------------------------------------------------------------------------

const outlineLinks = Array.from(
  document.querySelectorAll<HTMLAnchorElement>(
    '[data-docs-outline] a[href^="#"]',
  ),
);
const sections = outlineLinks.flatMap((link) => {
  const target = document.getElementById(
    decodeURIComponent(link.hash.slice(1)),
  );
  return target === null ? [] : [{ link, target }];
});

/** Marks the last heading above the top third of the window as current. */
const markCurrent = () => {
  const line = window.innerHeight / 3;
  const atEnd =
    window.innerHeight + window.scrollY >=
    document.documentElement.scrollHeight - 2;
  let current = sections[0];
  for (const section of sections) {
    if (section.target.getBoundingClientRect().top <= line) {
      current = section;
    }
  }
  if (atEnd && window.scrollY > 0) {
    current = sections.at(-1);
  }
  for (const { link } of sections) {
    if (link === current?.link) {
      link.setAttribute("aria-current", "location");
    } else {
      link.removeAttribute("aria-current");
    }
  }
};

if (sections.length > 0 && "IntersectionObserver" in window) {
  // Each heading crossing the window's edges is when the answer can change.
  const observer = new IntersectionObserver(markCurrent, {
    threshold: [0, 1],
  });
  for (const { target } of sections) {
    observer.observe(target);
  }
  markCurrent();
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

interface SearchParts {
  readonly dialog: HTMLDialogElement;
  readonly input: HTMLInputElement;
  readonly list: HTMLElement;
  readonly status: HTMLElement;
  readonly prototype: HTMLAnchorElement;
}

/** The search dialog's parts, if the page has them all. */
const searchParts = (): SearchParts | undefined => {
  const dialog = document.querySelector<HTMLDialogElement>(
    "dialog[data-docs-search]",
  );
  const input = dialog?.querySelector<HTMLInputElement>(
    "[data-docs-search-input]",
  );
  const list = dialog?.querySelector<HTMLElement>("[data-docs-search-results]");
  const status = dialog?.querySelector<HTMLElement>(
    "[data-docs-search-status]",
  );
  const prototype = dialog?.querySelector<HTMLAnchorElement>(
    "[data-docs-search-result]",
  );
  return dialog &&
    input &&
    list &&
    status &&
    prototype &&
    typeof dialog.showModal === "function"
    ? { dialog, input, list, status, prototype }
    : undefined;
};

const startSearch = ({
  dialog,
  input,
  list,
  status,
  prototype,
}: SearchParts) => {
  let index: SearchIndex | undefined;
  let loading: Promise<void> | undefined;
  let options: Array<HTMLElement> = [];
  let active = -1;
  let returnTo: HTMLElement | null = null;

  const load = () =>
    (loading ??= fetch(dialog.dataset["index"] ?? "")
      .then((response) => response.json())
      .then((value: unknown) => {
        if (isIndex(value)) {
          index = value;
        }
      })
      .catch(() => undefined)
      .then(render));

  const choose = (at: number) => {
    options[active]?.setAttribute("aria-selected", "false");
    active = at;
    const option = options[active];
    if (option === undefined) {
      input.removeAttribute("aria-activedescendant");
      return;
    }
    option.setAttribute("aria-selected", "true");
    input.setAttribute("aria-activedescendant", option.id);
    option.scrollIntoView({ block: "nearest" });
  };

  const fill = (link: HTMLAnchorElement, slot: string, text: string) => {
    const element = link.querySelector(`[data-docs-result-${slot}]`);
    if (element !== null) {
      element.textContent = text;
    }
    return element;
  };

  function render() {
    const query = input.value.trim();
    list.replaceChildren();
    options = [];
    active = -1;
    input.removeAttribute("aria-activedescendant");
    if (query === "") {
      input.setAttribute("aria-expanded", "false");
      status.textContent = "";
      return;
    }
    if (index === undefined) {
      input.setAttribute("aria-expanded", "false");
      status.textContent =
        loading === undefined ? "" : "Search is not available.";
      return;
    }
    const results = search(index, query);
    results.forEach((result, at) => {
      const option = document.createElement("li");
      option.id = `docs-search-result-${at}`;
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", "false");
      const link = prototype.cloneNode(true) as HTMLAnchorElement;
      link.removeAttribute("data-docs-search-result");
      link.href = result.url;
      link.tabIndex = -1;
      fill(link, "page", result.page);
      fill(
        link,
        "heading",
        result.heading === "" ? "" : ` › ${result.heading}`,
      );
      const excerpt = fill(link, "excerpt", "");
      if (excerpt !== null) {
        const hit = document.createElement("mark");
        hit.textContent = result.excerpt.hit;
        excerpt.append(result.excerpt.before, hit, result.excerpt.after);
      }
      option.append(link);
      options.push(option);
    });
    list.append(...options);
    input.setAttribute("aria-expanded", String(options.length > 0));
    status.textContent =
      results.length === 0
        ? `No results for “${query}”`
        : `${results.length} result${results.length === 1 ? "" : "s"}`;
    if (options.length > 0) {
      choose(0);
    }
  }

  const open = () => {
    if (dialog.open) {
      return;
    }
    returnTo =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    dialog.showModal();
    input.focus();
    input.select();
    if (index === undefined) {
      status.textContent = "Loading…";
      void load();
    }
  };

  dialog.addEventListener("close", () => {
    input.setAttribute("aria-expanded", "false");
    returnTo?.focus();
  });
  // A press on the dimmed page around the dialog closes it.
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) {
      dialog.close();
    }
  });
  // Following a result to a heading on this page leaves no new page to
  // replace the dialog, so it closes.
  list.addEventListener("click", (event) => {
    if ((event.target as Element).closest("a") !== null) {
      dialog.close();
    }
  });
  input.addEventListener("input", render);
  input.addEventListener("keydown", (event) => {
    const count = options.length;
    if (event.key === "ArrowDown" && count > 0) {
      event.preventDefault();
      choose((active + 1) % count);
    } else if (event.key === "ArrowUp" && count > 0) {
      event.preventDefault();
      choose((active - 1 + count) % count);
    } else if (event.key === "Enter") {
      event.preventDefault();
      options[active]?.querySelector("a")?.click();
    }
  });

  for (const opener of document.querySelectorAll<HTMLButtonElement>(
    "[data-docs-search-open]",
  )) {
    opener.hidden = false;
    opener.addEventListener("click", open);
  }
  document.addEventListener("keydown", (event) => {
    const target = event.target as HTMLElement | null;
    const typing =
      target !== null &&
      (target.isContentEditable ||
        /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      open();
    } else if (
      event.key === "/" &&
      !typing &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey
    ) {
      event.preventDefault();
      open();
    }
  });
};

const parts = searchParts();
if (parts !== undefined) {
  startSearch(parts);
}

// The Markdown alternate is public and same-origin. Keep its source link
// available when a browser refuses clipboard permission or a fetch fails.
for (const button of document.querySelectorAll<HTMLButtonElement>(
  "button[data-copy-page]",
)) {
  const path = button.dataset.copyPage;
  if (!path || !navigator.clipboard) continue;
  button.hidden = false;
  const copyPage = async () => {
    button.disabled = true;
    try {
      const markdown = async () => {
        const response = await fetch(path, {
          mode: "same-origin",
          credentials: "omit",
        });
        if (!response.ok) throw new Error("Markdown unavailable");
        return response.text();
      };
      // WebKit needs write() within the click, before the network round trip.
      if (typeof ClipboardItem !== "undefined" && navigator.clipboard.write) {
        const text = markdown().then(
          (body) => new Blob([body], { type: "text/plain" }),
        );
        await navigator.clipboard.write([
          new ClipboardItem({ "text/plain": text }),
        ]);
      } else {
        await navigator.clipboard.writeText(await markdown());
      }
      button.textContent = "Copied";
    } catch {
      button.textContent = "Use View source";
    } finally {
      announce(button.textContent ?? "");
      setTimeout(() => {
        button.disabled = false;
        button.textContent = "Copy Markdown";
      }, 2000);
    }
  };
  button.addEventListener("click", () => {
    void copyPage();
  });
}

for (const button of document.querySelectorAll<HTMLButtonElement>(
  "button[data-theme-toggle]",
)) {
  const root = document.documentElement;
  const label = () =>
    root.dataset.mode ??
    (window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light");
  const apply = (theme: string) => {
    if (theme === "light" || theme === "dark") root.dataset.mode = theme;
    button.textContent = label() === "dark" ? "Light mode" : "Dark mode";
  };
  try {
    apply(localStorage.getItem("docs-theme") ?? "");
  } catch {
    apply("");
  }
  button.hidden = false;
  button.addEventListener("click", () => {
    apply(label() === "dark" ? "light" : "dark");
    try {
      localStorage.setItem("docs-theme", label());
    } catch {
      /* The current page still changes. */
    }
  });
}
