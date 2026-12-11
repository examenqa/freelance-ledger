const test = require("node:test");
const assert = require("node:assert/strict");
const progress = require("../src/shared/weekly-progress");
const { createDefaultData } = require("../src/shared/data-schema");

const entry = (id, contractId, weekStart, weekEnd, hours) => ({ id, employeeId: "employee", contractId, weekStart, weekEnd, hours, rateUsd: 11, totalUsd: hours * 11 });
const fixture = () => ({
  ...createDefaultData(),
  timeEntries: [
    entry("a1", "contract-a", "2026-10-12", "2026-10-18", 15),
    entry("a2", "contract-a", "2026-10-26", "2026-11-01", 7),
    entry("a0", "contract-a", "2026-10-19", "2026-10-25", 12.5),
    entry("b1", "contract-b", "2026-09-28", "2026-10-04", 9),
    { ...entry("other", "contract-a", "2026-11-30", "2026-12-06", 4), employeeId: "someone-else" },
    { ...entry("bad", "contract-a", "2026-13-01", "2026-13-07", 4) },
  ],
});

test("calendar weeks run Monday to Sunday across month, year and leap-day boundaries", () => {
  assert.deepEqual(progress.weekForDate("2027-01-01"), { weekStart: "2026-12-28", weekEnd: "2027-01-03" });
  assert.deepEqual(progress.weekForDate("2024-02-29"), { weekStart: "2024-02-26", weekEnd: "2024-03-03" });
  assert.throws(() => progress.weekForDate("2026-02-30"), /valid work date/);
});

test("the last entry is the latest recorded week per employee and contract, not the last one typed", () => {
  const data = fixture();
  assert.equal(progress.lastEntry(data, "employee", "contract-a").id, "a2");
  assert.equal(progress.lastEntry(data, "employee", "contract-b").id, "b1");
  assert.equal(progress.lastEntry(data, "employee", "contract-c"), null);
});

test("the next period starts the day after the last entry and ends that Sunday", () => {
  assert.deepEqual(progress.nextPeriodAfter(entry("x", "c", "2026-10-26", "2026-11-01", 1)), { weekStart: "2026-11-02", weekEnd: "2026-11-08" });
  assert.deepEqual(progress.nextPeriodAfter(entry("x", "c", "2026-10-26", "2026-10-29", 1)), { weekStart: "2026-10-30", weekEnd: "2026-11-01" });
  assert.equal(progress.nextPeriodAfter({ weekStart: "", weekEnd: "" }), null);
});

test("weeks to catch up counts the unlogged weeks up to and including the current week", () => {
  const data = fixture();
  assert.equal(progress.resumePoint(data, "employee", "contract-a", "2026-11-04").weeksToCatchUp, 1);
  assert.equal(progress.resumePoint(data, "employee", "contract-a", "2026-12-11").weeksToCatchUp, 6);
  assert.equal(progress.resumePoint(data, "employee", "contract-a", "2026-10-30").weeksToCatchUp, 0);
  const none = progress.resumePoint(data, "employee", "contract-c", "2026-12-11");
  assert.equal(none.lastEntry, null);
  assert.equal(none.next, null);
});

test("reading the resume point never changes the data", () => {
  const data = fixture();
  const before = JSON.stringify(data);
  progress.resumePoint(data, "employee", "contract-a", "2026-12-11");
  assert.equal(JSON.stringify(data), before);
});
