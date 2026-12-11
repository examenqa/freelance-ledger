const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createDefaultData, validateData } = require("../src/shared/data-schema");

function fixture() {
  return {
    ...createDefaultData(),
    sources: [{ id: "source", name: "Synthetic Upwork" }],
    clients: [{ id: "client", sourceId: "source", name: "Synthetic client" }],
    contracts: [{ id: "contract", sourceId: "source", clientId: "client", name: "Synthetic contract", priceUsd: 25, serviceChargeMode: "FIXED", serviceChargePercent: 10, gstMode: "RCM", gstPercent: 18 }],
    employees: [{ id: "employee", name: "Synthetic person", email: "review@example.invalid", phone: "synthetic phone", bankAccount: "synthetic account", ifsc: "synthetic ifsc", bankName: "synthetic bank", notes: "old note", extraField: "keep me" }],
    employeeRates: [{ id: "rate", employeeId: "employee", contractId: "contract", rateUsd: 11, noAgencyCut: false }],
  };
}

function harness(initialData = fixture()) {
  const nodes = new Map();
  const writes = [];
  const alerts = [];
  const activations = [];
  const selects = [];
  const storage = new Map();
  let nextId = 0;
  function element() {
    const classes = new Set();
    const listeners = new Map();
    return {
      value: "", textContent: "", dataset: {}, children: [], elements: {}, attributes: {}, listeners,
      classList: {
        add: (name) => classes.add(name), remove: (name) => classes.delete(name), contains: (name) => classes.has(name),
        toggle(name, force) { const add = force ?? !classes.has(name); add ? classes.add(name) : classes.delete(name); return add; },
      },
      addEventListener(type, listener) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(listener); },
      removeEventListener(type, listener) { listeners.get(type)?.delete(listener); },
      dispatch(type, event = {}) { return Promise.all([...(listeners.get(type) || [])].map((fn) => fn({ currentTarget: this, target: this, preventDefault() {}, stopPropagation() {}, ...event }))); },
      setAttribute(name, value) { this.attributes[name] = value; },
      removeAttribute(name) { delete this.attributes[name]; },
      setCustomValidity(message) { this.validationMessage = message; },
      reportValidity() { this.reportedValidity = true; return !this.validationMessage; },
      focus() { this.focused = true; },
      replaceChildren(...children) { this.children = children; this.textContent = ""; },
      append(child) { this.children.push(child); if (child.id) nodes.set(`#${child.id}`, child); },
      reset() { Object.values(this.elements).forEach((input) => { input.value = ""; }); },
      querySelector(selector) { return get(selector); },
      querySelectorAll() { return []; },
    };
  }
  function get(selector) {
    if (selector === "#weekly-progress" && !nodes.has(selector)) return null;
    const control = selector.match(/^(#[\w-]+) (?:input|select)\[name=['"]([^'"]+)['"]\]$/);
    if (control) {
      const form = get(control[1]);
      if (!form.elements[control[2]]) form.elements[control[2]] = element();
      return form.elements[control[2]];
    }
    if (!nodes.has(selector)) nodes.set(selector, element());
    return nodes.get(selector);
  }
  const time = get("#time-form");
  time.id = "time-form";
  for (const name of ["employeeId", "contractId", "weekStart", "weekEnd", "hours", "notes", "editId"]) time.elements[name] = Object.assign(element(), { name, form: time });
  const employee = get("#employee-form");
  employee.id = "employee-form";
  for (const name of ["name", "email", "phone", "bankAccount", "ifsc", "bankName", "notes", "editId"]) employee.elements[name] = Object.assign(element(), { name, form: employee });
  const body = element();
  const window = element();
  Object.assign(window, {
    PaymentTrackerCalculations: require("../src/shared/calculations"),
    PaymentTrackerIncomingPayments: require("../src/shared/incoming-payment-updates"),
    PaymentTrackerFinancialDisplay: require("../src/shared/financial-display"),
    PaymentTrackerWorkValidation: require("../src/shared/work-validation"),
    PaymentTrackerWeeklyProgress: require("../src/shared/weekly-progress"),
    localStorage: { getItem: (key) => storage.get(key) || null, setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key) },
    requestAnimationFrame: (fn) => fn(), scrollTo() {}, scrollY: 0,
    tracker: {
      async saveData(data) {
        // Exercise the JSON boundary and production schema without a filesystem.
        const serialized = JSON.parse(JSON.stringify(data));
        const validation = validateData(serialized);
        assert.equal(validation.valid, true, validation.errors.join(" "));
        writes.push(serialized);
        return serialized;
      },
    },
  });
  class SyntheticFormData {
    constructor(form) { this.form = form; }
    entries() { return Object.entries(this.form.elements).map(([name, input]) => [name, input.value]); }
  }
  const context = vm.createContext({
    window, document: { querySelector: get, querySelectorAll: (selector) => selector === "select[data-options]" ? selects : [], body, createElement: element },
    console, structuredClone, FormData: SyntheticFormData,
    crypto: { randomUUID: () => `synthetic-new-${++nextId}` },
    alert: (message) => alerts.push(message), confirm: () => true,
    initialData: structuredClone(initialData), activations,
  });
  const source = fs.readFileSync(path.join(__dirname, "../src/renderer.js"), "utf8");
  const bootCall = source.lastIndexOf("\nboot(");
  assert.ok(bootCall >= 0, "Renderer entry-point boundary must remain explicit for isolated handler tests");
  vm.runInContext(source.slice(0, bootCall), context);
  vm.runInContext("data = initialData; const actualReset = reset; render = () => {}; reset = () => {}; activateTab = (tab) => activations.push(tab); activateSetupFormTab = (tab) => activations.push(tab); bindForms();", context);
  return {
    get, body, window, writes, alerts, activations, selects, storage,
    data: () => JSON.parse(vm.runInContext("JSON.stringify(data)", context)),
    call(name, ...args) { context.callArgs = args; return vm.runInContext(`${name}(...callArgs)`, context); },
    fill(values) { Object.entries(values).forEach(([name, value]) => { time.elements[name].value = value; }); },
    submit: () => time.dispatch("submit"),
  };
}

const workValues = { employeeId: "employee", contractId: "contract", weekStart: "2026-11-02", weekEnd: "2026-11-08", hours: "6", notes: "synthetic work", editId: "" };

test("new Weekly Work writes its effective rate and total through the actual submit handler", async () => {
  const h = harness();
  h.fill(workValues);
  await h.submit();
  assert.equal(h.writes.length, 1);
  const entry = h.writes[0].timeEntries[0];
  assert.equal(entry.rateUsd, 11);
  assert.equal(entry.totalUsd, 66);
  assert.equal(entry.hours, 6);
  assert.equal(entry.contractId, "contract");
});

test("work edit preserves its id/extra fields and leaves unrelated historical work unchanged", async () => {
  const initial = fixture();
  initial.timeEntries = [
    { id: "edited", ...workValues, hours: 6, rateUsd: 11, totalUsd: 66, extraField: "preserve" },
    { id: "history", employeeId: "employee", contractId: "contract", weekStart: "2026-10-19", weekEnd: "2026-10-25", hours: 3, rateUsd: 9, totalUsd: 27, notes: "historical" },
  ];
  const h = harness(initial);
  h.fill({ ...workValues, editId: "edited", notes: "changed note" });
  await h.submit();
  const entries = h.writes[0].timeEntries;
  assert.equal(entries.length, 2);
  assert.equal(entries[0].id, "edited");
  assert.equal(entries[0].rateUsd, 11);
  assert.equal(entries[0].totalUsd, 66);
  assert.equal(entries[0].extraField, "preserve");
  assert.deepEqual(entries[1], initial.timeEntries[1]);
});

test("new no-agency-cut work retains the existing pass-through formula", async () => {
  const initial = fixture();
  initial.employeeRates[0].noAgencyCut = true;
  const h = harness(initial);
  h.fill({ ...workValues, hours: "2" });
  await h.submit();
  assert.equal(h.writes[0].timeEntries[0].rateUsd, 22.02);
  assert.equal(h.writes[0].timeEntries[0].totalUsd, 44.04);
});

test("an explicit active rate is used instead of an archived first-match rate", () => {
  const initial = fixture();
  initial.employeeRates.unshift({ id: "archived-rate", employeeId: "employee", contractId: "contract", rateUsd: 9, archived: true });
  const h = harness(initial);
  assert.equal(h.call("effectiveRateForEntry", { employeeId: "employee", contractId: "contract", rateUsd: 11 }, initial.employeeRates[1]), 11);
});

test("notes-only edits preserve historical rates/totals exactly, including absent legacy fields", async () => {
  const initial = fixture();
  initial.employeeRates[0].rateUsd = 19;
  initial.timeEntries = [
    { id: "old-rate", ...workValues, hours: 6, rateUsd: 8, totalUsd: 48 },
    { id: "legacy", employeeId: "employee", contractId: "contract", weekStart: "2026-10-19", weekEnd: "2026-10-25", hours: 3, totalUsd: 0, notes: "old" },
  ];
  const h = harness(initial);
  h.fill({ ...workValues, editId: "old-rate", notes: "new note" });
  await h.submit();
  assert.equal(h.writes[0].timeEntries[0].rateUsd, 8);
  assert.equal(h.writes[0].timeEntries[0].totalUsd, 48);
  h.fill({ ...workValues, editId: "legacy", weekStart: "2026-10-19", weekEnd: "2026-10-25", hours: "3", notes: "legacy new note" });
  await h.submit();
  // An older entry with no saved pay rate stores the current rate when it is re-saved.
  const legacy = h.writes[1].timeEntries.find((item) => item.id === "legacy");
  assert.equal(legacy.rateUsd, 19);
  assert.equal(legacy.totalUsd, 57);
  assert.equal(legacy.notes, "legacy new note");
});

test("financially changed work stores its applicable rate without rewriting other work", async () => {
  const initial = fixture();
  initial.timeEntries = [{ id: "changed", ...workValues, hours: 6, rateUsd: 8, totalUsd: 48 }];
  const h = harness(initial);
  h.fill({ ...workValues, editId: "changed", hours: "7" });
  await h.submit();
  assert.equal(h.writes[0].timeEntries[0].rateUsd, 11);
  assert.equal(h.writes[0].timeEntries[0].totalUsd, 77);
});

for (const [name, overrides, field] of [
  ["negative hours", { hours: "-5" }, "hours"],
  ["zero hours", { hours: "0" }, "hours"],
  ["impossible date", { weekStart: "2026-02-30" }, "weekStart"],
  ["reversed period", { weekEnd: "2026-11-01" }, "weekEnd"],
]) {
  test(`actual work submit rejects ${name} with feedback and no storage mutation`, async () => {
    const initial = fixture();
    const h = harness(initial);
    h.fill({ ...workValues, ...overrides });
    await h.submit();
    assert.equal(h.writes.length, 0);
    assert.deepEqual(h.data(), initial);
    assert.ok(h.get("#time-validation-message").textContent);
    assert.ok(h.get("#time-form").elements[field].validationMessage);
    assert.equal(h.get("#time-form").elements[field].focused, true);
  });
}

test("new overlapping work is blocked and offers Edit for the existing record", async () => {
  const initial = fixture();
  initial.timeEntries = [{ id: "existing", ...workValues, hours: 6, rateUsd: 11, totalUsd: 66 }];
  const h = harness(initial);
  h.fill({ ...workValues, weekStart: "2026-11-05", weekEnd: "2026-11-11" });
  await h.submit();
  assert.equal(h.writes.length, 0);
  assert.deepEqual(h.data(), initial);
  const edit = h.get("#time-validation-message").children[0];
  assert.match(edit.textContent, /Edit 2026-11-02 to 2026-11-08/);
  await edit.dispatch("click");
  assert.equal(h.get("#time-form").elements.editId.value, "existing");
  assert.equal(h.get("#time-form").elements.weekStart.value, "2026-11-02");
  assert.equal(h.writes.length, 0);
});

test("notes-only legacy-overlap edits save while changed overlapping hours are blocked", async () => {
  const initial = fixture();
  initial.timeEntries = [
    { id: "existing", ...workValues, hours: 6, rateUsd: 8, totalUsd: 48 },
    { id: "legacy-overlap", employeeId: "employee", contractId: "contract", weekStart: "2026-11-05", weekEnd: "2026-11-11", hours: 2, rateUsd: 9, totalUsd: 18 },
  ];
  const h = harness(initial);
  h.fill({ ...workValues, editId: "existing", notes: "notes only" });
  await h.submit();
  assert.equal(h.writes.length, 1);
  assert.equal(h.writes[0].timeEntries[0].rateUsd, 8);
  assert.equal(h.writes[0].timeEntries[0].totalUsd, 48);
  assert.deepEqual(h.writes[0].timeEntries[1], initial.timeEntries[1]);
  h.fill({ ...workValues, editId: "existing", hours: "7" });
  await h.submit();
  assert.equal(h.writes.length, 1, "Blocked financial edit must not save");
  assert.equal(h.data().timeEntries[0].hours, 6);
});

for (const scenario of [
  { name: "scheduled", actualDate: null, expected: "2026-11-19" },
  { name: "actual", actualDate: "2026-11-20", expected: "2026-11-20" },
  { name: "existing actual", actualDate: null, existingDate: "2026-11-20", expected: "2026-11-20" },
]) {
  test(`payout ${scenario.name} date branch persists status and transaction through the actual click handler`, async () => {
    const initial = fixture();
    initial.timeEntries = [{ id: "work", ...workValues, hours: 6, rateUsd: 11, totalUsd: 66 }];
    const payoutId = "employee|2026-11-02|2026-11-08";
    initial.payouts = [{ id: payoutId, payoutDate: "2026-11-19", employeeId: "employee", paid: Boolean(scenario.existingDate), paidDate: scenario.existingDate || "" }];
    const h = harness(initial);
    const wrap = { scrollTop: 120, parentElement: { id: "generated-payouts-table" } };
    const button = { dataset: { payoutPaid: payoutId }, closest: (selector) => selector === ".table-wrap" ? wrap : null };
    const target = { closest: (selector) => selector === "[data-payout-paid]" ? button : null };
    const pending = h.body.dispatch("click", { target });
    if (scenario.actualDate) {
      await h.get("#payout-paid-no").dispatch("click");
      h.get("#payout-paid-date").value = scenario.actualDate;
    }
    h.get("#payout-paid-transaction").value = " SYNTHETIC-TXN ";
    await h.get("#payout-paid-save").dispatch("click");
    await pending;
    assert.equal(h.writes.length, 1);
    assert.deepEqual(h.writes[0].payoutPaymentStatus[payoutId], { paid: true, paidDate: scenario.expected, transactionId: "SYNTHETIC-TXN" });
    assert.equal(h.writes[0].payouts[0].paid, true);
    assert.equal(h.writes[0].payouts[0].paidDate, scenario.expected);
    assert.equal(h.get("#payout-paid-modal").classList.contains("hidden"), true);
  });
}

for (const cancel of ["escape", "backdrop"]) {
  test(`payout ${cancel} cancellation leaves synthetic data unchanged`, async () => {
    const initial = fixture();
    const h = harness(initial);
    const result = h.call("openPayoutPaidDialog", { payoutDate: "2026-11-19" });
    if (cancel === "escape") await h.window.dispatch("keydown", { key: "Escape" });
    else await h.get("#payout-paid-modal").dispatch("click");
    assert.equal(await result, null);
    assert.equal(h.writes.length, 0);
    assert.deepEqual(h.data(), initial);
    assert.equal(h.get("#payout-paid-save").listeners.get("click").size, 0);
  });
}

test("payout blank actual date stays open with field feedback, then accepts a valid date", async () => {
  const h = harness();
  const result = h.call("openPayoutPaidDialog", { payoutDate: "2026-11-19" });
  await h.get("#payout-paid-no").dispatch("click");
  h.get("#payout-paid-date").value = "";
  await h.get("#payout-paid-save").dispatch("click");
  assert.equal(h.get("#payout-paid-modal").classList.contains("hidden"), false);
  assert.match(h.get("#payout-paid-date").validationMessage, /actual paid date/);
  assert.equal(h.get("#payout-paid-date").reportedValidity, true);
  h.get("#payout-paid-date").value = "2026-11-20";
  await h.get("#payout-paid-save").dispatch("click");
  assert.equal((await result).paidDate, "2026-11-20");
});

test("employee Edit opens all existing fields and saving preserves identity and linked work", async () => {
  const initial = fixture();
  initial.timeEntries = [{ id: "history", ...workValues, hours: 6, rateUsd: 11, totalUsd: 66 }];
  const h = harness(initial);
  h.call("editItem", "employees", "employee");
  assert.deepEqual(h.activations, ["setup", "setup-employee-form"]);
  const form = h.get("#employee-form");
  for (const field of ["name", "email", "phone", "bankAccount", "ifsc", "bankName", "notes"]) assert.equal(form.elements[field].value, initial.employees[0][field]);
  assert.equal(form.elements.editId.value, "employee");
  assert.equal(h.writes.length, 0, "Opening an edit form must not save");
  form.elements.name.value = "Synthetic revised person";
  await form.dispatch("submit");
  assert.equal(h.writes[0].employees.length, 1);
  assert.equal(h.writes[0].employees[0].id, "employee");
  assert.equal(h.writes[0].employees[0].name, "Synthetic revised person");
  assert.equal(h.writes[0].employees[0].extraField, "keep me");
  assert.deepEqual(h.writes[0].employeeRates, initial.employeeRates);
  assert.deepEqual(h.writes[0].timeEntries, initial.timeEntries);
});

test("new work ignores archived rates and rejects archived employees or contract parents", async () => {
  const initial = fixture();
  initial.employeeRates.unshift({ ...initial.employeeRates[0], id: "archived-rate", rateUsd: 9, archived: true });
  const h = harness(initial);
  assert.equal(h.call("activeEmployeeRate", "employee", "contract").id, "rate");
  h.fill(workValues);
  await h.submit();
  assert.equal(h.writes[0].timeEntries[0].rateUsd, 11);
  for (const collection of ["employees", "sources", "clients", "contracts"]) {
    const blockedData = fixture();
    blockedData[collection][0].archived = true;
    const blocked = harness(blockedData);
    blocked.fill(workValues);
    await blocked.submit();
    assert.equal(blocked.writes.length, 0, collection);
    assert.match(blocked.get("#time-validation-message").textContent, collection === "contracts" ? /is closed\. Reopen it in Setup/ : /is archived .*Restore it in Setup/);
    assert.equal(blocked.call("employeeContractOptions", "employee").length, 0);
  }
});

test("an unchanged archived historical edit preserves absent rate fields and original identity", async () => {
  const initial = fixture();
  initial.employees[0].archived = true;
  initial.employeeRates[0].archived = true;
  initial.timeEntries = [{ id: "legacy", ...workValues, hours: 6, totalUsd: 0 }];
  const h = harness(initial);
  h.fill({ ...workValues, editId: "legacy", notes: "only notes" });
  await h.submit();
  assert.equal(h.writes[0].timeEntries[0].id, "legacy");
  assert.equal(Object.hasOwn(h.writes[0].timeEntries[0], "rateUsd"), false);
  assert.equal(h.writes[0].timeEntries[0].totalUsd, 0);
});

test("archive-aware choices hide inactive setup rows except the explicit historical edit selection", () => {
  const initial = fixture();
  initial.employees[0].archived = true;
  initial.timeEntries = [{ id: "history", ...workValues, hours: 6, rateUsd: 11, totalUsd: 66 }];
  const h = harness(initial);
  const employee = h.get("#time-form").elements.employeeId;
  employee.dataset.options = "employees";
  employee.dataset.placeholder = "Select employee";
  const contract = h.get("#time-form").elements.contractId;
  contract.dataset.options = "employee-contracts";
  contract.dataset.placeholder = "Select contract";
  h.selects.push(employee, contract);
  h.call("fillSelects");
  assert.doesNotMatch(employee.innerHTML, /value="employee"/);
  h.call("editItem", "timeEntries", "history");
  assert.match(employee.innerHTML, /Synthetic person \(historical selection\)/);
  assert.match(contract.innerHTML, /historical selection/);
  assert.equal(employee.value, "employee");
  assert.equal(h.get("#time-form").elements.editId.value, "history");
  assert.equal(h.writes.length, 0);
  assert.match(h.call("setupStateBadge", "employees", initial.employees[0]), /Archived/);
  assert.match(h.call("setupItemAction", "employees", initial.employees[0], "person"), /data-restore-collection="employees"/);
});

test("work context persists only navigation fields and safely restores an active selection", () => {
  const h = harness();
  h.call("restoreWorkContext");
  h.fill({ ...workValues, hours: "999", notes: "draft must stay private to memory" });
  h.call("persistWorkContext", "weekly-work");
  const stored = JSON.parse(h.storage.get("payment-tracker-work-context-v1"));
  assert.deepEqual(Object.keys(stored).sort(), ["contractId", "employeeId", "tab", "weekEnd", "weekStart"]);
  const reopened = harness();
  reopened.storage.set("payment-tracker-work-context-v1", JSON.stringify({ ...stored, hours: "999", notes: "ignored legacy draft" }));
  reopened.call("restoreWorkContext");
  const form = reopened.get("#time-form");
  assert.equal(form.elements.employeeId.value, "employee");
  assert.equal(form.elements.contractId.value, "contract");
  assert.equal(form.elements.weekStart.value, "2026-11-02");
  assert.equal(form.elements.hours.value, "");
  assert.equal(form.elements.notes.value, "");
  assert.equal(reopened.writes.length, 0);
});

test("context restoration excludes archived choices and storage failures do not block work", () => {
  const initial = fixture();
  initial.employees[0].archived = true;
  const h = harness(initial);
  h.storage.set("payment-tracker-work-context-v1", JSON.stringify({ tab: "weekly-work", ...workValues }));
  h.call("restoreWorkContext");
  assert.equal(h.get("#time-form").elements.employeeId.value, "");
  assert.equal(h.get("#time-form").elements.contractId.value, "");
  const restricted = harness();
  restricted.window.localStorage.getItem = () => { throw new Error("synthetic storage denied"); };
  restricted.window.localStorage.setItem = () => { throw new Error("synthetic storage denied"); };
  assert.doesNotThrow(() => restricted.call("restoreWorkContext"));
  restricted.fill(workValues);
  assert.doesNotThrow(() => restricted.call("persistWorkContext", "weekly-work"));
});

test("Time Save reset retains its week/employee/contract and unrelated form resets leave it alone", () => {
  const h = harness();
  h.fill({ ...workValues, editId: "editing" });
  h.call("restoreWorkContext");
  const form = h.get("#time-form");
  h.call("actualReset", form);
  assert.equal(form.elements.employeeId.value, "employee");
  assert.equal(form.elements.contractId.value, "contract");
  assert.equal(form.elements.weekStart.value, "2026-11-02");
  assert.equal(form.elements.weekEnd.value, "2026-11-08");
  for (const field of ["hours", "notes", "editId"]) assert.equal(form.elements[field].value, "");
  const expense = h.get("#expense-form");
  expense.id = "expense-form";
  h.call("actualReset", expense);
  assert.equal(form.elements.weekStart.value, "2026-11-02");
  assert.equal(form.elements.contractId.value, "contract");
});

test("explicit dataset switch clears navigation restoration without changing financial records", () => {
  const h = harness();
  h.fill(workValues);
  h.call("restoreWorkContext");
  h.call("persistWorkContext", "weekly-work");
  const before = h.data();
  h.call("resetWeeklyProgressContext");
  assert.equal(h.storage.has("payment-tracker-work-context-v1"), false);
  assert.equal(h.get("#time-form").elements.employeeId.value, "");
  assert.equal(h.get("#time-form").elements.hours.value, "");
  assert.deepEqual(h.data(), before);
  assert.equal(h.writes.length, 0);
});

function paidWorkFixture() {
  const initial = fixture();
  initial.timeEntries = [{ id: "paid-work", ...workValues, hours: 6, rateUsd: 11, totalUsd: 66 }];
  const payoutId = "employee|2026-11-02|2026-11-08";
  initial.payouts = [{ id: payoutId, employeeId: "employee", weekStart: "2026-11-02", weekEnd: "2026-11-08", payoutDate: "2026-11-19", paid: true, paidDate: "2026-11-20", transactionId: "SYNTHETIC-PAID", totalUsd: 66, totalInr: 5280, totalHours: 6, contracts: [{ contractId: "contract", hours: 6, rateUsd: 11, totalUsd: 66, exchangeRate: 80, totalInr: 5280 }], note: "Stored paid note" }];
  initial.payoutPaymentStatus[payoutId] = { paid: true, paidDate: "2026-11-20", transactionId: "SYNTHETIC-PAID" };
  return initial;
}

test("hours in a paid week still save, and the paid payout is kept and explained", async () => {
  const initial = paidWorkFixture();
  const changed = harness(initial);
  changed.fill({ ...workValues, editId: "paid-work", hours: "7" });
  await changed.submit();
  assert.equal(changed.writes.length, 1);
  assert.equal(changed.writes[0].timeEntries[0].hours, 7);
  assert.deepEqual(changed.writes[0].payouts, initial.payouts);
  assert.deepEqual(changed.writes[0].payoutPaymentStatus, initial.payoutPaymentStatus);
  assert.match(changed.get("#time-validation-message").textContent, /Saved 7 hrs .*already marked paid, so the paid amount was left unchanged/);
  const additionData = paidWorkFixture();
  additionData.contracts.push({ ...additionData.contracts[0], id: "another-contract" });
  additionData.employeeRates.push({ ...additionData.employeeRates[0], id: "another-rate", contractId: "another-contract" });
  const addition = harness(additionData);
  addition.fill({ ...workValues, contractId: "another-contract" });
  await addition.submit();
  assert.equal(addition.writes.length, 1, "Another contract's work in a paid week is not blocked");
  assert.equal(addition.writes[0].timeEntries.length, 2);
  assert.deepEqual(addition.writes[0].payouts, additionData.payouts);
});

test("paid-period notes-only edits preserve stored financial and payout snapshots exactly", async () => {
  const initial = paidWorkFixture();
  initial.employeeRates[0].rateUsd = 19;
  const h = harness(initial);
  h.fill({ ...workValues, editId: "paid-work", notes: "notes only" });
  await h.submit();
  assert.equal(h.writes.length, 1);
  assert.equal(h.writes[0].timeEntries[0].rateUsd, 11);
  assert.equal(h.writes[0].timeEntries[0].totalUsd, 66);
  assert.deepEqual(h.writes[0].payouts, initial.payouts);
  assert.deepEqual(h.writes[0].payoutPaymentStatus, initial.payoutPaymentStatus);
});

test("a week marked paid only in the status map is not rebuilt by new work", async () => {
  const initial = paidWorkFixture();
  initial.payouts = [];
  initial.timeEntries = [];
  const h = harness(initial);
  h.fill(workValues);
  await h.submit();
  assert.equal(h.writes.length, 1);
  assert.equal(h.writes[0].payouts.length, 0);
  assert.match(h.get("#time-validation-message").textContent, /already marked paid/);
});

test("failed work persistence restores memory/progress and a retry can save without phantom overlap", async () => {
  const initial = fixture();
  initial.weeklyProgress = { "employee|contract|2026-11-02|2026-11-08": { employeeId: "employee", contractId: "contract", weekStart: "2026-11-02", weekEnd: "2026-11-08", status: "no-work" } };
  const h = harness(initial);
  const persist = h.window.tracker.saveData;
  let first = true;
  h.window.tracker.saveData = async (...args) => {
    if (first) { first = false; throw new Error("synthetic disk failure"); }
    return persist(...args);
  };
  h.fill(workValues);
  await h.submit();
  assert.equal(h.writes.length, 0);
  assert.deepEqual(h.data(), initial);
  assert.equal(h.get("#time-form").elements.hours.value, "6");
  assert.match(h.get("#time-validation-message").textContent, /Hours were not saved because the data file could not be written: synthetic disk failure/);
  await h.submit();
  assert.equal(h.writes.length, 1);
  assert.equal(h.writes[0].timeEntries.length, 1);
  assert.equal(h.writes[0].timeEntries[0].rateUsd, 11);
  assert.equal(h.writes[0].timeEntries[0].totalUsd, 66);
  assert.equal(h.writes[0].payouts[0].totalUsd, 66);
  assert.deepEqual(h.writes[0].weeklyProgress, initial.weeklyProgress, "Older progress markers are kept as stored");
});

test("rate assignment retains archived history while replacing the active assignment only", async () => {
  const initial = fixture();
  const archived = { ...initial.employeeRates[0], id: "old-rate", rateUsd: 9, archived: true, legacyNote: "keep" };
  initial.employeeRates.unshift(archived);
  initial.timeEntries = [{ id: "history", ...workValues, hours: 6, rateUsd: 11, totalUsd: 66 }];
  const h = harness(initial);
  for (const [field, value] of Object.entries({ employeeId: "employee", contractId: "contract", noAgencyCut: "false", rateUsd: "13" })) h.get(`#rate-form input[name='${field}']`).value = value;
  await h.get("#rate-form").dispatch("submit");
  assert.equal(h.writes.length, 1);
  assert.equal(h.writes[0].employeeRates.length, 2);
  assert.deepEqual(h.writes[0].employeeRates[0], archived);
  assert.equal(h.call("activeEmployeeRate", "employee", "contract").rateUsd, 13);
  assert.deepEqual(h.writes[0].timeEntries, initial.timeEntries);
});

test("payout failed save keeps the dialog/values and original status until a successful retry", async () => {
  const initial = paidWorkFixture();
  initial.payouts[0].paid = false;
  initial.payouts[0].paidDate = "";
  initial.payoutPaymentStatus[initial.payouts[0].id] = { paid: false };
  const h = harness(initial);
  const persist = h.window.tracker.saveData;
  h.window.tracker.saveData = async () => { throw new Error("synthetic disk failure"); };
  const button = { dataset: { payoutPaid: initial.payouts[0].id }, closest: () => null };
  const pending = h.body.dispatch("click", { target: { closest: (selector) => selector === "[data-payout-paid]" ? button : null } });
  await h.get("#payout-paid-no").dispatch("click");
  h.get("#payout-paid-date").value = "2026-11-21";
  h.get("#payout-paid-transaction").value = "SYNTHETIC-RETRY";
  await h.get("#payout-paid-save").dispatch("click");
  assert.equal(h.writes.length, 0);
  assert.deepEqual(h.data(), initial);
  assert.equal(h.get("#payout-paid-modal").classList.contains("hidden"), false);
  assert.equal(h.get("#payout-paid-date").value, "2026-11-21");
  assert.equal(h.get("#payout-paid-transaction").value, "SYNTHETIC-RETRY");
  assert.match(h.get("#payout-paid-message").textContent, /Payment was not saved/);
  h.window.tracker.saveData = persist;
  await h.get("#payout-paid-save").dispatch("click");
  await pending;
  assert.equal(h.writes.length, 1);
  assert.equal(h.writes[0].payouts[0].paid, true);
  assert.equal(h.writes[0].payouts[0].paidDate, "2026-11-21");
  assert.equal(h.writes[0].payouts[0].transactionId, "SYNTHETIC-RETRY");
  assert.equal(h.get("#payout-paid-modal").classList.contains("hidden"), true);
});

test("payout cancellation after a failed save still leaves all stored and in-memory fields unchanged", async () => {
  const initial = fixture();
  const h = harness(initial);
  const result = h.call("openPayoutPaidDialog", { payoutDate: "2026-11-19" }, async () => { throw new Error("synthetic denied"); });
  await h.get("#payout-paid-save").dispatch("click");
  await h.window.dispatch("keydown", { key: "Escape" });
  assert.equal(await result, null);
  assert.deepEqual(h.data(), initial);
  assert.equal(h.writes.length, 0);
});

test("rate failed save retains the original assignment and retry uses the preserved entered rate", async () => {
  const initial = fixture();
  initial.employeeRates.unshift({ ...initial.employeeRates[0], id: "archived-rate", rateUsd: 9, archived: true });
  const h = harness(initial);
  const persist = h.window.tracker.saveData;
  h.window.tracker.saveData = async () => { throw new Error("synthetic disk failure"); };
  for (const [field, value] of Object.entries({ employeeId: "employee", contractId: "contract", noAgencyCut: "false", rateUsd: "13" })) h.get(`#rate-form input[name='${field}']`).value = value;
  await h.get("#rate-form").dispatch("submit");
  assert.equal(h.writes.length, 0);
  assert.deepEqual(h.data(), initial);
  assert.equal(h.call("activeEmployeeRate", "employee", "contract").rateUsd, 11);
  assert.equal(h.get("#rate-form input[name='rateUsd']").value, "13");
  assert.match(h.get("#rate-save-message").textContent, /Rate was not saved/);
  h.window.tracker.saveData = persist;
  await h.get("#rate-form").dispatch("submit");
  assert.equal(h.writes.length, 1);
  assert.equal(h.call("activeEmployeeRate", "employee", "contract").rateUsd, 13);
  assert.deepEqual(h.writes[0].employeeRates[0], initial.employeeRates[0]);
});

test("Where you left off lists each contract's last entry and Continue fills the next week", async () => {
  const initial = fixture();
  initial.contracts.push({ ...initial.contracts[0], id: "second", name: "Second synthetic contract" });
  initial.employeeRates.push({ ...initial.employeeRates[0], id: "second-rate", contractId: "second" });
  initial.timeEntries = [
    { id: "late", ...workValues, weekStart: "2026-10-26", weekEnd: "2026-11-01", hours: 7, rateUsd: 11, totalUsd: 77 },
    { id: "early", ...workValues, weekStart: "2026-10-19", weekEnd: "2026-10-25", hours: 12.5, rateUsd: 11, totalUsd: 137.5 },
  ];
  const h = harness(initial);
  h.fill({ employeeId: "employee", contractId: "", hours: "", notes: "", editId: "" });
  h.call("renderWeeklyProgress");
  const html = h.get("#weekly-progress").innerHTML;
  assert.match(html, /Where you left off/);
  assert.match(html, /2026-10-26 to 2026-11-01<br><small>7 hrs/);
  assert.match(html, /data-progress-start="2026-11-02" data-progress-end="2026-11-08">Log next week/);
  assert.match(html, /No entries yet/);
  assert.doesNotMatch(html, /Mark week complete|Confirm No work|Earlier 12 weeks/);
  const button = { dataset: { progressAction: "continue", progressEmployee: "employee", progressContract: "contract", progressStart: "2026-11-02", progressEnd: "2026-11-08" } };
  h.call("handleWeeklyProgressAction", { target: { closest: () => button } });
  const form = h.get("#time-form");
  assert.equal(form.elements.contractId.value, "contract");
  assert.equal(form.elements.weekStart.value, "2026-11-02");
  assert.equal(form.elements.weekEnd.value, "2026-11-08");
  assert.equal(form.elements.hours.focused, true);
  assert.equal(h.writes.length, 0, "Viewing or continuing never writes data");
});

test("hours save without any employee pay rate and create no payout", async () => {
  const initial = fixture();
  initial.employeeRates = [];
  const h = harness(initial);
  assert.deepEqual(h.call("employeeContractOptions", "employee").map(([id]) => id), ["contract"], "Contracts are offered without a rate");
  h.fill(workValues);
  await h.submit();
  assert.equal(h.writes.length, 1);
  const entry = h.writes[0].timeEntries[0];
  assert.equal(entry.hours, 6);
  assert.equal(entry.noPayout, true);
  assert.equal(Object.hasOwn(entry, "rateUsd"), false);
  assert.equal(h.writes[0].payouts.length, 0);
  assert.match(h.get("#time-validation-message").textContent, /^Saved 6 hrs for 2026-11-02 to 2026-11-08\.$/);
  const gross = h.call("timeEntryGrossTotal", entry);
  assert.equal(gross, 150, "Income still uses the contract price");
});

test("adding a pay rate later and changing the hours links the entry to payouts again", async () => {
  const initial = fixture();
  initial.timeEntries = [{ id: "own", ...workValues, hours: 6, noPayout: true }];
  const h = harness(initial);
  h.fill({ ...workValues, editId: "own", hours: "7" });
  await h.submit();
  const entry = h.writes[0].timeEntries[0];
  assert.equal(entry.rateUsd, 11);
  assert.equal(Object.hasOwn(entry, "noPayout"), false);
  assert.equal(h.writes[0].payouts[0].totalUsd, 77);
});

test("a paid payout can be corrected to match edited hours, with the change and note logged", async () => {
  const initial = paidWorkFixture();
  const h = harness(initial);
  h.fill({ ...workValues, editId: "paid-work", hours: "7" });
  await h.submit();
  assert.equal(h.data().payouts[0].totalUsd, 66, "Saving hours alone keeps the paid amount");
  await h.call("savePayoutPayment", initial.payouts[0].id, { paidDate: "2026-11-20", transactionId: "SYNTHETIC-PAID", recalculate: true, note: "Logged one hour too few" });
  const payout = h.data().payouts[0];
  assert.equal(payout.paid, true);
  assert.equal(payout.paidDate, "2026-11-20");
  assert.equal(payout.totalHours, 7);
  assert.equal(payout.totalUsd, 77);
  assert.equal(payout.corrections.length, 1);
  assert.equal(payout.corrections[0].note, "Logged one hour too few");
  assert.match(payout.corrections[0].changes[0], /6 hrs \/ \$66\.00 → 7 hrs \/ \$77\.00/);
  assert.match(payout.note, /Correction .*Logged one hour too few/);
  assert.deepEqual(h.data().payoutPaymentStatus[initial.payouts[0].id], { paid: true, paidDate: "2026-11-20", transactionId: "SYNTHETIC-PAID" });
});

test("a payout marked paid by mistake can be marked not paid, and then follows the hours again", async () => {
  const initial = paidWorkFixture();
  const h = harness(initial);
  await h.call("savePayoutPayment", initial.payouts[0].id, { unpaid: true, note: "Wrong week" });
  let payout = h.data().payouts[0];
  assert.equal(payout.paid, false);
  assert.equal(payout.paidDate, "");
  assert.equal(payout.transactionId, "");
  assert.match(payout.corrections[0].changes[0], /Marked not paid \(was paid 2026-11-20, SYNTHETIC-PAID\)/);
  assert.equal(h.data().payoutPaymentStatus[initial.payouts[0].id].paid, false);
  h.fill({ ...workValues, editId: "paid-work", hours: "7" });
  await h.submit();
  payout = h.data().payouts[0];
  assert.equal(payout.totalUsd, 77);
});

test("first-time Paid on a pending payout records no correction", async () => {
  const initial = paidWorkFixture();
  initial.payouts[0].paid = false;
  initial.payoutPaymentStatus = {};
  const h = harness(initial);
  await h.call("savePayoutPayment", initial.payouts[0].id, { paidDate: "2026-11-19", transactionId: "T1" });
  assert.equal(h.data().payouts[0].paid, true);
  assert.equal(h.data().payouts[0].corrections, undefined);
});

test("closing a contract hides it from Weekly Work and keeps every record unchanged", async () => {
  const initial = fixture();
  initial.timeEntries = [{ id: "history", ...workValues, hours: 6, rateUsd: 11, totalUsd: 66 }];
  initial.incomingPayments = [{ id: "incoming", contractId: "contract", grossUsd: 150, received: false }];
  const h = harness(initial);
  const closing = h.call("closeContract", "contract");
  assert.match(h.get("#contract-close-question").textContent, /Last hours logged: week ending 2026-11-08/);
  assert.equal(h.get("#contract-close-date").value, "2026-11-08");
  h.get("#contract-close-note").value = "  Project finished  ";
  await h.get("#contract-close-save").dispatch("click");
  await closing;
  const saved = h.writes[0];
  assert.equal(saved.contracts[0].archived, true);
  assert.equal(saved.contracts[0].closedDate, "2026-11-08");
  assert.equal(saved.contracts[0].closedNote, "Project finished");
  assert.deepEqual(saved.timeEntries, initial.timeEntries);
  assert.deepEqual(saved.incomingPayments, initial.incomingPayments);
  assert.deepEqual(saved.employeeRates, initial.employeeRates);
  assert.equal(h.call("employeeContractOptions", "employee").length, 0);
  const contract = h.data().contracts[0];
  assert.match(h.call("setupStateBadge", "contracts", contract), /Closed 2026-11-08.*Project finished/);
  assert.match(h.call("setupItemAction", "contracts", contract, "contract"), /data-reopen-contract/);
});

test("cancelling the close dialog saves nothing", async () => {
  const h = harness();
  const closing = h.call("closeContract", "contract");
  await h.get("#contract-close-cancel").dispatch("click");
  await closing;
  assert.equal(h.writes.length, 0);
  assert.match(h.call("setupItemAction", "contracts", h.data().contracts[0], "contract"), /Close contract/);
});

test("hours already logged on a closed contract can still be corrected, new hours cannot", async () => {
  const initial = fixture();
  Object.assign(initial.contracts[0], { archived: true, closedDate: "2026-11-30" });
  initial.timeEntries = [{ id: "history", ...workValues, hours: 6, rateUsd: 11, totalUsd: 66 }];
  const h = harness(initial);
  h.fill({ ...workValues, editId: "history", hours: "8" });
  await h.submit();
  assert.equal(h.writes.length, 1);
  const entry = h.writes[0].timeEntries[0];
  assert.equal(entry.hours, 8);
  assert.equal(entry.rateUsd, 11);
  assert.equal(entry.totalUsd, 88);
  assert.equal(Object.hasOwn(entry, "noPayout"), false);

  h.fill({ ...workValues, weekStart: "2026-11-09", weekEnd: "2026-11-15", editId: "" });
  await h.submit();
  assert.equal(h.writes.length, 1);
  assert.match(h.get("#time-validation-message").textContent, /is closed\. Reopen it in Setup/);
});

test("reopening a contract makes it available again and removes the close details", async () => {
  const initial = fixture();
  Object.assign(initial.contracts[0], { archived: true, closedDate: "2026-11-30", closedNote: "ended" });
  const h = harness(initial);
  await h.call("reopenContract", "contract");
  const contract = h.writes[0].contracts[0];
  assert.equal(Object.hasOwn(contract, "archived"), false);
  assert.equal(Object.hasOwn(contract, "closedDate"), false);
  assert.equal(Object.hasOwn(contract, "closedNote"), false);
  assert.equal(contract.priceUsd, 25);
  assert.equal(h.call("employeeContractOptions", "employee").length, 1);
});

test("deleting a contract with history offers to close it instead", async () => {
  const initial = fixture();
  initial.timeEntries = [{ id: "history", ...workValues, hours: 6, rateUsd: 11, totalUsd: 66 }];
  const h = harness(initial);
  h.window.PaymentTrackerSetupLifecycle = require("../src/shared/setup-lifecycle");
  const removing = h.call("removeItem", "contracts", "contract", "Synthetic contract");
  await h.get("#contract-close-save").dispatch("click");
  await removing;
  assert.equal(h.writes.length, 1);
  assert.equal(h.writes[0].contracts.length, 1);
  assert.equal(h.writes[0].contracts[0].archived, true);
  assert.deepEqual(h.writes[0].timeEntries, initial.timeEntries);
});

test("Weekly Work picks the only active person automatically", () => {
  const h = harness();
  const form = h.get("#time-form");
  form.elements.employeeId.value = "";
  h.call("applyDefaultWorkEmployee");
  assert.equal(form.elements.employeeId.value, "employee");
  assert.equal(h.writes.length, 0);
});

test("with several people, Weekly Work picks whoever last logged hours on an open contract", () => {
  const initial = fixture();
  initial.contracts.push({ ...initial.contracts[0], id: "closed", archived: true });
  initial.employees.push({ id: "intern", name: "Synthetic intern" }, { id: "former", name: "Synthetic former", archived: true });
  initial.timeEntries = [
    { id: "a", employeeId: "employee", contractId: "contract", weekStart: "2026-11-02", weekEnd: "2026-11-08", hours: 6, noPayout: true },
    { id: "b", employeeId: "intern", contractId: "closed", weekStart: "2026-11-09", weekEnd: "2026-11-15", hours: 4, noPayout: true },
    { id: "c", employeeId: "former", contractId: "contract", weekStart: "2026-11-16", weekEnd: "2026-11-22", hours: 4, noPayout: true },
  ];
  const h = harness(initial);
  assert.equal(h.call("defaultWorkEmployeeId"), "employee");
  const form = h.get("#time-form");
  form.elements.employeeId.value = "intern";
  h.call("applyDefaultWorkEmployee");
  assert.equal(form.elements.employeeId.value, "intern", "An explicit choice is kept");
  form.elements.employeeId.value = "";
  form.elements.editId.value = "a";
  h.call("applyDefaultWorkEmployee");
  assert.equal(form.elements.employeeId.value, "", "An open edit is left alone");
});
