import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const dir=await mkdtemp(join(tmpdir(),'familyhub-connector-'));
process.env.FAMILYHUB_WORKER_DATA=dir;
const {prepareConnectorMessage,readConnectorFile,invoiceServiceDates}=await import('../apps/worker/dist/connector-intake.js');
const {initializeInvoices,importConnectorMessage}=await import('../apps/worker/dist/invoices.js');
const mail={id:'abcdef012345',threadId:'abcdef012345',internetMessageId:'<example@test.invalid>',subject:'Healthcare invoice',sender:'Sample Clinic',receivedAt:'2025-06-15T07:00:00Z',text:'Invoice #1234. Invoice total $100.00. Service date: 2025-06-15.',labels:['INBOX'],unsubscribe:false,bulk:false,attachments:[]};
const message={account:'second@example.test',label:'Second mailbox',since:'2025-06-15T00:00:00-07:00',through:'2026-10-01T00:00:00-07:00',mail,files:[]};
const classify=async()=>({source:'rules',result:{kind:'invoice',confidence:.99,transaction:true,reimbursement:'possible',reason:'Synthetic labelled invoice',amount:100,currency:'CAD',category:'health',member:'unknown',documentRole:'expense',insurer:null,serviceDate:'2025-06-15',billedAmount:100,reimbursedAmount:null}});
test('connector intake enforces exact inclusive local-date boundary and source constraints',async()=>{
 assert.equal((await prepareConnectorMessage(message)).mail.id,mail.id);
 await assert.rejects(()=>prepareConnectorMessage({...message,mail:{...mail,receivedAt:'2025-06-15T06:59:59Z'}}),/outside/);
 await assert.rejects(()=>prepareConnectorMessage({...message,mail:{...mail,labels:['SENT']}}),/Excluded/);
 await assert.rejects(()=>prepareConnectorMessage({...message,mail:{...mail,id:'../../private'}}),/identity/);
 await assert.rejects(()=>readConnectorFile('../pairing-key.txt'),/reference/);
});

test('explicit service tables retain distinct dates without confusing ordinary receipt/payment dates',()=>{
 assert.deepEqual(invoiceServiceDates('DATE DESCRIPTIONS/SERVICE TOTAL Jan 19, 2026 $185 Feb 2, 2026 $185'),['2026-01-19','2026-02-02']);
 assert.deepEqual(invoiceServiceDates('DATE DESCRIPTIONS/SERVICE TOTAL January 19, 2026 $185 Jan 19, 2026 $185'),['2026-01-19']);
 assert.deepEqual(invoiceServiceDates('Receipt Jan 19, 2026. Paid Feb 2, 2026.'),[]);
 assert.deepEqual(invoiceServiceDates('DATE DESCRIPTIONS/SERVICE TOTAL Feb 30, 2026 $185'),[]);
});
test('dry run, repeat import and restart preserve existing records and manual decisions',async()=>{
 const initial={items:[],corrections:[{account:'first@example.test',fingerprint:'manual',kind:'receipt',at:'2026-01-01'}],decisions:[{id:'saved-decision'}],matchDecisions:[],unmatchedDecisions:[],workflowRecords:[],reviews:[],accounts:{'first@example.test':{through:123}}};
 await writeFile(join(dir,'invoices.json'),JSON.stringify(initial)); await initializeInvoices(true);
 const original=await readFile(join(dir,'invoices.json'),'utf8');
 assert.equal((await importConnectorMessage(message,false,classify)).applied,false);
 assert.equal(await readFile(join(dir,'invoices.json'),'utf8'),original);
 assert.equal((await importConnectorMessage(message,true,classify)).status,'new');
 const after=JSON.parse(await readFile(join(dir,'invoices.json'),'utf8'));
 assert.equal(after.items.length,1); assert.equal(after.items[0].Member,'unknown','mailbox ownership is not patient evidence');
 assert.deepEqual(after.accounts,initial.accounts);assert.deepEqual(after.corrections,initial.corrections);assert.deepEqual(after.decisions,initial.decisions);
 const repeat=await importConnectorMessage(message,true,()=>{throw new Error('Do not reclassify an existing source');});
 assert.equal(repeat.status,'unchanged');await initializeInvoices(true);
 assert.equal((await importConnectorMessage(message,true,classify)).status,'unchanged');
});
test('estimates and veterinary invoices are excluded from benefit intake',async()=>{
 for(const subject of ['Veterinary invoice','Treatment estimate','Confirming Receipt - Thank You For Your Message']){
  assert.equal((await importConnectorMessage({...message,mail:{...mail,id:'abcdef999999',subject}},false,classify)).status,'not-an-invoice');
 }
});

test('separate invoice attachments retain one source email without mixing patients or amounts',async()=>{
 const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << >> /Contents 4 0 R >>','<< /Length 0 >>\nstream\n\nendstream'];
 let pdf='%PDF-1.4\n';const offsets=[0];
 for(const [i,o] of objects.entries()){offsets.push(Buffer.byteLength(pdf));pdf+=`${i+1} 0 obj\n${o}\nendobj\n`;}
 const xref=Buffer.byteLength(pdf);pdf+='xref\n0 5\n0000000000 65535 f \n'+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+`trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
 const bytes=Buffer.from(pdf);
 const attachments=['one','two'].map(id=>({Id:id,FileName:`Invoice ${id}.pdf`,MimeType:'application/pdf',Size:bytes.length}));
 const multi={...message,mail:{...mail,id:'abcdef888888',text:'Other patient and amount must not leak into the selected invoice.',attachments},files:[]};
 await assert.rejects(()=>prepareConnectorMessage(multi),/multiple PDFs/);
 const ids=[];
 for(const a of attachments){
  const selected={...multi,invoiceAttachmentId:a.Id,files:[{id:a.Id,name:a.FileName,mime:a.MimeType,base64:bytes.toString('base64')}]};
  const prepared=await prepareConnectorMessage(selected);
  assert.equal(prepared.mail.attachments.length,1);assert.equal(prepared.mail.attachments[0].Id,a.Id);
  assert.ok(!prepared.mail.text.includes('Other patient'));assert.equal(prepared.mail.id,multi.mail.id);
  const result=await importConnectorMessage(selected,true,classify);ids.push(result.id);
  assert.equal((await importConnectorMessage(selected,true,classify)).status,'unchanged');
 }
 assert.notEqual(ids[0],ids[1]);
 const stored=JSON.parse(await readFile(join(dir,'invoices.json'),'utf8')).items.filter(i=>ids.includes(i.Id));
 assert.equal(stored.length,2);assert.ok(stored.every(i=>i.SourceMessageId===multi.mail.id&&i.Attachments.length===1));
});
test.after(async()=>{await rm(dir,{recursive:true,force:true});});


const {inspectCombinedPatientReceipt, combinedReceiptExpenses}=await import('../apps/worker/dist/combined-patient-receipt.js');
const {buildReconciliationSnapshot}=await import('../apps/worker/dist/reconciliation.js');
const {prepareClaim}=await import('../apps/worker/dist/claim-preparation.js');
const {withAttachmentText}=await import('../apps/worker/dist/gmail-client.js');

const fakeLines=[
 'Example Physiotherapy','1 Example Avenue, Example City, BC, A1A 1A1','Kevin','Receipt',
 'Items and Payments','Items Details Amount',
 'January 5, 2026 - 8:00am, Follow-up Physiotherapy','Example Practitioner, License #TEST123, Pacific Blue Cross PROVIDERnet',
 'Invoice #SYN-ONE','1x 12345 - Physiotherapy Treatment - 25','Minutes','1234','Amount not covered: $24.00','Pacific Blue Cross PROVIDERnet #TEST','$24.00',
 'January 9, 2026 - 9:00am, Follow-up Physiotherapy','Example Practitioner, License #TEST123, Pacific Blue Cross PROVIDERnet',
 'Invoice #SYN-TWO','1x 12345 - Physiotherapy Treatment - 25','Minutes','1234','Amount not covered: $77.00','Pacific Blue Cross PROVIDERnet #TEST','$77.00',
 'Subtotal $101.00','Payer Total $101.00','Payments','Monday January 12, 2026 - 1:00pm Credit Card Kevin','SYNTHETIC-TRANSACTION',
 '$101.00','Date and Time: January 12, 2026 - 1:00pm','Status: authorized succeeded','Amount: $101.00'
];
const fakeMail={...mail,id:'abcdef777777',subject:'Your Receipt - Example Physiotherapy',sender:'Example Physiotherapy <notifications@janeapp.com>',
 receivedAt:'2026-01-12T21:00:00Z',attachments:[{Id:'synthetic-pdf',FileName:'Receipt-synthetic.pdf',MimeType:'application/pdf',Size:123,AnalysisStatus:'text-extracted'}],
 attachmentText:'Receipt-synthetic.pdf: '+fakeLines.join('\n')};
const inspect=(lines)=>inspectCombinedPatientReceipt({...fakeMail,attachmentText:'Receipt-synthetic.pdf: '+lines.join('\n')});
test('combined patient-share receipt: exact dated lines, same PDF, unknown gross and no invented insurer payments',()=>{
 const result=inspectCombinedPatientReceipt(fakeMail);assert.equal(result.kind,'split');
 const rows=combinedReceiptExpenses(fakeMail,'synthetic@example.test','Example mailbox',result);
 assert.equal(rows.length,2);assert.deepEqual(rows.map(x=>x.ServiceDate),['2026-01-05','2026-01-09']);
 assert.deepEqual(rows.map(x=>x.Healthcare.AmountNotCovered),[24,77]);assert.equal(rows.reduce((s,x)=>s+x.Healthcare.PatientPaid,0),101);
 assert.ok(rows.every(x=>x.BilledAmount===null&&x.DetectedAmount===null&&x.ReimbursedAmount===null&&x.Healthcare.OriginalBilledAmount===null));
 assert.ok(rows.every(x=>x.SourceMessageId===fakeMail.id&&x.Attachments[0].Id==='synthetic-pdf'));
 assert.equal(new Set(rows.map(x=>x.Id)).size,2);assert.equal(new Set(rows.map(x=>x.ReceiptServiceLine.GroupId)).size,1);
 const statements=rows.map((x,i)=>({...x,Id:'statement-'+i,ReceiptServiceLine:undefined,DocumentRole:'insurer-statement',DocumentType:'claim',Insurer:'blue-cross',
   StructuredSource:'blue-cross-portal',Currency:'CAD',BilledAmount:i===0?80:77,DetectedAmount:i===0?56:0,ReimbursedAmount:i===0?56:0,
   Healthcare:{ServiceDate:x.ServiceDate,ServiceType:x.Healthcare.ServiceType,SubmittedAmount:i===0?80:77}}));
 const snapshot=buildReconciliationSnapshot([...rows,...statements]);
 assert.equal(snapshot.unmatched.length,0);assert.equal(snapshot.cases.length,2);
 assert.equal(snapshot.cases.reduce((s,x)=>s+x.PotentialRemaining,0),101);
 assert.equal(snapshot.cases.reduce((s,x)=>s+x.ReimbursedAmount,0),56);
 assert.deepEqual(snapshot.cases.map(x=>x.OriginalAmount).sort((a,b)=>a-b),[77,80]);
 const second=prepareClaim(rows[1].Id,'desjardins',[...rows,...statements],snapshot.cases);
 assert.equal(second.fields.invoiceNumber,'SYN-TWO');assert.equal(second.fields.serviceDate,'2026-01-09');assert.equal(second.fields.originalAmount,77);
 assert.equal(second.fields.otherInsurancePaid,0);assert.equal(second.submitAllowed,false);
 assert.equal(second.attachments.length,1);assert.equal(second.blocked,false);
});

test('same-day distinct invoice identity is retained; unsupported and inconsistent receipts abstain',()=>{
 const sameDay=fakeLines.map(x=>x.replace('January 9, 2026','January 5, 2026'));
 const result=inspect(sameDay);assert.equal(result.kind,'split');
 const rows=combinedReceiptExpenses(fakeMail,'synthetic@example.test','Example mailbox',result);
 assert.equal(new Set(rows.map(x=>x.Id)).size,2);assert.equal(buildReconciliationSnapshot(rows).cases.length,2);
 for(const changed of [
   fakeLines.map(x=>x.replace('Payer Total $101.00','Payer Total $100.00')),
   fakeLines.map(x=>x.replace('Amount: $101.00','Amount: $100.00')),
   fakeLines.map(x=>x.replace('Invoice #SYN-TWO','Invoice #SYN-ONE')),
   fakeLines.map(x=>x.replace('Status: authorized succeeded','Status: declined')),
   fakeLines.map(x=>x.replace('January 9, 2026','February 30, 2026')),
   fakeLines.map(x=>x.replace('Amount not covered: $77.00','Amount not covered: $78.00')),
   fakeLines.map(x=>x.replace('Kevin','Unverified Person'))
 ])assert.equal(inspect(changed).kind,'unsupported');
 assert.equal(inspectCombinedPatientReceipt({...fakeMail,attachmentText:'Receipt-synthetic.pdf: Receipt Invoice #ONLY-ONE'}).kind,'not-combined');
 for(const source of [{...fakeMail,sender:'Unknown <unknown@example.test>'},{...fakeMail,attachments:[...fakeMail.attachments,{...fakeMail.attachments[0],Id:'another'}]}]){
  assert.notEqual(inspectCombinedPatientReceipt(source).kind,'split');
 }
});

function textPdf(lines){
 const escaped=s=>s.replace(/([\\()])/g,'\\$1');
 const contents='BT /F1 10 Tf 36 790 Td 14 TL '+lines.map((l,i)=>(i?'T* ':'')+'('+escaped(l)+') Tj').join('\n')+' ET';
 const objs=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    '<< /Length '+Buffer.byteLength(contents)+' >>\nstream\n'+contents+'\nendstream','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
 let pdf='%PDF-1.4\n';const offsets=[0];
 for(const [i,o] of objs.entries()){offsets.push(Buffer.byteLength(pdf));pdf+=(i+1)+' 0 obj\n'+o+'\nendobj\n';}
 const xref=Buffer.byteLength(pdf);pdf+='xref\n0 6\n0000000000 65535 f \n'+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF';
 return Buffer.from(pdf);
}
test('connector preview and atomic intake preserve shared original bytes and make repeat/restart idempotent',async()=>{
 const bytes=textPdf(fakeLines);
 const attachment={...fakeMail.attachments[0],Size:bytes.length};
 const synthetic={...message,mail:{...fakeMail,attachments:[attachment]},files:[{id:attachment.Id,name:attachment.FileName,mime:attachment.MimeType,base64:bytes.toString('base64')}]};
 const initial=await readFile(join(dir,'invoices.json'),'utf8');
 const untouched=()=>{throw new Error('Strict source proof must not need a model');};
 const preview=await importConnectorMessage(synthetic,false,untouched);assert.equal(preview.status,'new');assert.equal(preview.rows.length,2);assert.equal(preview.applied,false);
 assert.equal(await readFile(join(dir,'invoices.json'),'utf8'),initial);
 const applied=await importConnectorMessage(synthetic,true,untouched);assert.equal(applied.applied,true);
 const after=JSON.parse(await readFile(join(dir,'invoices.json'),'utf8'));
 const stored=after.items.filter(x=>x.SourceMessageId===fakeMail.id);
 assert.equal(stored.length,2);assert.equal(new Set(stored.map(x=>x.Attachments[0].LocalSha256)).size,1);
 assert.deepEqual(await readConnectorFile(stored[0].Attachments[0].LocalSha256),bytes);
 await initializeInvoices(true);
 assert.equal((await importConnectorMessage(synthetic,true,untouched)).status,'unchanged');
 assert.deepEqual(JSON.parse(await readFile(join(dir,'invoices.json'),'utf8')),after);
 // Normal Gmail extraction keeps the required layout without altering existing flat text.
 const gmailMail=await withAttachmentText({...fakeMail,attachments:[attachment]},'',async()=>({data:bytes.toString('base64url')}));
 assert.equal(inspectCombinedPatientReceipt(gmailMail).kind,'split');
 assert.ok(!gmailMail.attachmentText.includes('\n'));
});

test('native Gmail resumes an unverified combined PDF without duplicating receipt lines on rescan or connector handoff',async()=>{
 const {collectInvoices}=await import('../apps/worker/dist/invoices.js');
 const account='native-synthetic@example.test',id='abcd5678ef90';
 const bytes=textPdf(fakeLines);
 const attachment={...fakeMail.attachments[0],Size:bytes.length};
 const messageMail={...fakeMail,id,threadId:id,attachments:[attachment]};
 const pdfBody={attachmentId:attachment.Id,size:bytes.length+1};
 const msg={id,threadId:id,internalDate:String(Date.parse(fakeMail.receivedAt)),labelIds:['INBOX'],payload:{mimeType:'multipart/mixed',
  headers:[{name:'Subject',value:messageMail.subject},{name:'From',value:messageMail.sender}],
  parts:[{mimeType:'text/plain',body:{data:Buffer.from('Fictional paid receipt').toString('base64url')}},
    {mimeType:'application/pdf',filename:attachment.FileName,body:pdfBody}]}};
 const unused=async()=>{throw new Error('A proven combined receipt must bypass aggregate classification');};
 const deps={credentials:async()=>({accounts:[{email:account,label:'Example'}]}),accessToken:async()=>'synthetic',classify:unused,historicalClassify:unused,reviewer:async()=>({explanation:'Synthetic review'}),gmail:async(_token,path)=>{
  if(path.startsWith('messages?'))return {messages:[{id}]};
  if(path.includes('/attachments/'))return {data:bytes.toString('base64url')};
  return msg;
 }};
 const readLedger=async()=>JSON.parse(await readFile(join(dir,'invoices.json'),'utf8'));
 const before=await readLedger();
 await collectInvoices(deps);
 const interrupted=await readLedger();
 assert.match(interrupted.accounts[account].error,/original PDF could not be verified/i);
 assert.ok(interrupted.accounts[account].window);
 assert.equal(interrupted.accounts[account].through,before.accounts[account]?.through);
 assert.equal(interrupted.lastSuccess,before.lastSuccess);
 assert.deepEqual(interrupted.items,before.items);
 assert.deepEqual(interrupted.decisions,before.decisions);

 await initializeInvoices(true);
 pdfBody.size=bytes.length;
 await collectInvoices(deps);
 const recovered=await readLedger();
 assert.equal(recovered.accounts[account].through,interrupted.accounts[account].window.before);
 assert.ok(recovered.accounts[account].lastSuccess);
 assert.deepEqual(recovered.decisions,before.decisions);
 const first=recovered.items.filter(x=>x.AccountEmail===account);
 const expectedDigest=createHash('sha256').update(bytes).digest('hex');
 assert.ok(first.every(row=>row.ReceiptServiceLine?.OriginalSha256===expectedDigest));
 assert.equal(first.length,2);assert.equal(first.reduce((s,x)=>s+x.Healthcare.PatientPaid,0),101);
 await collectInvoices(deps);
 const second=JSON.parse(await readFile(join(dir,'invoices.json'),'utf8')).items.filter(x=>x.AccountEmail===account);
 assert.deepEqual(second,first);
 const direct={...message,account,mail:messageMail,files:[{id:attachment.Id,name:attachment.FileName,mime:attachment.MimeType,base64:bytes.toString('base64')}]};
 assert.equal((await importConnectorMessage(direct,true,unused)).status,'unchanged');
 assert.deepEqual(JSON.parse(await readFile(join(dir,'invoices.json'),'utf8')).items.filter(x=>x.AccountEmail===account),first);
});

test('combined receipt source replay checks the exact original and preserves manual decisions',async()=>{
 const id='abcdef777778';
 const packet=lines=>{
   const bytes=textPdf(lines), attachment={...fakeMail.attachments[0],Size:bytes.length};
   return {...message,mail:{...fakeMail,id,threadId:id,attachments:[attachment]},
     files:[{id:attachment.Id,name:attachment.FileName,mime:attachment.MimeType,base64:bytes.toString('base64')}]};
 };
 const unused=async()=>{throw new Error('Do not classify a combined receipt');};
 const original=packet(fakeLines);
 const apply=await importConnectorMessage(original,true,unused);
 assert.equal(apply.applied,true);
 const {updateInvoiceStatus}=await import('../apps/worker/dist/invoices.js');
 await updateInvoiceStatus(apply.id,3);
 const after=await readFile(join(dir,'invoices.json'),'utf8');
 const originalReplay=await importConnectorMessage(original,true,unused);
 assert.equal(originalReplay.status,'unchanged');
 const changed=packet(fakeLines.map(l=>l.replace('Example Practitioner','Changed Practitioner')));
 const conflict=await importConnectorMessage(changed,true,unused);
 assert.equal(conflict.status,'multi-service-review');
 assert.equal(conflict.needsReview,true);
 assert.equal(conflict.applied,false);
 assert.equal(await readFile(join(dir,'invoices.json'),'utf8'),after);
});

test('distinct invoice references on an unfamiliar Jane layout cannot become one aggregate',()=>{
 const alternate=fakeLines.map(l=>l==='Items and Payments'?'Services and Payments':l);
 assert.equal(inspect(alternate).kind,'unsupported');
});
