import {createHash} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {financeFixture} from './finance-fixture.mjs';
import {FinanceLibrary} from '../apps/worker/src/finance-library.ts';
import {respSentFixture} from './resp-sent-goal-fixture.mjs';
import {readContributionsView} from '../apps/worker/src/contributions-view.ts';
export const sha=v=>createHash('sha256').update(v).digest('hex');

/** Every provider identifier, rule, account and payment in this fixture is invented. */
export async function preparePlaidOwnerGoalsFixture(directory) {
  const dir=join(directory,'contributions');
  await mkdir(dir,{recursive:true});
  await mkdir(join(directory,'finance'),{recursive:true});
  const library=new FinanceLibrary(join(directory,'finances'));
  await library.import({bundle:financeFixture(),apply:true,expectedRevision:'empty'});
  const state=await library.read(), account=state.data.accounts.find(row=>row.id==='bank');
  const {config}=respSentFixture('empty');
  delete config.sourcePersonalGoals;
  for(const plan of config.plans) {
    delete plan.sourceOwnerId; delete plan.beneficiaryId;
    plan.attribution=plan.kind==='rrsp'?'confirmed':'unconfirmed';
    plan.from='2026-04-01'; plan.through='2026-12-31';
  }
  const rule={version:1,institution:'Fiction Trust',rules:[
    {source:'owner-confirmed',plan:'REER',labelEquals:'FIXTURE RETIREMENT'},
    {source:'owner-confirmed',plan:'CELI',labelEquals:'FIXTURE SAVINGS'},
    {source:'owner-confirmed',plan:'REEE',labelSuffix:'YX42'},
    {source:'owner-confirmed',plan:'REER',labelSuffix:'YX51'}]};
  const inputs=[
    ['retirement-1','2026-01-05',1261,'FIXTURE RETIREMENT'],
    ['retirement-2','2026-05-16',4040,'A1234 TFR-TO FIXYX51'],
    ['retirement-3','2026-05-20',4040,'FIXTURE RETIREMENT'],
    ['education','2026-06-07',6190,'A1234 TFR-TO ABCYX42'],
    ['savings','2026-07-08',7080,'FIXTURE SAVINGS'],
    ['receiving-credit','2026-07-09',-4040,'FIXTURE RETIREMENT'],
    ['ambiguous','2026-07-09',4040,'GENERIC TRANSFER'],
    ['wrong-case','2026-07-10',5100,'fixture retirement'],
    ['last-year','2025-07-01',7000,'FIXTURE SAVINGS'],
    ['returned','2026-06-04',813,'FIXTURE RETIREMENT'],
    ['reversal','2026-06-05',-813,'CANCELLED transfer'],
  ];
  const pages=[0,1].map(p=>sha(JSON.stringify(inputs.slice(p*6,p*6+6))));
  const canonical=inputs.map(([nativeId,date,outflowCents,description],i)=>{
    const fingerprint=sha(JSON.stringify(['plaid','transactions','fiction-item',nativeId]));
    return {id:'plaid:'+fingerprint,accountId:account.id,date,outflowCents,description,currency:'CAD',status:'posted',
      occurrence:1,fingerprint,hints:[],sources:[{name:'Plaid Transactions',sha256:pages[Math.floor(i/6)],page:Math.floor(i/6)+1,record:i%6+1}]};
  });
  state.data.transactions=canonical; state.decisions={}; state.decisionHistory=[]; state.imports=[];
  state.revision='fiction-plaid-only';
  const proof={schema:'familyhub.plaid-owner-goals.v1',institution:'Fiction Trust',
    issuerEvidenceSha256:sha('fiction verified issuer'),mappingEvidenceSha256:sha('fiction account evidence'),
    capturedAt:'2026-11-25T12:00:00.000Z',from:'2025-01-01',through:'2026-11-24',
    accounts:[{accountId:'bank',identitySha256:sha(account.identity),currency:'CAD'}],pages,
    rows:canonical.map(row=>({id:row.id,accountId:row.accountId,date:row.date,currency:row.currency,
      outflowCents:row.outflowCents,labelSha256:sha(row.description),page:row.sources[0].page,record:row.sources[0].record}))};
  const seal=async()=>{
    const bytes=JSON.stringify(proof);
    await writeFile(join(dir,'plaid-owner-proof.json'),bytes);
    await writeFile(join(dir,'plaid-owner-proof.sha256'),sha(bytes)+'\n');
  };
  async function save(){
    await writeFile(join(dir,'config.json'),JSON.stringify(config));
    await writeFile(join(directory,'finances','ledger.json'),JSON.stringify(state));
  }
  await writeFile(join(directory,'finance','plaid-td-transfer-rules.json'),JSON.stringify(rule));
  await save();await seal();
  return {state,config,proof,canonical,seal,save,directory,read:()=>readContributionsView(directory,state,new Date('2026-11-29T17:00:00Z'),true,true)};
}
