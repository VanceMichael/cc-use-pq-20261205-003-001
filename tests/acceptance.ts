import assert from 'node:assert/strict';
import {approved,bank,dec,holdings,invoice,issueDec,jan,pay,setup} from './support.js';

const h=await setup();
try {
  await holdings(h);
  const old=invoice(await issueDec(h),'n1');
  await h.apply('cash','payment',pay(old,old.amount,'r','bank-r'));
  const resolution=await approved(h);
  assert.equal(resolution.tariff.id,'change-rate');
  const notice=(await h.get('alice','notices')).items[0];
  assert.equal(notice.effective,'2027-01');
  await h.apply('alice','notice-receive',{id:notice.id});
  h.advance(jan);
  const close=await h.apply('manage','statement-close',{id:'dec-close',from:dec,before:jan});
  assert.equal(close.payment,old.amount);
  assert.equal(close.credit,0);
  const current=invoice(await h.apply('cash','bill-issue',{id:'j',month:'2027-01',tariff:'change-rate'}),'n1');
  assert.equal(current.amount-old.amount,1600);
  await h.apply('alice','issue-open',{id:'issue-1',bill:old.id,amount:400,reason:'已付账单有应退差额'});
  const result=await h.apply('review','issue-conclude',{issue:'issue-1',decision:'adjusted',amount:400,
    finding:'接受确认的部分调整'});
  assert.equal(result.refundable,400);
  const send=h.request('cash','refund',{id:'refund-1',receipt:'r',bill:old.id,amount:400,reference:'bank-f'});
  const saved=await send();
  assert.equal(saved.status,200);
  h.revision=saved.data.revision;
  const rows=await h.apply('cash','bank-import',{entries:[
    bank('in','bank-r',old.amount),bank('out','bank-f',400,'out')
  ]});
  assert.equal(rows.matched,2);
  await h.restart();
  assert.deepEqual(await send(),saved);
  assert.deepEqual(await h.get('cash','statement/dec-close'),close);
  const now=await h.get('alice','invoice/'+old.id);
  assert.equal(now.accounting.refunded,400);
  assert.equal(now.accounting.surplus,0);
  assert.equal((await h.get('alice','invoice/'+current.id)).accounting.open,current.amount);
  console.log(JSON.stringify({previous:old.amount,current:current.amount,actualRefund:now.accounting.refunded,
    bankMatched:rows.matched,preserved:close.id,restart:true}));
} finally {
  await h.close();
}
