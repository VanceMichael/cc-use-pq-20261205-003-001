import assert from 'node:assert/strict';
import {test} from 'node:test';
import {dec,holdings,invoice,issueDec,servicePlan,services,setup} from './support.js';

test('已报缺损、实际处置与复查是各自的工作事实',async t=>{
  const h=await setup();
  t.after(h.close);
  await holdings(h);
  await services(h);
  await h.apply('counter','service-draft',{...servicePlan,id:'overlap'});
  await h.apply('review','service-activate',{id:'overlap',basis:'重叠'},'service-overlap');
  const when=dec+100;
  h.advance(when);
  const defect={id:'hall1',item:'light',occurred:when,observation:'走道人行灯停用',verdict:'deficient'};
  await h.apply('counter','inspection-record',defect);
  await h.apply('manage','followup-assign',{id:'fix',inspection:'hall1',handler:'counter',due:when+600});
  await h.apply('counter','inspection-record',{...defect,id:'new',previous:'hall1',verdict:'passed'},'followup-exists');
  await h.apply('review','followup-review',{id:'fix',outcome:'closed',basis:'不看现场回报'},'followup-state');
  await h.apply('counter','followup-perform',{id:'fix',action:'已更换照明件'});
  const desk=await h.get('review','followup?until='+(when+600));
  assert.equal(desk.review,1);
  await h.apply('review','followup-review',{id:'fix',outcome:'reopened',basis:'现场仍有断续闪烁'});
  await h.apply('counter','followup-perform',{id:'fix',action:'复验接头并重新固定'});
  await h.apply('review','followup-review',{id:'fix',outcome:'closed',basis:'复查期间稳定点亮'});
  const list=await h.get('alice','inspections');
  assert.equal(list.length,1);
  assert.equal(list[0].verdict,'deficient');
  assert.equal(list[0].followUp.state,'closed');
  const report=await h.get('review','service-scorecard');
  assert.equal(report.months[0].items[0].recovered,1);
  assert.equal(report.months[0].items[0].notObserved,3);
  const log=await h.get('review','history?subject=fix');
  assert.deepEqual(log.rows.map((r:any)=>r.action),
    ['followup-assign','followup-perform','followup-review','followup-perform','followup-review']);
});

test('按门牌限制现场凭证可读，异议只引用本期本户或公共证据',async t=>{
  const h=await setup();
  t.after(h.close);
  await holdings(h);
  await services(h);
  const bills=await issueDec(h);
  const publicEntry={id:'p',item:'light',occurred:dec,observation:'公共观察',verdict:'passed'};
  await h.apply('counter','inspection-record',publicEntry);
  await h.apply('counter','inspection-record',{...publicEntry,id:'s',item:'entry',unit:'shop',observation:'商铺内私人资料'});
  const available=await h.get('alice','inspections');
  assert.deepEqual(available.map((r:any)=>r.id),['p']);
  assert.equal((await h.get('chen','inspections')).length,2);
  const home=invoice(bills,'n1');
  await h.apply('alice','issue-open',{id:'ask',bill:home.id,amount:200,reason:'核对服务'});
  await h.apply('alice','issue-evidence',{id:'link',issue:'ask',observation:'s'},'inspection-link');
  await h.apply('alice','issue-evidence',{id:'link',issue:'ask',observation:'p'});
  const evidence=await h.get('alice','issue/ask');
  assert.equal(evidence.evidence[0].observation,'p');
  assert.equal(evidence.evidence[0].description,'公共观察');
  assert.equal((await h.fetchJson('/v1/issue/ask','chen')).status,403);
});
