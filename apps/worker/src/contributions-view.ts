import {readFinanceRegisterBindings} from './finance-register-bindings.js';
import { readInferencePolicy, inferenceView } from './contribution-inference-readback.js';
import { FinanceSourceExpensesStore } from './finance-source-expenses-store.js';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FinanceState } from './finance-model.js';
import { contributionProgress, validateContributionPlan, type ContributionPlan } from './contribution-progress.js';
import { ownerClassifiedGoalDebits, sourcePersonalGoal, type SentGoalPolicy } from './contribution-sent-goal.js';
import { readOwnerTransferRules } from './contribution-owner-rules.js';
import {readPlaidContributionRows} from './contribution-plaid-proof.js';
import {plaidContributionGoals} from './contribution-plaid-goals.js';
import { readContributionSourceEvidence, type ContributionSourceEvidence } from './contribution-source-coverage.js';
import { reviewedGoalDebits, type ReviewedGoalDebits } from './contribution-inference.js';
export type ContributionDisplayPlan = ContributionPlan & {
 id: string; kind: 'rrsp'|'resp'; title: string; beneficiaryName?: string; sourceOwnerId?: string; beneficiaryId?: string;
 attribution: 'confirmed'|'unconfirmed'; retrievedAt: string|null;
 weeklyTransactionIds?: string[];
 weeklySchedule?: { amountCents: number; weekday: number; assumption: string };
};
export type ContributionsConfig = {schema:1;timezone:string;daysPerMonth:number;plans:ContributionDisplayPlan[];sourcePersonalGoals?:SentGoalPolicy[]; tfsaPersonalGoalByYear?: Partial<Record<string, number>>;ownerConfirmedPlaidGoals?: Partial<Record<"rrsp"|"resp", string>>};
function dateOnly(d:Date){return d.toISOString().slice(0,10)}
function weeklyProjection(plan:ContributionDisplayPlan,today:string,included:{id:string;amountCents:number}[]) {
 if(!plan.weeklySchedule)return null;
 const w=plan.weeklySchedule;
 if(!Number.isSafeInteger(w.amountCents)||w.amountCents<=0||!Number.isInteger(w.weekday)||w.weekday<0||w.weekday>6||!w.assumption.trim())throw new Error('Invalid private weekly configuration.');
 const date=new Date(today+'T12:00:00Z'); date.setUTCDate(date.getUTCDate()+1);
 while(date.getUTCDay()!==w.weekday)date.setUTCDate(date.getUTCDate()+1);
 const firstFutureDate=dateOnly(date);let remainingOccurrences=0;
 while(dateOnly(date)<=plan.through){remainingOccurrences++;if(remainingOccurrences>1000)throw new Error('Projection period too long.');date.setUTCDate(date.getUTCDate()+7)}
 const realized=included.filter(r=>(plan.weeklyTransactionIds??[]).includes(r.id));
 return {amountCents:w.amountCents,weekday:w.weekday,firstFutureDate:remainingOccurrences?firstFutureDate:null,through:plan.through,remainingOccurrences,futureCents:remainingOccurrences*w.amountCents,realizedCount:realized.length,realizedCents:realized.reduce((a,r)=>a+r.amountCents,0),assumption:w.assumption};
}
export function contributionsView(state:FinanceState,config:ContributionsConfig,today:string, requestedGoals=false, goalEvidence?:ContributionSourceEvidence, reviewed:ReviewedGoalDebits=new Map(), ownerOnly=false){
 if(config.schema!==1||!Number.isFinite(config.daysPerMonth)||config.daysPerMonth<=0||!Array.isArray(config.plans)||config.plans.length>20||new Set(config.plans.map(p=>p.id)).size!==config.plans.length)throw new Error('Invalid private contribution configuration.');
 const configured=config.sourcePersonalGoals ?? [];
 const validPolicies=Array.isArray(configured) && configured.length<=20 && configured.every(p=>p && typeof p.planId==='string');
 if(requestedGoals && !validPolicies)throw new Error('Invalid private goal policy.');
 const policies=validPolicies ? configured : [];
 const plans=config.plans.map(plan=>{
  if(!plan.id||!['rrsp','resp'].includes(plan.kind)||!['confirmed','unconfirmed'].includes(plan.attribution)||!plan.title.trim())throw new Error('Invalid private contribution configuration.');
  const policy=policies.find(p=>p.planId===plan.id);
  const fields = {id:plan.id,kind:plan.kind,title:plan.title,...(plan.beneficiaryName?{beneficiaryName:plan.beneficiaryName}:{}),attribution:plan.attribution,beneficiaryConfirmed:plan.attribution==='confirmed',currency:plan.currency,personalGoalCents:plan.personalGoalCents,deadline:plan.through,sourceFreshness:'unknown',sourceAsOf:null,retrievedAt:plan.retrievedAt};
  const paymentSchedule = (r:{id:string;date:string;amountCents:number}) =>
    ({...r,kind:(plan.weeklyTransactionIds??[]).includes(r.id)?'weekly':'one-off'});
  if (requestedGoals) {
    validateContributionPlan(plan,today,true);
    const sent = ownerOnly && !reviewed.has(plan.id)
      ? {basis:"verified-outgoing-transfers" as const,status:"unavailable" as const,sentCents:null,remainingCents:null,payments:[],warnings:["owner-rules-unavailable"]}
      : sourcePersonalGoal(state,plan,policy,policies,config.plans,today,reviewed,goalEvidence);
    // Older web clients also validate the envelope. Only mirror the rows in the
    // sending-side projection. sourcePersonalGoal carries the nullable coverage-aware total.
    return {...fields,from:plan.from,sourcePersonalGoal:sent,identifiedCents:ownerOnly ? sent.sentCents : sent.sentCents ?? 0,
      remainingCents:sent.remainingCents,status:sent.status,warnings:sent.warnings,payments:sent.payments.map(paymentSchedule),
      unassigned:[],weeklyProjection:weeklyProjection(plan,today,sent.payments)};
  }
  const progress=contributionProgress(state,plan,today,!!policy);
  const payments=progress.included.map(paymentSchedule).sort((a,b)=>a.date.localeCompare(b.date)||a.id.localeCompare(b.id));
  const unassigned=(plan.unassignedSourceObservations??[]).filter(r=>r.date>=plan.from&&r.date<=plan.through&&r.date<=today);
  return {...fields,identifiedCents:progress.observedTransferCents,remainingCents:progress.remainingAgainstObservedCents,status:'partial',warnings:progress.warnings,payments,unassigned,weeklyProjection:weeklyProjection(plan,today,progress.included),...(state.transactionGaps?.length ? {from:plan.from} : {})};
 });
 return {schema:1,...(ownerOnly ? {goalProjection:"owner-classified-outgoing-v1"} : {}),evaluatedOn:today,daysPerMonth:config.daysPerMonth,plans,...(state.transactionGaps ? {transactionGaps:state.transactionGaps} : {})};
}
export async function readContributionsView(directory:string,state:FinanceState,now=new Date(), requestedGoals=false,ownerOnly=false){
 let content:string;
 const activePlaid=state.data?.transactions.some(row=>row.id.startsWith("plaid:"))===true;
 try{content=await readFile(join(directory,'contributions','config.json'),'utf8')}
 catch(error){
   if((error as NodeJS.ErrnoException).code!=="ENOENT") throw error;
   if(!activePlaid || !ownerOnly || !requestedGoals) return {schema:1,...(ownerOnly ? {goalProjection:"owner-classified-outgoing-v1"} : {}),evaluatedOn:dateOnly(now),daysPerMonth:30,plans:[],...(state.transactionGaps ? {transactionGaps:state.transactionGaps} : {})};
   content=JSON.stringify({schema:1,timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,daysPerMonth:30,plans:[]});
 }
 const config=JSON.parse(content) as ContributionsConfig;
 const today=new Intl.DateTimeFormat('en-CA',{timeZone:config.timezone,year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
 if(requestedGoals && ownerOnly) {
   // An unreadable authority can never enable the older attribution policy.
   const ownerRules=await readOwnerTransferRules(directory).catch(()=>null);
   // Presence is enough to withhold the old evidence path, never enough to
   // count any row. A missing seal or incompatible bank facts yield unknown.
   if(activePlaid) {
     const facts=ownerRules ? await readPlaidContributionRows(directory,state,ownerRules,now).catch(()=>null) : null;
     const result=plaidContributionGoals(state,config,today,ownerRules,facts);
     const base=contributionsView(state,{...config,sourcePersonalGoals:[]},today,true,undefined,new Map(),true);
     const tfsaTarget = config.tfsaPersonalGoalByYear?.[today.slice(0,4)];
     const tfsaPersonalGoalCents = typeof tfsaTarget === "number" && Number.isSafeInteger(tfsaTarget) && tfsaTarget > 0 ? tfsaTarget : null;
     return {...base,tfsaTransfers:result.tfsaTransfers,...(tfsaPersonalGoalCents === null ? {} : {tfsaPersonalGoalCents}),unallocatedTransfers:result.unallocatedTransfers,
       plans:base.plans.map((plan,i)=>{
         const sent=result.plans.get(plan.id)!;
         const display=config.plans[i];
         return {...plan,sourcePersonalGoal:sent,status:sent.status,identifiedCents:sent.sentCents,
           remainingCents:sent.remainingCents,warnings:sent.warnings,unassigned:[],payments:sent.payments.map(p=>({...p,
             kind:(display.weeklyTransactionIds??[]).includes(p.id)?"weekly":"one-off"})),
           weeklyProjection:weeklyProjection(display,today,sent.payments)};
       })};
   }
   if (!ownerRules) return contributionsView(state,{...config,sourcePersonalGoals:[]},today,true,undefined,new Map(),true);
   const evidence=await readContributionSourceEvidence(directory,state,now,ownerRules);
   const reviewed=ownerClassifiedGoalDebits(state,config.plans,config.sourcePersonalGoals ?? [],ownerRules,evidence,today);
   return contributionsView(state,config,today,true,evidence,reviewed,true);
 }
 if(requestedGoals) {
  const policy=await readInferencePolicy(directory);
  if (!policy && !config.sourcePersonalGoals?.length) return contributionsView(state,config,today,true);
  const evidence=await readContributionSourceEvidence(directory,state,now);
  const reviewed=policy ? reviewedGoalDebits(state,config,policy.policy,today,evidence.bindings,evidence.canonicalReviewedReferences) : undefined;
  return contributionsView(state,config,today,true,evidence,reviewed);
 }
 const view=contributionsView(state,config,today);
 try {
  const policy=await readInferencePolicy(directory);
  if(!policy)return view;
  return inferenceView(view,state,config,await new FinanceSourceExpensesStore(directory).read(now),policy,today,(await readFinanceRegisterBindings(join(directory,'finances'),state)).bindings);
 }catch{return {...view,plans:view.plans.map(p=>({...p,inferredCents:null,inferredPayments:[],inferenceStatus:'source-unavailable'}))};}
}
