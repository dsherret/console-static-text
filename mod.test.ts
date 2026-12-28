import { RenderInterval, StaticTextContainer } from "./mod.ts";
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
  assertText("~MOVE0~~CLEAR_UNTIL_NEWLINE~~MOVE0~");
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
  assertText("~MOVE0~~CLEAR_UNTIL_NEWLINE~~MOVE0~");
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
  assertText("~MOVE0~~CLEAR_UNTIL_NEWLINE~~MOVE0~");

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
