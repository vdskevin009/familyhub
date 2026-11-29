import { createHash } from "node:crypto";
import { sentGoalPlanIdentity } from "../apps/worker/src/contribution-sent-goal.ts";
import { contributionTransferReference } from "../apps/worker/src/contribution-inference.ts";
import { archiveGoalCoverage } from "../apps/worker/src/contribution-source-coverage.ts";
import { financeFeedQueries } from "../apps/worker/src/finances-full-feed.ts";
import { sourceExpenseKey } from "../apps/worker/src/finance-source-expenses-store.ts";

const hash = s => createHash("sha256").update(s).digest("hex");
const from = "2026-04-01", today = "2026-04-20", through = "2026-12-31";
const source = { accountId:"bank", identityFingerprint:"synthetic-fingerprint", itemId:"synthetic-item",
    providerAccountId:"synthetic-bank", ownershipEvidenceSha256:hash("synthetic account ownership evidence") };
const tx = (id, date, cents, description, extra={}) => ({id,date,accountId:source.accountId,currency:"CAD",
    outflowCents:cents,status:"posted",fingerprint:id,occurrence:1,sources:[{name:"synthetic-import",sha256:hash(id)}],
    hints:[],description,...extra});

/** Invented accounts, allocation and authorizations for the source goal and mobile journey tests. */
export function respSentFixture(variant="complete") {
    const plans = [
        {id:"education",kind:"resp",title:"Education goal",beneficiaryName:"Example student",
            sourceOwnerId:"synthetic-owner",beneficiaryId:"synthetic-student",personalGoalCents:25000},
        {id:"retirement",kind:"rrsp",title:"Retirement goal",sourceOwnerId:"synthetic-owner",
            beneficiaryId:"synthetic-owner",personalGoalCents:10000},
    ].map(p=>({...p,currency:"CAD",attribution:"unconfirmed",retrievedAt:null,from,through,
        debitAccounts:[source.accountId],exactTransferDescriptions:[],verifiedTransferTransactionIds:[]}));
    const policies=plans.map((p,i)=>({planId:p.id,kind:p.kind,ownerId:p.sourceOwnerId,beneficiaryId:p.beneficiaryId,
        planIdentitySha256:sentGoalPlanIdentity(p),beneficiaryEvidenceSha256:hash("beneficiary "+i),
        sources:[{...source}],transfers:[],
        references:[{accountId:source.accountId,reference:i?"ABRET":"ABEDU",evidenceSha256:hash("reference "+i)}]}));
    const transactions=variant==="empty"?[]:[
        tx("sent-one","2026-04-12",9000,"A1234 TFR-TO ABEDU"),
        tx("retirement-one","2026-04-13",4500,"A1234 TFR-TO ABRET"),
        tx("mirror-credit","2026-04-12",-9000,"SOURCE MIRROR",{accountId:"another-account"}),
        tx("cancelled-one","2026-04-14",3000,"B1234 TFR-TO ABEDU"),
        tx("reversed-one","2026-04-15",2400,"C1234 TFR-TO ABRET"),
    ];
    policies[0].transfers.push({id:"cancelled-one",outcome:"cancelled",evidenceSha256:hash("synthetic cancellation")});
    policies[1].transfers.push({id:"reversed-one",outcome:"reversed",evidenceSha256:hash("synthetic reversal")});
    if(variant==="partial")transactions.push(
        tx("still-pending","2026-04-15",1900,"B1234 TFR-TO ABEDU",{status:"pending"}),
        tx("undecided","2026-04-16",5000,"GENERIC TRANSFER"),
        tx("duplicate-a","2026-04-17",1000,"C1234 TFR-TO ABEDU",{fingerprint:"overlap"}),
        tx("duplicate-b","2026-04-17",1000,"C1234 TFR-TO ABEDU",{fingerprint:"overlap"}));
    const accounts = [
        {id:source.accountId, identity:variant==="unavailable"?"replaced":source.identityFingerprint, currency:"CAD",name:"Synthetic debit account",type:"bank"},
        {id:"another-account",identity:"synthetic-other",currency:"CAD",name:"Synthetic offset",type:"bank"},
    ];
    const collectedAt=today+"T18:00:00Z";
    const state={schema:1,revision:"synthetic-revision",decisions:{},decisionHistory:[],imports:[],importedAt:collectedAt,
        data:{scope:{from,to:today},collectedOn:today,accounts,transactions,activities:[],pendingCount:0,holdings:[],
            performance:[],gics:[],feeReports:[],coverage:[],limits:[]}};
    const {archiveBundle, goalEvidence} = goalCoverageFixture(transactions, collectedAt, variant==="partial");
    return {state,config:{schema:1,timezone:"UTC",daysPerMonth:30,plans,sourcePersonalGoals:policies},today,goalEvidence,archiveBundle};
}

function goalCoverageFixture(transactions, collectedAt, truncate) {
    const {itemId:item_id,providerAccountId:account_id,accountId}=source;
    const accountKey=sourceExpenseKey("account",item_id,account_id);
    const plan={accounts:{[JSON.stringify([item_id,account_id])]:accountId},from,through:today,retrievedAt:collectedAt};
    const bindings={accounts:{[accountKey]:accountId},transactions:{}};
    const items=transactions.filter(t=>t.accountId===accountId).map(t=>{
        bindings.transactions[sourceExpenseKey("transaction",item_id,t.id,account_id)]=t.id;
        return {item_id,account_id,transaction_id:t.id,date:t.date,name:t.description,iso_currency_code:t.currency,
            amount:t.outflowCents/100,pending:t.status==="pending"};
    });
    const pages=[{requestCursor:null,result:{items,result_count:items.length+(truncate?1:0),has_more:false,next_cursor:null,
        coverage:{dataset:"transactions",state:"full_history",availability:"ready",is_complete_for_query:true,warning_codes:[]}}}];
    const transactionsBatch={query:financeFeedQueries(plan).transactions,pages};
    const evidence={linkedAccounts:{institutions:[{accounts:[{item_id,account_id}]}]},transactions:transactionsBatch};
    const archiveBundle={accounts:[{accountId,alias:"Synthetic source"}],
        pluginEvidence:{plan,retrievedAt:collectedAt,pages,rawSha256:hash(JSON.stringify(pages))},
        pluginFeedEvidence:{schema:"familyhub.finances-full-feed.v1",evidence,retrievedAt:collectedAt,rawSha256:hash(JSON.stringify(evidence))}};
    const archive=archiveGoalCoverage(archiveBundle,new Date(collectedAt));
    const canonicalReviewedReferences=Object.fromEntries(items.filter(r=>!r.pending).map(r=>[
        bindings.transactions[sourceExpenseKey("transaction",r.item_id,r.transaction_id,r.account_id)],
        {sourceAccountKey:accountKey,reference:contributionTransferReference(r.merchant_name || r.name)}]));
    return {archiveBundle,goalEvidence:{source:{revision:"synthetic",snapshots:archive.snapshot?[archive.snapshot]:[]},bindings,archives:[archive],canonicalReviewedReferences}};
}
