import assert from 'node:assert/strict';
import {test} from 'node:test';
import {bank,dec,holdings,house,invoice,issueDec,jan,pay,register,setup,title} from './support.js';

test('同一小区隔离住户，另一小区的经理也不能读账单',async t=>{
  const h=await setup();
  t.after(h.close);
  await holdings(h);
  await h.apply('west','estate-open',{...register,label:'合成西区'});
  await h.apply('west','unit-register',house('west1',7400));
  await h.apply('west','title-record',title('west1','wei'));
  const b=invoice(await issueDec(h),'n1');
  const foreign=await h.fetchJson('/v1/invoice/'+b.id,'west');
  assert.equal(foreign.status,404);
  assert.equal(foreign.data.error,'scope');
  const coworker=await h.fetchJson('/v1/invoice/'+b.id,'chen');
  assert.equal(coworker.status,403);
  const anon=await h.fetchJson('/v1/invoice/'+b.id,null);
  assert.equal(anon.status,401);
  const own=await h.get('alice','invoice/'+b.id);
  assert.equal(own.holder,'alice');
  const other=await h.get('west','roster');
  assert.deepEqual(other.units.map((u:any)=>u.unit),['west1']);
});

test('重发银行资料整批失败时不会保存前面任何一项',async t=>{
  const h=await setup();
  t.after(h.close);
  await holdings(h);
  const b=invoice(await issueDec(h),'n1');
  await h.apply('cash','payment',pay(b,100,'r1','base-ref'));
  await h.apply('cash','bank-import',{entries:[bank('b1','base-ref',100)]});
  const original=h.revision;
  await h.apply('cash','bank-import',{entries:[bank('b2','new-reference',100),bank('b3','base-ref',100)]},'bank-repeat');
  assert.equal((await h.fetchJson('/health',null)).data.revision,original);
  h.advance(dec+1);
  const report=await h.get('cash','bank?from='+dec+'&until='+(dec+1));
  assert.deepEqual(report.items.map((r:any)=>r.id),['b1']);
  const second=await h.apply('cash','bank-import',{entries:[bank('b2','new-reference',50)]});
  assert.equal(second.items[0].status,'pending');
});

test('请求回执重放后读取原修订，改内容使用同请求号会被拒绝',async t=>{
  const h=await setup();
  t.after(h.close);
  await holdings(h);
  const before=h.revision;
  const doc={unit:'n1',enabled:false,reason:'以确认的办结状态为准'};
  const create=h.request('manage','unit-toggle',doc,'retire-once');
  const first=await create();
  assert.equal(first.status,200);
  assert.equal(first.data.result.unit.enabled,false);
  h.revision=first.data.revision;
  await h.restart();
  assert.deepEqual(await create(),first);
  const conflict=h.request('manage','unit-toggle',{...doc,enabled:true},'retire-once');
  assert.equal((await conflict()).data.error,'request-reused');
  assert.equal((await h.fetchJson('/health',null)).data.revision,before+1);
  h.advance(jan);
  await h.apply('manage','unit-toggle',{unit:'n1',enabled:true,reason:'重新纳入'});
  const roster=await h.get('manage','roster?month=2027-01');
  assert.equal(roster.units.find((u:any)=>u.unit==='n1').enabled,true);
});
