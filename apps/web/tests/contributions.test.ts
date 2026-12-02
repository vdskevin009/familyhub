import test from "node:test";
import assert from "node:assert/strict";
import { validateContributions, formatContributionPercent, type SourcePersonalGoal } from "../src/contributions";

const row = { id: "synthetic-debit", date: "2030-01-10", amountCents: 725 };
const complete: SourcePersonalGoal = { basis: "verified-outgoing-transfers", status: "complete",
  sentCents: 725, remainingCents: 9275, payments: [row], warnings: [] };
const plan = { kind: "rrsp", currency: "CAD", from: "2030-01-01", deadline: "2030-12-31",
  personalGoalCents: 10000, sourcePersonalGoal: complete };
const response = (plans: unknown[]) => ({ schema: 1, goalProjection: "owner-classified-outgoing-v1", evaluatedOn: "2030-02-01", plans });
const read = (updates: Record<string, unknown>) => validateContributions(response([{ ...plan, ...updates }])).plans[0];

test("the personal goal reads the outgoing projection without using or requiring a receiving account", () => {
  for (const kind of ["rrsp", "resp"]) {
    const result = read({ kind, attribution: "unconfirmed", beneficiaryConfirmed: false,
      identifiedCents: 5600, payments: [{ ...row, id: "synthetic-credit", amountCents: 5600 }],
      inferredCents: 9000, warnings: ["destination-unverified"] });
    assert.deepEqual(result.sourcePersonalGoal, complete);
    for (const field of ["identifiedCents", "inferredCents", "payments", "attribution", "beneficiaryConfirmed"])
      assert.equal(field in result, false, field);
  }
});

test("an older worker retains a valid goal and deadline with unknown progress, regardless of register amounts", () => {
  for (const identifiedCents of [0, 5600]) {
    const observed = read({ sourcePersonalGoal: undefined, identifiedCents, attribution: "confirmed",
      beneficiaryConfirmed: true, sourceFreshness: "dated", sourceAsOf: "2030-02-01", status: "complete" });
    assert.equal(observed.goalCents, plan.personalGoalCents);
    assert.equal(observed.deadline, plan.deadline);
    assert.deepEqual(observed.sourcePersonalGoal, { basis: "verified-outgoing-transfers", status: "unavailable",
      sentCents: null, remainingCents: null, payments: [], warnings: ["sending-evidence-unavailable"] });
  }
});

test("complete zero, a partial observation and missing source evidence remain distinct", () => {
  for (const value of [
    { ...complete, sentCents: 0, remainingCents: plan.personalGoalCents, payments: [] },
    { ...complete, status: "partial", remainingCents: null, warnings: ["coverage-incomplete"] },
    { ...complete, status: "partial", sentCents: null, remainingCents: null, payments: [], warnings: ["attribution-incomplete"] },
    { ...complete, status: "unavailable", sentCents: null, remainingCents: null, payments: [], warnings: ["source-unavailable"] },
  ]) assert.deepEqual(read({ sourcePersonalGoal: value }).sourcePersonalGoal, value);
});

test("a numerically valid projection from an older worker cannot certify the owner's current rules", () => {
  for (const goalProjection of [undefined, "different-policy-v1"]) {
    const result = validateContributions({ ...response([plan]), goalProjection }).plans[0];
    assert.equal(result.goalCents, plan.personalGoalCents);
    assert.equal(result.sourcePersonalGoal.status, "unavailable");
    assert.equal(result.sourcePersonalGoal.sentCents, null);
    assert.equal(result.sourcePersonalGoal.remainingCents, null);
    assert.deepEqual(result.sourcePersonalGoal.payments, []);
  }
});

test("one posted debit cannot masquerade as multiple transfers or be assigned to both goals", () => {
  assert.throws(() => read({ sourcePersonalGoal: { ...complete, payments: [row, row], sentCents: 1450, remainingCents: 8550 } }));
  assert.throws(() => validateContributions(response([plan, { ...plan, kind: "resp" }])));
  const mixed = validateContributions(response([plan, { ...plan, kind: "resp", sourcePersonalGoal: {
    ...complete, payments: [{ ...row, id: "independent-synthetic-debit" }] } }]));
  assert.deepEqual(mixed.plans.map(p => p.sourcePersonalGoal.sentCents), [725, 725]);
});

test("inconsistent source goals, invalid dates or unknown contracts fail closed", () => {
  for (const patch of [
    { sentCents: 12 }, { remainingCents: null }, { basis: "unverified" }, { warnings: ["coverage-incomplete"] },
    { payments: [{ ...row, date: "2029-12-31" }] }, { payments: [{ ...row, date: "2030-02-11" }] },
    { payments: [{ ...row, date: "2030-02-31" }] }, { payments: [{ ...row, id: " " }] },
    { payments: [{ ...row, amountCents: -725 }] }, { payments: [{ ...row, amountCents: 12.5 }] },
    { status: "unavailable", remainingCents: null }, { status: "partial", sentCents: 0, payments: [], remainingCents: null },
  ]) assert.throws(() => read({ sourcePersonalGoal: { ...complete, ...patch } }));
  for (const patch of [
    { personalGoalCents: 0 }, { currency: "USD" }, { from: "2031-01-01" },
    { deadline: "2030-01-05", sourcePersonalGoal: complete }, { sourcePersonalGoal: null },
  ]) assert.throws(() => read(patch));
  assert.throws(() => validateContributions(response([plan, plan])));
  assert.throws(() => validateContributions({ ...response([plan]), evaluatedOn: "2030-02-30" }));
});

test("weekly forecasts remain separate from the confirmed amount and remainder", () => {
  const forecast = { amountCents: 500, remainingOccurrences: 2, futureCents: 1000, assumption: "Synthetic plan." };
  const result = read({ weeklyProjection: forecast });
  assert.deepEqual(result.weeklyForecast, { amountCents: 500, count: 2, totalCents: 1000, assumption: "Synthetic plan." });
  assert.deepEqual(result.sourcePersonalGoal, complete);
  assert.throws(() => read({ weeklyProjection: { ...forecast, futureCents: 900 } }));
  assert.throws(() => read({ kind: "resp", weeklyProjection: forecast }));
});

test("partial percent and rounding around a goal never present unsupported milestones", () => {
  assert.equal(formatContributionPercent(0.001), "< 0.01%");
  assert.equal(formatContributionPercent(99.997), "< 100%");
  assert.equal(formatContributionPercent(100), "100%");
  assert.equal(formatContributionPercent(100.003), "> 100%");
});

test("amount-only transfers respect the observed period, data completeness and unique identities across plans", () => {
  const total = { ...complete, status: "partial", remainingCents: null, payments: [{...row, id:"fictional-tfsa"}], warnings:["coverage-incomplete"] };
  const tfsa = {from:"2030-01-01",through:"2030-02-01",currency:"CAD",sourcePersonalGoal:total};
  const other = { ...tfsa, kind:"resp", sourcePersonalGoal:{...total,payments:[{...row,id:"fictional-unassigned"}]} };
  const payload = {...response([plan]), tfsaTransfers:tfsa, unallocatedTransfers:[other]};
  const snapshot = validateContributions(payload);
  assert.equal(snapshot.tfsaTransfers?.sourcePersonalGoal.sentCents,725);
  assert.equal(snapshot.unallocatedTransfers?.[0].sourcePersonalGoal.sentCents,725);
  assert.equal(snapshot.plans.length,1);
  assert.equal(validateContributions({...payload,goalProjection:undefined}).tfsaTransfers,undefined);
  assert.throws(()=>validateContributions({...payload,tfsaTransfers:{...tfsa,from:"2029-01-01"}}));
  assert.throws(()=>validateContributions({...payload,unallocatedTransfers:[other,other]}));
  for (const id of [row.id,"fictional-unassigned"]) {
    assert.throws(()=>validateContributions({...payload,tfsaTransfers:{...tfsa,sourcePersonalGoal:{...total,payments:[{...row,id}]}}}));
  }
  const empty = { ...total, status:"partial", sentCents:null, payments:[] };
  assert.equal(validateContributions({...payload,tfsaTransfers:{...tfsa,sourcePersonalGoal:empty}}).tfsaTransfers?.sourcePersonalGoal.sentCents,null);
  assert.throws(()=>validateContributions({...payload,tfsaTransfers:{...tfsa,sourcePersonalGoal:{...empty,sentCents:0}}}));
  assert.throws(()=>validateContributions({...payload,unallocatedTransfers:[{...other,sourcePersonalGoal:empty}]}));
});

test("TFSA calendar target uses recorded outgoing totals without promoting partial coverage", () => {
  const transfer = { from:"2030-01-01", through:"2030-02-01", currency:"CAD",
    sourcePersonalGoal:{ ...complete, status:"partial", remainingCents:null, warnings:["coverage-incomplete"] } };
  const base = { ...response([]), tfsaTransfers:transfer };
  const snapshot = validateContributions({ ...base, tfsaPersonalGoalCents:700 });
  assert.equal(snapshot.tfsaGoal?.goalCents,700);
  assert.equal(snapshot.tfsaGoal?.sourcePersonalGoal.sentCents,725);
  assert.equal(snapshot.tfsaGoal?.sourcePersonalGoal.status,"partial");
  assert.equal(snapshot.tfsaGoal?.deadline,"2030-12-31");
  assert.equal(validateContributions(base).tfsaGoal,undefined);
  assert.equal(validateContributions({ ...base, tfsaPersonalGoalCents:-1 }).tfsaGoal,undefined);
});
