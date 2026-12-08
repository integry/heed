import { expect, it } from "vitest";
import { rollUpRing, type CanvasItem } from "@heedwork/core";
import { rollUpBadge, stateBadge } from "./RadarBubble";
import { goal } from "./workspace-fixtures";

const now = Date.parse("2024-04-03T12:00:00Z");
const parent: CanvasItem = { ...goal, progress: { done: 0, total: 3 } };
const child = (id: string, extra: Partial<CanvasItem>): CanvasItem => ({
  ...goal,
  id,
  parent_id: parent.id,
  depth: 2,
  progress: { done: 0, total: 0 },
  ...extra,
});
const reopened = child("reopened", { reopen_count: 1 });
const blocked = child("blocked", { status: "blocked" });
const working = child("working", {
  status: "active",
  last_heartbeat_at: "2024-04-03T11:59:00Z",
});
const handoff = child("handoff", { handoff: 1 });

it("keeps a blocked or working descendant's badge beside a reopened one", () => {
  const items = [parent, reopened, blocked];
  // The roll-up ring still ranks reopened first for its other consumers.
  expect(rollUpRing(parent, items, [], now)).toBe("reopened");
  expect(rollUpBadge(parent, items, now)).toBe("blocked");
  expect(stateBadge(parent, null, rollUpBadge(parent, items, now), now)).toBe(
    "blocked",
  );
  expect(rollUpBadge(parent, [parent, reopened, working], now)).toBe("working");
  expect(rollUpBadge(parent, [parent, reopened], now)).toBeNull();
});

it("ranks needs, then blocked, then working, through grandchildren", () => {
  const grandchild = child("grand", { parent_id: blocked.id, handoff: 1 });
  expect(rollUpBadge(parent, [parent, working, blocked], now)).toBe("blocked");
  expect(rollUpBadge(parent, [parent, working, blocked, handoff], now)).toBe(
    "needs",
  );
  expect(rollUpBadge(parent, [parent, working, blocked, grandchild], now)).toBe(
    "needs",
  );
  // The parent's own state wins over its descendants'.
  expect(
    stateBadge({ ...parent, status: "blocked" }, "blocked", "needs", now),
  ).toBe("blocked");
});
