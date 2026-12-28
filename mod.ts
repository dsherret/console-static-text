import {
  static_text_render_once,
  StaticTextContainer as RustyStaticTextContainer,
  strip_ansi_codes,
} from "./lib/rs_lib.js";

/** Text item to display. */
export type TextItem = string | DeferredItem | DetailedTextItem;

/** Function called on each render. */
export type DeferredItem = (
  size: ConsoleSize | undefined,
) => TextItem | ReadonlyArray<TextItem>;

/** Item that also supports hanging indentation. */
export interface DetailedTextItem {
  text: string | DeferredItem;
  hangingIndent?: number;
}

interface WasmTextItem {
  text: string;
  hangingIndent?: number;
}

/** Console size. */
export interface ConsoleSize {
  /** Number of horizontal columns. */
  columns: number;
  /** Number of vertical rows. */
  rows: number;
}

const scopesSymbol = Symbol();
const getItemsSymbol = Symbol();
const renderOnceSymbol = Symbol();
const onItemsChangedEventsSymbol = Symbol();
const isDisposedSymbol = Symbol();
const notifyItemsChangedSymbol = Symbol();

export class StaticTextScope implements Disposable {
  #container: StaticTextContainer;
  #items: TextItem[] = [];
  #disposed = false;

  constructor(container: StaticTextContainer) {
    if (container[isDisposedSymbol]) {
      throw new Error("Cannot use a disposed StaticTextContainer.");
    }
    this.#container = container;
    this.#container[scopesSymbol].push(this);
  }

  [Symbol.dispose]() {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    this.#items = [];
    const index = this.#container[scopesSymbol].indexOf(this);
    if (index >= 0) {
      this.#container[scopesSymbol].splice(index, 1);
      let refreshError: unknown;
      let hasRefreshError = false;
      try {
        this.#container.refresh();
      } catch (err) {
        refreshError = err;
        hasRefreshError = true;
      }
      try {
        this.#notifyContainerOnItemsChanged();
      } catch (err) {
        if (!hasRefreshError) {
          throw err;
        }
      }
      if (hasRefreshError) {
        throw refreshError;
      }
    }
  }

  private [getItemsSymbol](): ReadonlyArray<TextItem> {
    return this.#items;
  }

  /** Sets the text to render for this scope. */
  setText(text: string): void;
  /** Text with a render function. */
  setText(deferredText: DeferredItem): void;
  /** Sets the items for this scope. */
  setText(items: ReadonlyArray<TextItem>): void;
  /** Sets the text or items for this scope. */
  setText(textOrItems: ReadonlyArray<TextItem> | string | DeferredItem): void;
  setText(textOrItems: ReadonlyArray<TextItem> | string | DeferredItem): void {
    if (this.#disposed || this.#container[isDisposedSymbol]) {
      return;
    }
    if (typeof textOrItems === "string") {
      if (textOrItems.length === 0) {
        this.#items = [];
      } else {
        this.#items = [{ text: textOrItems }];
      }
    } else if (typeof textOrItems === "function") {
      this.#items = [{ text: textOrItems }];
    } else {
      this.#items = [...textOrItems];
    }
    this.#notifyContainerOnItemsChanged();
  }

  #notifyContainerOnItemsChanged() {
    this.#container[notifyItemsChangedSymbol]();
  }

  /** Logs the provided text above the static text. */
  logAbove(text: string, size?: ConsoleSize): void;
  logAbove(items: ReadonlyArray<TextItem>, size?: ConsoleSize): void;
  logAbove(
    textOrItems: ReadonlyArray<TextItem> | string,
    size?: ConsoleSize,
  ): void;
  logAbove(
    textOrItems: ReadonlyArray<TextItem> | string,
    size?: ConsoleSize,
  ) {
    this.#container.logAbove(textOrItems, size);
  }

  /** Forces a refresh of the container. */
  refresh(size?: ConsoleSize) {
    this.#container.refresh(size);
  }
}

export class StaticTextContainer implements Disposable {
  readonly #container = new RustyStaticTextContainer();
  private readonly [scopesSymbol]: StaticTextScope[] = [];
  readonly #getConsoleSize: () => ConsoleSize | undefined;
  readonly #onWriteText: (text: string) => void;
  private readonly [onItemsChangedEventsSymbol]: Set<() => void> = new Set();
  private [isDisposedSymbol] = false;

  constructor(
    onWriteText: (text: string) => void,
    getConsoleSize: () => ConsoleSize | undefined,
  ) {
    this.#onWriteText = onWriteText;
    this.#getConsoleSize = getConsoleSize;
  }

  [Symbol.dispose]() {
    if (this[isDisposedSymbol]) {
      return;
    }
    this[isDisposedSymbol] = true;
    this[scopesSymbol].length = 0;
    try {
      this[notifyItemsChangedSymbol]();
    } finally {
      this[onItemsChangedEventsSymbol].clear();
      this.#container.free();
    }
  }

  /** If any scope has text or items. */
  hasText(): boolean {
    return this[scopesSymbol].some((s) => s[getItemsSymbol]().length > 0);
  }

  /** Creates a scope which can be used to set the text for. */
  createScope(): StaticTextScope {
    this.#assertNotDisposed();
    return new StaticTextScope(this);
  }

  /** Gets the containers current console size. */
  getConsoleSize(): ConsoleSize | undefined {
    return this.#getConsoleSize();
  }

  /** Logs the provided text above the static text. */
  logAbove(text: string, size?: ConsoleSize): void;
  logAbove(items: ReadonlyArray<TextItem>, size?: ConsoleSize): void;
  logAbove(
    textOrItems: ReadonlyArray<TextItem> | string,
    size?: ConsoleSize,
  ): void;
  logAbove(
    textOrItems: ReadonlyArray<TextItem> | string,
    size?: ConsoleSize,
  ) {
    this.#assertNotDisposed();
    if (typeof textOrItems !== "string" && textOrItems.length === 0) {
      return;
    }
    size ??= this.getConsoleSize();
    if (this[isDisposedSymbol]) {
      return;
    }
    let detailedItem: WasmTextItem[];
    if (typeof textOrItems === "string") {
      detailedItem = [{ text: textOrItems }];
    } else {
      detailedItem = Array.from(resolveItems(textOrItems, size));
    }
    if (detailedItem.length === 0 || this[isDisposedSymbol]) {
      return;
    }
    this.withTempClear(() => {
      this[renderOnceSymbol](detailedItem, size);
    }, size);
  }

  /** Clears the displayed text for the provided action. */
  withTempClear(action: () => void, size?: ConsoleSize) {
    this.#assertNotDisposed();
    size ??= this.getConsoleSize();
    if (this[isDisposedSymbol]) {
      return;
    }
    this.clear(size);
    if (this[isDisposedSymbol]) {
      return;
    }
    try {
      action();
    } finally {
      if (!this[isDisposedSymbol]) {
        this.refresh(size);
      }
    }
  }

  /** Clears the text and flushes it to the console. */
  clear(size?: ConsoleSize) {
    const newText = this.renderClearText(size);
    if (newText != null) {
      this.#onWriteText(newText);
    }
  }

  /** Refreshes the static text (writes it to the console). */
  refresh(size?: ConsoleSize) {
    const newText = this.renderRefreshText(size);
    if (newText != null) {
      this.#onWriteText(newText);
    }
  }

  /**
   * Renders the clear text.
   *
   * Note: this is a low level method. Prefer calling `.clear()` instead.
   */
  renderClearText(size?: ConsoleSize): string | undefined {
    this.#assertNotDisposed();
    size = size ?? this.#getConsoleSize();
    if (this[isDisposedSymbol]) {
      return undefined;
    }
    return this.#container.clear_text(size?.columns, size?.rows);
  }

  /**
   * Renders the next text that should be displayed.
   *
   * Note: This is a low level method. Prefer calling `.refresh()` instead.
   */
  renderRefreshText(size?: ConsoleSize): string | undefined {
    this.#assertNotDisposed();
    size ??= this.#getConsoleSize();
    if (this[isDisposedSymbol]) {
      return undefined;
    }
    const items = Array.from(this.#resolveItems(size));
    if (this[isDisposedSymbol]) {
      return undefined;
    }
    return this.#container.render_text(items, size?.columns, size?.rows);
  }

  #assertNotDisposed() {
    if (this[isDisposedSymbol]) {
      throw new Error("Cannot use a disposed StaticTextContainer.");
    }
  }

  private [notifyItemsChangedSymbol]() {
    let firstError: unknown;
    let hasError = false;
    for (const onChanged of this[onItemsChangedEventsSymbol]) {
      try {
        onChanged();
      } catch (err) {
        if (!hasError) {
          firstError = err;
          hasError = true;
        }
      }
    }
    if (hasError) {
      throw firstError;
    }
  }

  *#resolveItems(size: ConsoleSize | undefined): Iterable<WasmTextItem> {
    for (const provider of this[scopesSymbol]) {
      for (const item of provider[getItemsSymbol]()) {
        if (this[isDisposedSymbol]) {
          return;
        }
        yield* resolveItem(item, size);
      }
    }
  }

  private [renderOnceSymbol](
    items: WasmTextItem[],
    size: ConsoleSize | undefined,
  ) {
    // logAbove content goes to scrollback (which is unbounded), so render
    // with no row limit — otherwise the underlying renderer would clip
    // items from the top to fit `size.rows` and drop content the caller
    // expects to be preserved. Column width still matters for wrapping.
    const newText = static_text_render_once(items, size?.columns, undefined);
    if (newText != null) {
      this.#onWriteText(newText + "\r\n");
    }
  }
}

const encoder = new TextEncoder();

export interface RenderIntervalScope extends Disposable {
}

/** Renders a container at an interval. */
export class RenderInterval implements Disposable {
  #count = 0;
  #intervalId: ReturnType<typeof setInterval> | undefined = undefined;
  #container: StaticTextContainer;
  #intervalMs = 60;
  #containerSubscription: (() => void) | undefined;
  #disposed = false;

  /**
   * Constructs a new `RenderInterval` from the provided `StaticTextContainer`.
   * @param container Container to render every `intervalMs`.
   */
  constructor(container: StaticTextContainer) {
    this.#container = container;
  }

  [Symbol.dispose]() {
    this.#disposed = true;
    this.#count = 0;
    this.#markStop();
  }

  /** Gets how often this interval will refresh the output.
   * @default `60`
   */
  get intervalMs(): number {
    return this.#intervalMs;
  }

  /** Sets how often this should refresh the output. */
  set intervalMs(value: number) {
    if (this.#intervalMs === value) {
      return;
    }

    this.#intervalMs = value;
    if (this.#intervalId != null) {
      this.#stopInterval();
      this.#startInterval();
    }
  }

  /**
   * Starts the render task returning a disposable for stopping it.
   *
   * Note that it's perfectly fine to just start this and never dispose it.
   * The underlying interval won't run if there's no items in the container.
   */
  start(): RenderIntervalScope {
    if (this.#disposed) {
      throw new Error("Cannot call .start() on a disposed RenderInterval.");
    }
    if (this.#container[isDisposedSymbol]) {
      throw new Error(
        "Cannot call .start() on a RenderInterval with a disposed StaticTextContainer.",
      );
    }

    const wasZero = this.#count === 0;
    this.#count++;
    if (wasZero) {
      try {
        this.#markStart();
      } catch (err) {
        if (!this.#disposed) {
          this.#count--;
          if (this.#count === 0) {
            this.#markStop();
          }
        }
        throw err;
      }
    }

    let hasCalled = false;
    return {
      [Symbol.dispose]: () => {
        if (!hasCalled && !this.#disposed) {
          hasCalled = true;
          this.#count--;
          if (this.#count === 0) {
            this.#markStop();
            if (!this.#container[isDisposedSymbol]) {
              this.#container.refresh();
            }
          }
        }
      },
    };
  }

  #markStart() {
    this.#addSubscriptionToContainer();
    if (this.#container.hasText()) {
      this.#startInterval();
    }
  }

  #markStop() {
    this.#removeSubscriptionFromContainer();
    this.#stopInterval();
  }

  #startInterval() {
    if (this.#intervalId != null) {
      return;
    }
    // register the interval before refreshing so a re-entrant clear or dispose
    // during refresh can stop it via #stopInterval()
    this.#intervalId = setInterval(() => {
      this.#container.refresh();
    }, this.#intervalMs);
    this.#container.refresh();
  }

  #stopInterval() {
    if (this.#intervalId == null) {
      return;
    }
    clearInterval(this.#intervalId);
    this.#intervalId = undefined;
  }

  #addSubscriptionToContainer() {
    let lastValue = this.#container.hasText();
    this.#containerSubscription = () => {
      if (this.#disposed || this.#count === 0) {
        return;
      }
      if (this.#container[isDisposedSymbol]) {
        this.#stopInterval();
        return;
      }
      const hasItems = this.#container.hasText();
      if (hasItems != lastValue) {
        lastValue = hasItems;
        if (hasItems) {
          this.#startInterval();
        } else {
          this.#stopInterval();
          this.#container.refresh();
        }
      }
    };
    this.#container[onItemsChangedEventsSymbol].add(
      this.#containerSubscription,
    );
  }

  #removeSubscriptionFromContainer() {
    if (!this.#containerSubscription) {
      return;
    }
    this.#container[onItemsChangedEventsSymbol].delete(
      this.#containerSubscription,
    );
    this.#containerSubscription = undefined;
  }
}

/**
 * Global `StaticTextContainer` that can be shared amongst many libraries.
 * This writes the static text to stderr and gets the real console size.
 */
export const staticText: StaticTextContainer = new StaticTextContainer(
  (text) => {
    process.stderr.write(encoder.encode(text));
  },
  () => maybeConsoleSize(),
);

export const renderInterval: RenderInterval = new RenderInterval(staticText);

/** Renders the text items to a string using no knowledge of a `StaticTextContainer`. */
export function renderTextItems(
  items: ReadonlyArray<TextItem>,
  size?: ConsoleSize,
): string {
  size ??= maybeConsoleSize();
  const wasmItems = Array.from(resolveItems(items, size));
  return static_text_render_once(wasmItems, size?.columns, size?.rows) ?? "";
}

/** Helper to get the console size and return undefined if it's not available. */
export function maybeConsoleSize(): ConsoleSize | undefined {
  try {
    if (typeof process === "undefined" || process == null) {
      return undefined;
    }
    // prefer stderr since staticText writes there, falling back to stdout
    for (const streamName of ["stderr", "stdout"] as const) {
      try {
        const stream = process[streamName];
        if (!stream?.isTTY) {
          continue;
        }
        const columns = stream.columns;
        const rows = stream.rows;
        if (
          typeof columns === "number" &&
          typeof rows === "number" &&
          Number.isInteger(columns) &&
          Number.isInteger(rows) &&
          columns > 0 &&
          rows > 0
        ) {
          return { columns, rows };
        }
      } catch {
        // try the next stream
      }
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/** Convenience function for stripping ANSI codes.
 * Exposed because it's used in the rust crate. */
export function stripAnsiCodes(text: string): string {
  return strip_ansi_codes(text);
}

function* resolveDeferred(
  deferred: DeferredItem,
  size: ConsoleSize | undefined,
): Iterable<WasmTextItem> {
  const value = deferred(size);
  if (isReadonlyArray(value)) {
    yield* resolveItems(value, size);
  } else {
    yield* resolveItem(value, size);
  }
}

function isReadonlyArray(value: unknown): value is ReadonlyArray<unknown> {
  return Array.isArray(value);
}

function* resolveItems(
  value: ReadonlyArray<TextItem>,
  size: ConsoleSize | undefined,
): Iterable<WasmTextItem> {
  for (const item of value) {
    yield* resolveItem(item, size);
  }
}

function* resolveItem(
  item: TextItem,
  size: ConsoleSize | undefined,
): Iterable<WasmTextItem> {
  if (typeof item === "string") {
    yield { text: item };
  } else if (typeof item === "function") {
    yield* resolveDeferred(item, size);
  } else {
    const text = item.text;
    const indent = normalizeIndent(item.hangingIndent);
    if (typeof text === "function") {
      for (const value of resolveDeferred(text, size)) {
        const totalIndent = normalizeIndent(
          indent + (value.hangingIndent ?? 0),
        );
        yield totalIndent > 0
          ? { text: value.text, hangingIndent: totalIndent }
          : { text: value.text };
      }
    } else {
      yield indent > 0 ? { text, hangingIndent: indent } : { text };
    }
  }
}

function normalizeIndent(value: number | undefined): number {
  if (value == null || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.min(Math.trunc(value), 65_535);
}
