import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DebugEventsViewer } from "./DebugEventsViewer";
import { recorded } from "./test/debugEvents";
import type { DebugEventDto, RecordedDebugEventDto } from "./types";

let sequence = 0;
/** An event of span `span`, whose parent is `parent`. */
function at(span: string, parent: string, type: string, payload: DebugEventDto["payload"]): RecordedDebugEventDto {
  const item = recorded(++sequence, type, "info", payload);
  return { ...item, event: { ...item.event, trace: { ...item.event.trace, spanId: span, parentSpanId: parent } } };
}

const run = [
  at("run", "root", "operation.started", { operation: "agent.run", relatedRefs: ["agent:coding", "workflow:coding@1"] }),
  at("step", "run", "operation.started", { operation: "workflow.step", relatedRefs: ["step:plan"] }),
  at("step", "run", "operation.finished", { operation: "workflow.step", relatedRefs: ["step:plan"], durationMs: 5 }),
  at("run", "root", "operation.finished", { operation: "agent.run", durationMs: 9 }),
];

/** jsdom has no layout: make the viewer believe it is `width` pixels wide. */
function widthOf(width: number) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width, height: 800, top: 0, left: 0, right: width, bottom: 800, x: 0, y: 0, toJSON() {} });
}

beforeEach(() => {
  sequence = 0;
});
afterEach(() => vi.restoreAllMocks());

it("on a phone shows the trace and its details one after the other, with a way back", () => {
  widthOf(390);
  render(<DebugEventsViewer events={run} />);
  expect(screen.getByRole("list", { name: "Trace" })).toBeInTheDocument();
  expect(screen.queryByRole("complementary", { name: "Span details" })).not.toBeInTheDocument();

  fireEvent.click(within(screen.getByRole("list", { name: "Trace" })).getAllByRole("button", { name: /Step/ })[0]!);
  expect(screen.getByRole("complementary", { name: "Span details" })).toBeInTheDocument();
  expect(screen.queryByRole("list", { name: "Trace" })).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Back to trace" }));
  expect(screen.getByRole("list", { name: "Trace" })).toBeInTheDocument();
  expect(screen.queryByRole("complementary", { name: "Span details" })).not.toBeInTheDocument();
});

it("on a wide screen keeps the list and the details side by side", () => {
  widthOf(1200);
  render(<DebugEventsViewer events={run} />);
  expect(screen.getByRole("list", { name: "Trace" })).toBeInTheDocument();
  expect(screen.getByRole("complementary", { name: "Span details" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Back to trace" })).not.toBeInTheDocument();
});

it("uses short labels on a phone and the full ones on a wide screen", () => {
  widthOf(390);
  const { unmount } = render(<DebugEventsViewer events={run} />);
  expect(screen.getByText("Events")).toBeInTheDocument();
  expect(screen.queryByText("All events")).not.toBeInTheDocument();
  unmount();
  widthOf(1200);
  render(<DebugEventsViewer events={run} />);
  expect(screen.getByText("All events")).toBeInTheDocument();
});

it("draws a long run in pages, so a phone is not asked to draw thousands of rows at once", () => {
  widthOf(390);
  const many = Array.from({ length: 700 }, (_, index) =>
    recorded(index + 1, "progress.reported", "info", { summary: `Event number ${index + 1}` }),
  );
  render(<DebugEventsViewer events={many} />);
  fireEvent.click(screen.getByText("Events"));
  expect(screen.getAllByRole("listitem")).toHaveLength(300);
  expect(screen.getByText("Event number 1")).toBeInTheDocument();
  expect(screen.queryByText("Event number 301")).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Show 300 more (400 hidden)" }));
  expect(screen.getAllByRole("listitem")).toHaveLength(600);
  fireEvent.click(screen.getByRole("button", { name: "Show 100 more (100 hidden)" }));
  expect(screen.getAllByRole("listitem")).toHaveLength(700);
  expect(screen.queryByRole("button", { name: /hidden/ })).not.toBeInTheDocument();
});

it("while following a live run, shows the newest events and offers the earlier ones", () => {
  widthOf(1200);
  const many = Array.from({ length: 400 }, (_, index) =>
    recorded(index + 1, "progress.reported", "info", { summary: `Event number ${index + 1}` }),
  );
  render(<DebugEventsViewer events={many} live />);
  fireEvent.click(screen.getByText("All events"));
  expect(screen.getByText("Event number 400")).toBeInTheDocument();
  expect(screen.queryByText("Event number 1")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Show 100 earlier (100 hidden)" })).toBeInTheDocument();
});
