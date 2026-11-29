import {createHash} from "node:crypto";
import type {FinanceState, FinanceTransaction} from "./finance-model.js";
import type {ContributionDisplayPlan, ContributionsConfig} from "./contributions-view.js";
import {contributionTransferReference} from "./contribution-inference.js";
import {describesReversal} from "./contribution-source-coverage.js";
import {sentGoalPlanIdentity} from "./contribution-sent-goal.js";
import {ownerRuleDestination, type OwnerTransferRules} from "./contribution-owner-rules.js";
import type {ProvenPlaidDebitSource, PlaidContributionCapture} from "./contribution-plaid-proof.js";

type Kind = "rrsp"|"resp"|"tfsa";
type Payment = {id:string;date:string;amountCents:number};
type PaymentGroup = {payments:Payment[];warnings:Set<string>};
const group = ():PaymentGroup => ({payments:[],warnings:new Set(["coverage-incomplete"])});
const groupKey = (row:FinanceTransaction) => JSON.stringify([row.accountId,row.currency,Math.abs(row.outflowCents)]);
const hash = (v:unknown) => typeof v==="string" && /^[a-f0-9]{64}$/.test(v);

function sent(g:PaymentGroup, evidence:boolean, target?:number) {
    g.payments.sort((a,b)=>a.date.localeCompare(b.date)||a.id.localeCompare(b.id));
    const sum=g.payments.reduce((s,r)=>s+r.amountCents,0);
    if(!Number.isSafeInteger(sum)) throw new Error("Contribution total could not be verified.");
    const complete=evidence && target!==undefined && !g.warnings.size;
    return {basis:"verified-outgoing-transfers" as const,status:complete?"complete" as const:evidence?"partial" as const:"unavailable" as const,
        sentCents:g.payments.length||complete?sum:null,remainingCents:complete?Math.max(0,target-sum):null,payments:g.payments,
        warnings:evidence?[...g.warnings].sort():["source-unavailable"]};
}

/** A rule identifies a registered product. It does not by itself allocate
 * an education payment to the beneficiary of whichever plan is on screen. */
function assigns(plan:ContributionDisplayPlan, config:ContributionsConfig, fact:ProvenPlaidDebitSource) {
    const {row,account}=fact;
    if(!account.ownerId || plan.attribution!=="confirmed" || plan.sourceOwnerId!==account.ownerId ||
        !plan.beneficiaryId || row.currency!==plan.currency || !plan.debitAccounts.includes(row.accountId) ||
        row.date<plan.from || row.date>plan.through) return false;
    if((config.sourcePersonalGoals??[]).some(p=>p.transfers?.some(t=>t.id===row.id && hash(t.evidenceSha256) &&
        (t.outcome==="unassigned" || (p.planId!==plan.id && t.outcome==="sent"))))) return false;
    if(plan.kind==="rrsp") return plan.sourceOwnerId===plan.beneficiaryId;
    const policies=(config.sourcePersonalGoals??[]).filter(p=>p.planId===plan.id);
    const p=policies[0];
    if(policies.length!==1 || p.kind!==plan.kind || p.ownerId!==account.ownerId || p.beneficiaryId!==plan.beneficiaryId ||
        !hash(p.beneficiaryEvidenceSha256) || p.planIdentitySha256!==sentGoalPlanIdentity(plan)) return false;
    const sources=Array.isArray(p.sources) ? p.sources.filter(s=>s.accountId===account.accountId) : [];
    if(sources.length!==1 || !hash(sources[0].ownershipEvidenceSha256) || typeof sources[0].identityFingerprint!=="string" ||
        createHash("sha256").update(sources[0].identityFingerprint).digest("hex")!==account.identitySha256) return false;
    const reference=contributionTransferReference(row.description);
    return Array.isArray(p.transfers) && p.transfers.some(t=>t.id===row.id && t.outcome==="sent" && hash(t.evidenceSha256)) ||
        !!reference && Array.isArray(p.references) && p.references.some(r=>r.accountId===row.accountId &&
            r.reference===reference && hash(r.evidenceSha256));
}

export function plaidContributionGoals(state:FinanceState, config:ContributionsConfig, today:string,
    rules:OwnerTransferRules|null, capture:PlaidContributionCapture|null) {
    const facts=capture?.facts??null;
    const plans=new Map(config.plans.map(p=>[p.id,group()]));
    const unmatched={rrsp:group(),resp:group(),tfsa:group()};
    const from=today.slice(0,4)+"-01-01";
    const evidence=rules!==null && facts!==null;
    const returns=new Map<string,string>();
    const excluded=new Set<string>();
    for(const p of config.sourcePersonalGoals??[]) for(const t of p.transfers??[]) {
        if((t.outcome==="reversed" || t.outcome==="cancelled") && hash(t.evidenceSha256)) excluded.add(t.id);
    }
    for(const {row} of facts??[]) {
        if(row.currency==="CAD" && row.outflowCents<0 && row.date<=today && [row.description,...row.hints].some(describesReversal)) {
            const key=groupKey(row), old=returns.get(key);
            if(!old || row.date>old) returns.set(key,row.date);
        }
    }
    for(const fact of facts??[]) {
        const {row}=fact;
        if(!rules || row.currency!=="CAD" || row.outflowCents<=0 || row.date>today) continue;
        const kind=ownerRuleDestination(rules,row.description);
        if(!kind || kind==="ambiguous") continue;
        // For literal rules use the exact bank description. Never classify from a
        // display-label override, an amount, or a credit on the receiving account.
        const exact=rules.rules.find(r=>"labelEquals" in r && r.labelEquals===row.description.trim().replace(/\s+/gu," ").toUpperCase());
        if(exact && "labelEquals" in exact && exact.labelEquals!==row.description) continue;
        const explicitGoal = kind === "tfsa" ? undefined : config.ownerConfirmedPlaidGoals?.[kind];
        const linked=config.plans.filter(p=>p.kind===kind &&
            (explicitGoal===undefined ? assigns(p,config,fact) :
                typeof explicitGoal==="string" && p.id===explicitGoal && row.currency===p.currency &&
                row.date>=p.from && row.date<=p.through &&
                !(config.sourcePersonalGoals??[]).some(rule=>rule.transfers?.some(t=>t.id===row.id &&
                    hash(t.evidenceSha256) && (t.outcome==="unassigned" || (rule.planId!==p.id && t.outcome==="sent"))))));
        const target=linked.length===1 ? plans.get(linked[0].id)! : row.date>=from ? unmatched[kind] : null;
        if(!target) continue;
        if(linked.length>1) target.warnings.add("attribution-incomplete");
        const decision=state.decisions[row.id];
        if(row.duplicateCandidate || decision?.nature==="duplicate") {target.warnings.add("duplicate-ambiguous");continue;}
        if(excluded.has(row.id) || (decision && !["transfer","investment"].includes(decision.nature)) ||
            (returns.get(groupKey(row))??"")>=row.date || [row.description,...row.hints].some(describesReversal)) {
            target.warnings.add("transfer-status-unverified");continue;
        }
        target.payments.push({id:row.id,date:row.date,amountCents:row.outflowCents});
    }
    const section=(kind:Kind)=>({from,through:today,currency:"CAD",sourcePersonalGoal:sent(unmatched[kind],evidence)});
    const planTotals=config.plans.map(plan=>{
        const bucket=plans.get(plan.id)!;
        const coverage=capture?.coverage;
        const through=plan.through<today?plan.through:today;
        const rangeCovered=coverage && plan.from<=through && coverage.from<=plan.from && coverage.through>=through &&
            plan.debitAccounts.length>0 && plan.debitAccounts.every(id=>coverage.accountIds.has(id));
        const target=plan.personalGoalCents;
        if(rangeCovered && config.ownerConfirmedPlaidGoals?.[plan.kind]===plan.id &&
            typeof target==="number" && Number.isSafeInteger(target) && target>0) {
            bucket.warnings.delete("coverage-incomplete");
            return [plan.id,sent(bucket,evidence,target)] as const;
        }
        return [plan.id,sent(bucket,evidence)] as const;
    });
    return {plans:new Map(planTotals),
        tfsaTransfers:section("tfsa"),
        unallocatedTransfers:(["rrsp","resp"] as const).filter(kind=>unmatched[kind].payments.length)
            .map(kind=>({kind,...section(kind)}))};
}
