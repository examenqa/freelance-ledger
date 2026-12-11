(function attachWeeklyProgress(root) {
  // "Where you left off": the latest recorded work entry for each contract, and the
  // week that follows it. Read-only: this module never writes to the data file.
  const validation = root.PaymentTrackerWorkValidation || (typeof require !== "undefined" ? require("./work-validation") : null);
  const contractId = (value) => value === "__agency__" ? "" : value || "";

  function shiftDate(value, days) {
    if (!validation.isCalendarDate(value)) throw new Error("Choose a valid work date.");
    const date = new Date(`${value}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  }

  function weekForDate(value) {
    if (!validation.isCalendarDate(value)) throw new Error("Choose a valid work date.");
    const day = new Date(`${value}T12:00:00Z`).getUTCDay();
    const weekStart = shiftDate(value, day === 0 ? -6 : 1 - day);
    return { weekStart, weekEnd: shiftDate(weekStart, 6) };
  }

  function validPeriod(entry) {
    return entry && validation.isCalendarDate(entry.weekStart) && validation.isCalendarDate(entry.weekEnd) && entry.weekStart <= entry.weekEnd;
  }

  // The latest work entry (by period end, then start) for one employee and contract.
  function lastEntry(data, employeeId, selectedContract) {
    const wanted = contractId(selectedContract);
    return (data.timeEntries || [])
      .filter((entry) => entry.employeeId === employeeId && contractId(entry.contractId) === wanted && validPeriod(entry))
      .sort((a, b) => b.weekEnd.localeCompare(a.weekEnd) || b.weekStart.localeCompare(a.weekStart))[0] || null;
  }

  // The period to log after an entry: the day after it ends, through that calendar week's Sunday.
  function nextPeriodAfter(entry) {
    if (!validPeriod(entry)) return null;
    const weekStart = shiftDate(entry.weekEnd, 1);
    return { weekStart, weekEnd: weekForDate(weekStart).weekEnd };
  }

  // Number of whole calendar weeks from `next` up to and including the current week.
  function weeksToCatchUp(next, today) {
    if (!next || !validation.isCalendarDate(today)) return 0;
    const current = weekForDate(today).weekStart;
    const nextWeek = weekForDate(next.weekStart).weekStart;
    if (nextWeek > current) return 0;
    const days = (Date.parse(`${current}T12:00:00Z`) - Date.parse(`${nextWeek}T12:00:00Z`)) / 86400000;
    return Math.round(days / 7) + 1;
  }

  function resumePoint(data, employeeId, selectedContract, today) {
    const entry = lastEntry(data, employeeId, selectedContract);
    const next = entry ? nextPeriodAfter(entry) : null;
    return { contractId: contractId(selectedContract), lastEntry: entry, next, weeksToCatchUp: weeksToCatchUp(next, today) };
  }

  const api = { shiftDate, weekForDate, lastEntry, nextPeriodAfter, weeksToCatchUp, resumePoint };
  root.PaymentTrackerWeeklyProgress = api;
  if (typeof module !== "undefined") module.exports = api;
})(typeof globalThis === "undefined" ? window : globalThis);
