import {
  type DeferredItem,
  maybeConsoleSize,
  RenderInterval,
  renderTextItems,
  StaticTextContainer,
  StaticTextScope,
  stripAnsiCodes,
  type TextItem,
} from "./mod.ts";
import { assertEquals, assertStringIncludes, assertThrows } from "@std/assert";
import { delay } from "@std/async/delay";

function createVtsReplacements() {
  function vtsMoveUp(count: number) {
    if (count === 0) {
      throw new Error("Invalid.");
    }
    return `\x1B[${count}A`;
  }

  function vtsMoveDown(count: number) {
    if (count === 0) {
      throw new Error("Invalid.");
    }
    return `\x1B[${count}B`;
  }

  const vtsMoveToZeroCol = "\x1B[0G";
  const vtsClearCursorDown = "\x1B[2K\x1B[J";
  const vtsClearUntilNewline = "\x1B[K";

  const mappings: [string, string][] = [];
  for (let i = 1; i < 10; i++) {
    mappings.push([`~CUP${i}~`, vtsMoveUp(i)]);
    mappings.push([`~CDOWN${i}~`, vtsMoveDown(i)]);
  }
  mappings.push(["~CLEAR_CDOWN~", vtsClearCursorDown]);
  mappings.push(["~CLEAR_UNTIL_NEWLINE~", vtsClearUntilNewline]);
  mappings.push(["~MOVE0~", vtsMoveToZeroCol]);
  return mappings;
}

const replacements = createVtsReplacements();

function vtsReplace(text: string) {
  for (const replacement of replacements) {
    text = text.replaceAll(replacement[1], replacement[0]);
  }
  return text;
}

Deno.test("should set items", () => {
  let writtenText: string = "";
  const assertText = (text: string) => {
    assertEquals(vtsReplace(writtenText), text);
    writtenText = "";
  };

  const container = new StaticTextContainer(
    (text) => {
      writtenText += text;
    },
    () => ({ rows: 10, columns: 10 }),
  );
  const scope = container.createScope();
  scope.setText("Hello there this is a test");
  container.refresh();
  assertText("~MOVE0~~CLEAR_CDOWN~Hello\r\nthere this\r\nis a test~MOVE0~");
  scope.setText([{
    text: "something else",
    hangingIndent: 1,
  }]);
  container.refresh();
  assertText(
    "~MOVE0~~CUP2~something\r\n else~CLEAR_UNTIL_NEWLINE~~CDOWN1~~CLEAR_CDOWN~~CUP1~~MOVE0~",
  );

  const newScope = container.createScope();
  newScope.setText([{ text: "hello" }]);
  container.refresh();
  assertText("~MOVE0~~CUP1~something\r\n else\r\nhello~MOVE0~");

  newScope.logAbove("log");
  assertText(
    "~MOVE0~~CUP2~~CLEAR_CDOWN~~MOVE0~~CLEAR_CDOWN~log~MOVE0~\r\n~MOVE0~something\r\n else\r\nhello~MOVE0~",
  );
  container.clear();
  assertText("~MOVE0~~CUP2~~CLEAR_CDOWN~");
  newScope[Symbol.dispose]();
  container.refresh();
  assertText("~MOVE0~something\r\n else~MOVE0~");

  scope.setText(() => [
    "First",
    () => "Second",
  ]);
  newScope.refresh();
  assertText("~MOVE0~~CUP1~First~CLEAR_UNTIL_NEWLINE~\r\nSecond~MOVE0~");
});

Deno.test("logAbove does not clip items to fit console height", () => {
  let writtenText: string = "";

  // console is only 3 rows tall. if logAbove were clipped to fit the pinned
  // region's row budget, most of these 10 items would be dropped from the
  // top. logAbove writes to scrollback (which is unbounded), so every item
  // must be emitted regardless of console height.
  const container = new StaticTextContainer(
    (text) => {
      writtenText += text;
    },
    () => ({ rows: 3, columns: 40 }),
  );
  using scope = container.createScope();
  scope.setText("pinned");
  container.refresh();
  writtenText = "";

  const items = Array.from({ length: 10 }, (_, i) => `line ${i}`);
  scope.logAbove(items);
  for (let i = 0; i < 10; i++) {
    assertStringIncludes(writtenText, `line ${i}`);
  }
});

Deno.test("render interval basic", async () => {
  let writtenText: string = "";
  const assertText = (text: string) => {
    assertEquals(vtsReplace(writtenText), text);
    writtenText = "";
  };

  const container = new StaticTextContainer(
    (text) => {
      writtenText += text;
    },
    () => ({ rows: 10, columns: 10 }),
  );
  const interval = new RenderInterval(container);
  interval.intervalMs = 5;
  using stop = interval.start();

  const scope = container.createScope();

  scope.setText("1");
  await delay(10);
  assertText("~MOVE0~~CLEAR_CDOWN~1~MOVE0~");
  scope.setText("hello");
  assertText("");
  await delay(10);
  assertText("~MOVE0~hello~MOVE0~");
  stop[Symbol.dispose]();
  scope.setText("no more updates because disposed");
  await delay(10);
  assertText("");
});

Deno.test("render interval refreshes on disposal", () => {
  let writtenText: string = "";
  const assertText = (text: string) => {
    assertEquals(vtsReplace(writtenText), text);
    writtenText = "";
  };

  const container = new StaticTextContainer(
    (text) => {
      writtenText += text;
    },
    () => ({ rows: 20, columns: 20 }),
  );
  using renderInterval = new RenderInterval(container);
  {
    using _renderScope = renderInterval.start(); // updates the displayed text periodically
    using scope = container.createScope(); // make sure this is second
    scope.setText(`Downloading...`);
    container.refresh();
    assertText("~MOVE0~~CLEAR_CDOWN~Downloading...~MOVE0~");
  }
  assertText("~MOVE0~~CLEAR_CDOWN~");
});

Deno.test("render interval no using, doesn't leak interval", async () => {
  let writtenText: string = "";
  const assertText = (text: string) => {
    assertEquals(vtsReplace(writtenText), text);
    writtenText = "";
  };

  const container = new StaticTextContainer(
    (text) => {
      writtenText += text;
    },
    () => ({ rows: 10, columns: 10 }),
  );
  const interval = new RenderInterval(container);
  interval.intervalMs = 5;
  interval.start(); // no dispose

  {
    using scope = container.createScope();
    scope.setText("1");
    await delay(10);
    assertText("~MOVE0~~CLEAR_CDOWN~1~MOVE0~");
  }

  // deno should not complain here about leaked intervals
});

Deno.test("render interval starts and stops", async () => {
  let writtenText: string = "";
  const assertText = (text: string) => {
    assertEquals(vtsReplace(writtenText), text);
    writtenText = "";
  };

  const container = new StaticTextContainer(
    (text) => {
      writtenText += text;
    },
    () => ({ rows: 20, columns: 20 }),
  );
  using renderInterval = new RenderInterval(container);
  renderInterval.intervalMs = 10;
  using _renderScope = renderInterval.start(); // updates the displayed text periodically
  using scope = container.createScope(); // make sure this is second
  scope.setText(`Downloading...`);
  await delay(15);
  assertText("~MOVE0~~CLEAR_CDOWN~Downloading...~MOVE0~");
  scope.setText("New");
  assertText("");
  scope.setText("");
  // transitioning to no-items flushes clearance ANSI before the
  // interval stops, so the previously drawn pinned region is cleared
  // off screen rather than lingering as stale scrollback.
  assertText("~MOVE0~~CLEAR_CDOWN~");
  scope.setText("New"); // immediate render because interval restarts
  assertText("~MOVE0~New~MOVE0~");
});

Deno.test("render interval clears pinned region on transition to empty", async () => {
  let writtenText: string = "";
  const assertText = (text: string) => {
    assertEquals(vtsReplace(writtenText), text);
    writtenText = "";
  };

  const container = new StaticTextContainer(
    (text) => {
      writtenText += text;
    },
    () => ({ rows: 20, columns: 20 }),
  );
  using renderInterval = new RenderInterval(container);
  renderInterval.intervalMs = 10;
  using _renderScope = renderInterval.start();
  using scope = container.createScope();

  // draw once
  scope.setText("pinned");
  await delay(15);
  assertText("~MOVE0~~CLEAR_CDOWN~pinned~MOVE0~");

  // transition to empty: clearance should fire synchronously from the
  // setText call (via the subscription), not deferred to a later tick.
  scope.setText("");
  assertText("~MOVE0~~CLEAR_CDOWN~");

  // no further writes happen even after waiting past several tick intervals —
  // the interval was stopped when items went empty, so it's not redrawing.
  await delay(30);
  assertText("");

  // items come back: interval restarts and emits the new render. no stray
  // duplicate clearance or other artifacts from the earlier transition.
  scope.setText("back");
  assertText("~MOVE0~back~MOVE0~");
});

Deno.test("deferred rendering", () => {
  let writtenText: string = "";
  const assertText = (text: string) => {
    assertEquals(vtsReplace(writtenText), text);
    writtenText = "";
  };

  const container = new StaticTextContainer(
    (text) => {
      writtenText += text;
    },
    () => ({ rows: 20, columns: 20 }),
  );
  using scope = container.createScope();
  let i = 0;
  scope.setText(() => (i++).toString());
  scope.refresh();
  assertText("~MOVE0~~CLEAR_CDOWN~0~MOVE0~");
  scope.refresh();
  assertText("~MOVE0~1~MOVE0~");
  let j = 0;
  scope.setText([{
    text: () => `New: ${j++}`,
  }]);
  scope.refresh();
  assertText("~MOVE0~New: 0~MOVE0~");
  scope.refresh();
  assertText("~MOVE0~New: 1~MOVE0~");
});

Deno.test("render interval starts ticking when container already has text", async () => {
  let writtenText: string = "";
  const assertText = (text: string) => {
    assertEquals(vtsReplace(writtenText), text);
    writtenText = "";
  };

  const container = new StaticTextContainer(
    (text) => {
      writtenText += text;
    },
    () => ({ rows: 10, columns: 20 }),
  );
  using scope = container.createScope();
  let tick = 0;
  scope.setText(() => `tick ${tick++}`);

  using interval = new RenderInterval(container);
  interval.intervalMs = 5;
  {
    using _renderScope = interval.start();
    assertText("~MOVE0~~CLEAR_CDOWN~tick 0~MOVE0~");
    await delay(25);
    assertEquals(tick > 1, true);
    assertStringIncludes(writtenText, "tick 1");
    writtenText = "";
  }

  // restarting while the container still has text should also tick
  const tickBeforeRestart = tick;
  writtenText = "";
  {
    using _renderScope = interval.start();
    await delay(25);
    assertEquals(tick > tickBeforeRestart + 1, true);
    assertStringIncludes(writtenText, `tick ${tickBeforeRestart + 1}`);
  }
});

Deno.test("render interval does not leak timer on re-entrant clear during refresh", async () => {
  let sizeCalls = 0;
  const container = new StaticTextContainer(
    () => {},
    () => {
      sizeCalls++;
      return { rows: 10, columns: 20 };
    },
  );
  // intentionally omit `using` so Deno's timer sanitizer also catches any leak
  const interval = new RenderInterval(container);
  interval.intervalMs = 5;
  interval.start();
  const scope = container.createScope();
  scope.setText(() => {
    scope.setText("");
    return "transient";
  });

  const callsAfterSet = sizeCalls;
  await delay(25);
  assertEquals(sizeCalls, callsAfterSet);
});

Deno.test("render interval does not leak timer on re-entrant dispose during refresh", async () => {
  let sizeCalls = 0;
  const container = new StaticTextContainer(
    () => {},
    () => {
      sizeCalls++;
      return { rows: 10, columns: 20 };
    },
  );
  const interval = new RenderInterval(container);
  interval.intervalMs = 5;
  using scope = container.createScope();
  scope.setText(() => {
    interval[Symbol.dispose]();
    return "disposing";
  });

  const renderScope = interval.start();
  const callsAfterStart = sizeCalls;
  await delay(25);
  assertEquals(sizeCalls, callsAfterStart);
  // disposing the returned scope after the interval was disposed is a no-op
  renderScope[Symbol.dispose]();
  assertEquals(sizeCalls, callsAfterStart);

  // also verify re-entrant dispose followed by a throw
  const interval2 = new RenderInterval(container);
  interval2.intervalMs = 5;
  scope.setText(() => {
    interval2[Symbol.dispose]();
    throw new Error("boom after dispose");
  });
  assertThrows(() => interval2.start(), Error, "boom after dispose");
  const callsAfterThrow = sizeCalls;
  await delay(25);
  assertEquals(sizeCalls, callsAfterThrow);
  assertThrows(
    () => interval2.start(),
    Error,
    "Cannot call .start() on a disposed RenderInterval.",
  );
});

Deno.test("render interval cleans up subscription and timer if initial refresh throws", async () => {
  let writtenText: string = "";
  const container = new StaticTextContainer(
    (text) => {
      writtenText += text;
    },
    () => ({ rows: 10, columns: 20 }),
  );
  using scope = container.createScope();
  let tick = 0;
  scope.setText(() => {
    throw new Error("boom");
  });

  using interval = new RenderInterval(container);
  interval.intervalMs = 5;
  assertThrows(() => interval.start(), Error, "boom");

  // changing items after the failed start should not trigger a leaked subscription
  scope.setText("");
  scope.setText(() => `ok ${tick++}`);
  await delay(20);
  assertEquals(writtenText, "");
  assertEquals(tick, 0);

  // starting again after recovery should work cleanly with a single subscription
  using _renderScope = interval.start();
  assertEquals(vtsReplace(writtenText), "~MOVE0~~CLEAR_CDOWN~ok 0~MOVE0~");
  await delay(20);
  assertEquals(tick > 1, true);
});

Deno.test("scope does not mutate caller arrays and handles frozen arrays", () => {
  let writtenText = "";
  const container = new StaticTextContainer(
    (text) => {
      writtenText += text;
    },
    () => ({ rows: 10, columns: 40 }),
  );

  const items: TextItem[] = ["first", "second"];
  {
    using scope = container.createScope();
    scope.setText(items);
    items.push("mutated externally");
    container.refresh();
    assertEquals(
      vtsReplace(writtenText),
      "~MOVE0~~CLEAR_CDOWN~first\r\nsecond~MOVE0~",
    );
    writtenText = "";
  }
  assertEquals(items, ["first", "second", "mutated externally"]);

  const frozen = Object.freeze(["frozen item"]);
  using interval = new RenderInterval(container);
  interval.intervalMs = 5;
  using _renderScope = interval.start();
  {
    using scope = container.createScope();
    scope.setText(frozen);
    assertEquals(container.hasText(), true);
    scope.logAbove(frozen);
  }
  assertEquals(container.hasText(), false);
  assertEquals(frozen, ["frozen item"]);
  container.logAbove(frozen);
  assertStringIncludes(
    renderTextItems(frozen, { rows: 10, columns: 40 }),
    "frozen item",
  );
  // deferred item returning a readonly array also works
  assertStringIncludes(
    renderTextItems([() => frozen], { rows: 10, columns: 40 }),
    "frozen item",
  );
});

Deno.test("disposed scope ignores setText and double disposal", () => {
  const container = new StaticTextContainer(
    () => {},
    () => ({ rows: 10, columns: 40 }),
  );
  let hasTextCalls = 0;
  const origHasText = container.hasText.bind(container);
  container.hasText = () => {
    hasTextCalls++;
    return origHasText();
  };

  using interval = new RenderInterval(container);
  interval.intervalMs = 5;
  using _renderScope = interval.start();

  const scope = container.createScope();
  scope.setText("hello");
  scope[Symbol.dispose]();
  const callsAfterDispose = hasTextCalls;
  scope[Symbol.dispose]();
  assertEquals(hasTextCalls, callsAfterDispose);

  scope.setText("after dispose");
  assertEquals(hasTextCalls, callsAfterDispose);
  assertEquals(origHasText(), false);
});

Deno.test("scope disposal stops all RenderIntervals and preserves original error if refresh throws", async () => {
  let sizeCalls = 0;
  let throwOnSize = false;
  let sizeErrorCount = 0;
  const container = new StaticTextContainer(
    () => {},
    () => {
      sizeCalls++;
      if (throwOnSize) {
        sizeErrorCount++;
        throw new Error(`size failed #${sizeErrorCount}`);
      }
      return { rows: 10, columns: 40 };
    },
  );
  // omit `using` so Deno's timer sanitizer verifies both timers stop
  const interval1 = new RenderInterval(container);
  interval1.intervalMs = 5;
  interval1.start();

  const interval2 = new RenderInterval(container);
  interval2.intervalMs = 5;
  interval2.start();

  const scope = container.createScope();
  scope.setText("active");
  throwOnSize = true;
  // first error from refresh() must not be masked by listener refresh errors,
  // and both intervals must still stop their timers
  assertThrows(() => scope[Symbol.dispose](), Error, "size failed #1");
  assertEquals(container.hasText(), false);

  const callsAfterDispose = sizeCalls;
  await delay(25);
  assertEquals(sizeCalls, callsAfterDispose);
});

Deno.test("items-changed notification handles self-disposal", async () => {
  let writes = 0;
  const container = new StaticTextContainer(
    () => {
      writes++;
    },
    () => ({ rows: 10, columns: 40 }),
  );
  const interval1 = new RenderInterval(container);
  interval1.intervalMs = 5;
  interval1.start();

  let tick = 0;
  using interval2 = new RenderInterval(container);
  interval2.intervalMs = 5;
  using _renderScope2 = interval2.start();

  using scope = container.createScope();
  scope.setText(() => {
    // interval1's listener runs first and disposes interval1 during refresh
    interval1[Symbol.dispose]();
    return `tick ${tick++}`;
  });

  // both interval1's refresh and interval2's initial refresh ran synchronously
  assertEquals(tick, 2);
  // interval2 must continue ticking on its own timer
  await delay(25);
  assertEquals(tick > 2, true);
  assertEquals(writes > 1, true);
});

Deno.test("items-changed notification does not invoke a sibling RenderInterval disposed by an earlier listener", async () => {
  let sizeCalls = 0;
  const container = new StaticTextContainer(
    () => {},
    () => {
      sizeCalls++;
      return { rows: 10, columns: 40 };
    },
  );
  using interval1 = new RenderInterval(container);
  interval1.intervalMs = 5;
  using _renderScope1 = interval1.start();

  // omit `using` so Deno's timer sanitizer also catches if interval2 resurrects
  const interval2 = new RenderInterval(container);
  interval2.intervalMs = 5;
  interval2.start();

  using scope = container.createScope();
  scope.setText(() => {
    // interval1's listener runs first and disposes interval2 before interval2's
    // listener is visited; interval2 must not be invoked or start a timer
    interval2[Symbol.dispose]();
    return "hello";
  });

  // stop interval1; only a resurrected interval2 could keep ticking
  _renderScope1[Symbol.dispose]();
  const callsAfterStop = sizeCalls;
  await delay(25);
  assertEquals(sizeCalls, callsAfterStop);
});

Deno.test("scope union overloads for setText and logAbove", () => {
  let writtenText = "";
  const container = new StaticTextContainer(
    (text) => {
      writtenText += text;
    },
    () => ({ rows: 10, columns: 40 }),
  );
  using scope = container.createScope();
  const set = (v: ReadonlyArray<TextItem> | string | DeferredItem) =>
    scope.setText(v);
  const log = (v: ReadonlyArray<TextItem> | string) => scope.logAbove(v);

  set(["a", "b"]);
  container.refresh();
  assertEquals(vtsReplace(writtenText), "~MOVE0~~CLEAR_CDOWN~a\r\nb~MOVE0~");

  writtenText = "";
  set("single");
  container.refresh();
  assertStringIncludes(writtenText, "single");

  writtenText = "";
  set(() => "deferred");
  container.refresh();
  assertStringIncludes(writtenText, "deferred");

  writtenText = "";
  log("logged");
  assertStringIncludes(writtenText, "logged");

  writtenText = "";
  log(["logged 1", "logged 2"]);
  assertStringIncludes(writtenText, "logged 1");
  assertStringIncludes(writtenText, "logged 2");
});

Deno.test("empty items clear state and omit spurious output", () => {
  let writtenText = "";
  const assertText = (text: string) => {
    assertEquals(vtsReplace(writtenText), text);
    writtenText = "";
  };

  let size = { rows: 10, columns: 20 };
  const container = new StaticTextContainer(
    (text) => {
      writtenText += text;
    },
    () => size,
  );

  // untouched container emits nothing on refresh, clear, or empty scope disposal
  container.refresh();
  assertText("");
  container.clear();
  assertText("");
  {
    using _emptyScope = container.createScope();
  }
  assertText("");

  // withTempClear and logAbove on an empty container do not emit trailing clear sequences
  container.logAbove("hello");
  assertText("~MOVE0~~CLEAR_CDOWN~hello~MOVE0~\r\n");

  // multi-line pinned text clears cleanly and leaves no lingering state
  const scope = container.createScope();
  scope.setText(["line 1", "line 2"]);
  container.refresh();
  assertText("~MOVE0~~CLEAR_CDOWN~line 1\r\nline 2~MOVE0~");

  scope.setText("");
  container.refresh();
  assertText("~MOVE0~~CUP1~~CLEAR_CDOWN~");

  // subsequent clear or resize + refresh emits nothing when already empty
  container.clear();
  assertText("");
  size = { rows: 15, columns: 30 };
  container.refresh();
  assertText("");

  // deferred returning [] also clears
  scope.setText("active");
  container.refresh();
  assertText("~MOVE0~~CLEAR_CDOWN~active~MOVE0~");
  scope.setText(() => []);
  container.refresh();
  assertText("~MOVE0~~CLEAR_CDOWN~");
  scope[Symbol.dispose]();
  assertText("");

  assertEquals(renderTextItems([], { rows: 10, columns: 20 }), "");
});

Deno.test("empty string TextItems render as blank lines and logAbove handles empty inputs", () => {
  let writtenText = "";
  const assertText = (text: string) => {
    assertEquals(vtsReplace(writtenText), text);
    writtenText = "";
  };

  let sizeCalls = 0;
  const container = new StaticTextContainer(
    (text) => {
      writtenText += text;
    },
    () => {
      sizeCalls++;
      return { rows: 10, columns: 20 };
    },
  );
  using scope = container.createScope();

  scope.setText(["header", "", "body"]);
  container.refresh();
  assertText("~MOVE0~~CLEAR_CDOWN~header\r\n\r\nbody~MOVE0~");

  scope.setText([{ text: "a" }, { text: "" }, { text: "b" }]);
  container.refresh();
  assertText(
    "~MOVE0~~CUP2~a~CLEAR_UNTIL_NEWLINE~\r\n\r\nb~CLEAR_UNTIL_NEWLINE~~MOVE0~",
  );

  scope.setText(["x", () => "", "y"]);
  container.refresh();
  assertText("~MOVE0~~CUP2~x\r\n\r\ny~MOVE0~");

  // logAbove([]) skips console size lookup and flicker-clearing;
  // logAbove([() => []]) still resolves size for the deferred item without writing
  const callsBeforeEmptyLog = sizeCalls;
  scope.logAbove([]);
  assertText("");
  assertEquals(sizeCalls, callsBeforeEmptyLog);
  let deferredSize: { rows: number; columns: number } | undefined;
  scope.logAbove([
    (size) => {
      deferredSize = size;
      return [];
    },
  ]);
  assertText("");
  assertEquals(sizeCalls, callsBeforeEmptyLog + 1);
  assertEquals(deferredSize, { rows: 10, columns: 20 });

  // logAbove("") emits a blank line above the pinned region
  scope.logAbove("");
  assertText(
    "~MOVE0~~CUP2~~CLEAR_CDOWN~~MOVE0~~CLEAR_CDOWN~~MOVE0~\r\n~MOVE0~x\r\n\r\ny~MOVE0~",
  );

  // logAbove with embedded empty string preserves the blank line
  scope.logAbove(["top", "", "bottom"]);
  assertText(
    "~MOVE0~~CUP2~~CLEAR_CDOWN~~MOVE0~~CLEAR_CDOWN~top\r\n\r\nbottom~MOVE0~\r\n~MOVE0~x\r\n\r\ny~MOVE0~",
  );

  // renderTextItems preserves blank lines
  assertEquals(
    vtsReplace(renderTextItems(["one", "", "two"], { rows: 10, columns: 20 })),
    "~MOVE0~~CLEAR_CDOWN~one\r\n\r\ntwo~MOVE0~",
  );

  // smoke test stripAnsiCodes across the Wasm boundary
  assertEquals(stripAnsiCodes("\x1b[31mhello\x1b[0m ✅"), "hello ✅");
});

Deno.test("DetailedTextItem supports extra non-serializable properties and prototype getters", () => {
  let textReads = 0;
  let indentReads = 0;
  class RowItem {
    get text() {
      textReads++;
      return "getter row text";
    }
    get hangingIndent() {
      indentReads++;
      return 2;
    }
  }

  const circular: Record<string, unknown> = {
    text: "option with callback",
    hangingIndent: 1,
    onSelect: () => {},
    tag: Symbol("tag"),
  };
  circular.self = circular;

  const rendered = renderTextItems(
    [
      circular as unknown as TextItem,
      new RowItem(),
      {
        text: () => circular as unknown as TextItem,
        hangingIndent: 1,
      },
    ],
    { columns: 12, rows: 10 },
  );
  assertEquals(textReads, 1);
  assertEquals(indentReads, 1);
  assertEquals(
    vtsReplace(rendered),
    "~MOVE0~~CLEAR_CDOWN~option with\r\n callback\r\ngetter row\r\n  text\r\noption with\r\n  callback~MOVE0~",
  );
});

Deno.test("Wasm boundary handles out-of-range and non-finite dimensions and hangingIndent", () => {
  // 65536 must clamp to u16::MAX rather than wrapping to 0
  assertEquals(
    vtsReplace(
      renderTextItems(["hello world"], { columns: 65536, rows: 65536 }),
    ),
    "~MOVE0~~CLEAR_CDOWN~hello world~MOVE0~",
  );

  // Infinity and NaN dimensions act as unbounded rather than wrapping to 0
  assertEquals(
    vtsReplace(
      renderTextItems(["hello world"], { columns: Infinity, rows: Infinity }),
    ),
    "~MOVE0~~CLEAR_CDOWN~hello world~MOVE0~",
  );
  assertEquals(
    vtsReplace(
      renderTextItems(["hello world"], { columns: NaN, rows: NaN }),
    ),
    "~MOVE0~~CLEAR_CDOWN~hello world~MOVE0~",
  );

  // negative rows clamp to 0 (renders nothing) rather than wrapping to 65535
  assertEquals(
    renderTextItems(["hello"], { columns: 10, rows: -1 }),
    "",
  );

  // StaticTextContainer renderRefreshText and renderClearText also normalize dimensions
  const container = new StaticTextContainer(
    () => {},
    () => ({ columns: 20, rows: 10 }),
  );
  using scope = container.createScope();
  scope.setText(["line 1", "line 2"]);
  assertEquals(
    vtsReplace(
      container.renderRefreshText({ columns: Infinity, rows: Infinity }) ?? "",
    ),
    "~MOVE0~~CLEAR_CDOWN~line 1\r\nline 2~MOVE0~",
  );
  assertEquals(
    vtsReplace(
      container.renderClearText({ columns: Infinity, rows: Infinity }) ?? "",
    ),
    "~MOVE0~~CUP1~~CLEAR_CDOWN~",
  );
  assertEquals(
    vtsReplace(
      container.renderRefreshText({ columns: 65536, rows: NaN }) ?? "",
    ),
    "~MOVE0~~CLEAR_CDOWN~line 1\r\nline 2~MOVE0~",
  );
  assertEquals(
    vtsReplace(container.renderClearText({ columns: NaN, rows: 65536 }) ?? ""),
    "~MOVE0~~CUP1~~CLEAR_CDOWN~",
  );
  assertEquals(
    container.renderRefreshText({ columns: 10, rows: -1 }),
    undefined,
  );

  // negative, float, non-finite, and oversized hangingIndent are normalized cleanly;
  // 65538 would wrap to 2 under mod-65536 instead of clamping to u16::MAX
  assertEquals(
    vtsReplace(
      renderTextItems(
        [
          { text: "aaaa bbbb cccc", hangingIndent: -3 },
          { text: "aaaa bbbb cccc", hangingIndent: 2.9 },
          { text: "aaaa bbbb cccc", hangingIndent: NaN },
          { text: "aaaa bbbb cccc", hangingIndent: Infinity },
          { text: "aaaa bbbb cccc", hangingIndent: 65538 },
          {
            text: () => ({ text: "aaaa bbbb cccc", hangingIndent: 2 }),
            hangingIndent: -5,
          },
        ],
        { columns: 10, rows: 20 },
      ),
    ),
    "~MOVE0~~CLEAR_CDOWN~aaaa bbbb\r\ncccc\r\naaaa bbbb\r\n  cccc\r\naaaa bbbb\r\ncccc\r\naaaa bbbb\r\ncccc\r\naaaa bbbb\r\ncccc\r\naaaa bbbb\r\n  cccc~MOVE0~",
  );
});

Deno.test("maybeConsoleSize prefers stderr and validates positive integer dimensions", () => {
  const origStderr = Object.getOwnPropertyDescriptor(process, "stderr");
  const origStdout = Object.getOwnPropertyDescriptor(process, "stdout");
  const setStreams = (stderr: unknown, stdout: unknown) => {
    Object.defineProperty(process, "stderr", {
      value: stderr,
      configurable: true,
    });
    Object.defineProperty(process, "stdout", {
      value: stdout,
      configurable: true,
    });
  };

  try {
    // prefers stderr over stdout when both are valid TTYs
    setStreams(
      { isTTY: true, columns: 100, rows: 30 },
      { isTTY: true, columns: 80, rows: 24 },
    );
    assertEquals(maybeConsoleSize(), { columns: 100, rows: 30 });

    // falls back to stdout when stderr reports 0x0 or undefined dimensions
    setStreams(
      { isTTY: true, columns: 0, rows: 0 },
      { isTTY: true, columns: 80, rows: 24 },
    );
    assertEquals(maybeConsoleSize(), { columns: 80, rows: 24 });

    setStreams(
      { isTTY: true, columns: undefined, rows: undefined },
      { isTTY: true, columns: 80, rows: 24 },
    );
    assertEquals(maybeConsoleSize(), { columns: 80, rows: 24 });

    // falls back to stdout when stderr is missing, throws on access, or throws on isTTY
    setStreams(undefined, { isTTY: true, columns: 90, rows: 25 });
    assertEquals(maybeConsoleSize(), { columns: 90, rows: 25 });

    Object.defineProperty(process, "stderr", {
      get() {
        throw new Error("EBADF");
      },
      configurable: true,
    });
    assertEquals(maybeConsoleSize(), { columns: 90, rows: 25 });

    setStreams(
      {
        get isTTY() {
          throw new Error("boom");
        },
      },
      { isTTY: true, columns: 90, rows: 25 },
    );
    assertEquals(maybeConsoleSize(), { columns: 90, rows: 25 });

    // returns undefined when neither stream has valid positive integer dimensions
    setStreams(
      { isTTY: true, columns: 0, rows: 24 },
      { isTTY: true, columns: 80, rows: 0 },
    );
    assertEquals(maybeConsoleSize(), undefined);

    setStreams(
      { isTTY: true, columns: -1, rows: 24 },
      { isTTY: true, columns: 80, rows: -Infinity },
    );
    assertEquals(maybeConsoleSize(), undefined);

    setStreams(
      { isTTY: true, columns: NaN, rows: 24 },
      { isTTY: true, columns: Infinity, rows: 24 },
    );
    assertEquals(maybeConsoleSize(), undefined);

    setStreams(
      { isTTY: true, columns: 80, rows: 0.5 },
      { isTTY: false, columns: 80, rows: 24 },
    );
    assertEquals(maybeConsoleSize(), undefined);
  } finally {
    if (origStderr) {
      Object.defineProperty(process, "stderr", origStderr);
    } else {
      Reflect.deleteProperty(process, "stderr");
    }
    if (origStdout) {
      Object.defineProperty(process, "stdout", origStdout);
    } else {
      Reflect.deleteProperty(process, "stdout");
    }
  }
});

Deno.test("StaticTextContainer disposal frees Wasm state, stops intervals, and guards reuse", async () => {
  let writtenText = "";
  let sizeCalls = 0;
  const container = new StaticTextContainer(
    (text) => {
      writtenText += text;
    },
    () => {
      sizeCalls++;
      return { columns: 40, rows: 10 };
    },
  );
  // keep undisposedInterval never-disposed so Deno's timer sanitizer genuinely
  // verifies container[Symbol.dispose]() stops active timers
  const undisposedInterval = new RenderInterval(container);
  undisposedInterval.intervalMs = 5;
  undisposedInterval.start();

  const interval = new RenderInterval(container);
  interval.intervalMs = 5;
  const renderScope = interval.start();
  const scope = container.createScope();
  scope.setText("running");
  assertEquals(vtsReplace(writtenText), "~MOVE0~~CLEAR_CDOWN~running~MOVE0~");
  writtenText = "";

  container[Symbol.dispose]();
  // double disposal is a no-op
  container[Symbol.dispose]();
  assertEquals(writtenText, "");
  assertEquals(container.hasText(), false);

  // active intervals stopped ticking when container was disposed
  const callsAfterDispose = sizeCalls;
  await delay(25);
  assertEquals(sizeCalls, callsAfterDispose);

  // cleanup of previously created scopes and render scopes is safe after container disposal
  scope.setText("ignored");
  assertEquals(container.hasText(), false);
  const expected = "Cannot use a disposed StaticTextContainer.";
  assertThrows(() => scope.refresh(), Error, expected);
  assertThrows(() => scope.logAbove("hi"), Error, expected);
  assertThrows(
    () => interval.start(),
    Error,
    "Cannot call .start() on a RenderInterval with a disposed StaticTextContainer.",
  );
  scope[Symbol.dispose]();
  renderScope[Symbol.dispose]();
  interval[Symbol.dispose]();

  // operations on a disposed container throw clear JS errors instead of Wasm null-pointer errors
  assertThrows(() => container.createScope(), Error, expected);
  assertThrows(() => new StaticTextScope(container), Error, expected);
  assertThrows(() => container.refresh(), Error, expected);
  assertThrows(() => container.clear(), Error, expected);
  assertThrows(() => container.renderRefreshText(), Error, expected);
  assertThrows(() => container.renderClearText(), Error, expected);
  assertThrows(() => container.logAbove("hi"), Error, expected);
  assertThrows(() => container.logAbove([]), Error, expected);
  assertThrows(() => container.withTempClear(() => {}), Error, expected);

  const interval2 = new RenderInterval(container);
  assertThrows(
    () => interval2.start(),
    Error,
    "Cannot call .start() on a RenderInterval with a disposed StaticTextContainer.",
  );
});

Deno.test("StaticTextContainer supports using declaration and re-entrant disposal", async () => {
  // live `using` block disposes scope (clearing output) and then container in LIFO order
  let writtenText = "";
  let leakedRef: StaticTextContainer;
  {
    using container = new StaticTextContainer(
      (text) => {
        writtenText += text;
      },
      () => ({ columns: 40, rows: 10 }),
    );
    leakedRef = container;
    using scope = container.createScope();
    scope.setText("hello");
    container.refresh();
    assertEquals(vtsReplace(writtenText), "~MOVE0~~CLEAR_CDOWN~hello~MOVE0~");
    writtenText = "";
  }
  assertEquals(vtsReplace(writtenText), "~MOVE0~~CLEAR_CDOWN~");
  assertThrows(
    () => leakedRef.refresh(),
    Error,
    "Cannot use a disposed StaticTextContainer.",
  );

  // re-entrant disposal during deferred item evaluation stops remaining items and skips Wasm call
  let secondItemCalled = false;
  let deferredWritten = "";
  const container1 = new StaticTextContainer(
    (text) => {
      deferredWritten += text;
    },
    () => ({ columns: 40, rows: 10 }),
  );
  // omit `using` so Deno's timer sanitizer checks the interval stops on re-entrant dispose
  const interval = new RenderInterval(container1);
  interval.intervalMs = 5;
  interval.start();
  const scope1 = container1.createScope();
  scope1.setText([
    () => {
      container1[Symbol.dispose]();
      return "disposing";
    },
    () => {
      secondItemCalled = true;
      return "should not run";
    },
  ]);
  assertEquals(secondItemCalled, false);
  assertEquals(deferredWritten, "");
  await delay(25);

  // re-entrant disposal inside getConsoleSize during refresh and clear
  let disposeOnSize = false;
  const container2 = new StaticTextContainer(
    () => {},
    () => {
      if (disposeOnSize) {
        container2[Symbol.dispose]();
      }
      return { columns: 40, rows: 10 };
    },
  );
  const scope2 = container2.createScope();
  scope2.setText("hi");
  container2.refresh();
  disposeOnSize = true;
  assertEquals(container2.renderClearText(), undefined);

  const container3 = new StaticTextContainer(
    () => {},
    () => {
      container3[Symbol.dispose]();
      return { columns: 40, rows: 10 };
    },
  );
  assertEquals(container3.renderRefreshText(), undefined);

  // re-entrant disposal inside onWriteText during logAbove clear suppresses the logAbove write
  let logAboveWrites = 0;
  let disposeOnWrite = false;
  const container4 = new StaticTextContainer(
    () => {
      logAboveWrites++;
      if (disposeOnWrite) {
        container4[Symbol.dispose]();
      }
    },
    () => ({ columns: 40, rows: 10 }),
  );
  const scope4 = container4.createScope();
  scope4.setText("pinned");
  container4.refresh();
  logAboveWrites = 0;
  disposeOnWrite = true;
  container4.logAbove("should not write after dispose");
  assertEquals(logAboveWrites, 1);

  // disposing inside withTempClear action does not fail in finally
  let tempClearText = "";
  const container5 = new StaticTextContainer(
    (text) => {
      tempClearText += text;
    },
    () => ({ columns: 40, rows: 10 }),
  );
  const scope5 = container5.createScope();
  scope5.setText("hello");
  container5.refresh();
  tempClearText = "";
  container5.withTempClear(() => {
    container5[Symbol.dispose]();
  });
  assertEquals(vtsReplace(tempClearText), "~MOVE0~~CLEAR_CDOWN~");
});
