import assert from 'node:assert/strict';
import {test} from 'node:test';
import {dec,house,jan,proposal,setup,title,type Harness} from './support.js';

// 三间住宅与一间商铺，四名业主；参与门槛 70%，使争议面积能否成立直接决定通过结论。
// 初始参与面积 14000/19000=73.7% 达标；撤销 h1(5000) 后降至 9000/19000=47.4%，结论翻转。
async function claimHoldings(h:Harness) {
  await h.apply('manage','estate-open',{
    label:'合成北区',firstMonth:'2026-12',homeRate:280,shopRate:410,
    quorumBps:7000,approvalBps:5000,collectionDay:10
  });
  for (const unit of [house('h1',5000),house('h2',5000),house('h3',5000),house('shop',4000,'shop')]) {
    await h.apply('counter','unit-register',unit);
  }
  for (const [unit,owner] of [['h1','alice'],['h2','bob'],['h3','deng'],['shop','chen']] as const) {
    await h.apply('counter','title-record',title(unit,owner));
  }
}

test('关闭后才收到的撤销凭证由复核员裁决，柜台不能改旧票，争议只冻结对应类型开账',async t=>{
  const h=await setup();
  t.after(h.close);
  await claimHoldings(h);
  // 先出首期 2026-12 账（基础费率），后续 2027-01 才能沿账期开账。
  await h.apply('cash','bill-issue',{id:'dec-run',month:'2026-12',tariff:'east-base'});
  // 本次只调住宅价，商铺价保持 410 不变。
  await h.apply('counter','proposal-open',proposal('change',{shopRate:410}));
  h.advance(dec+70);
  await h.apply('counter','proxy-grant',{
    id:'g1',proposal:'change',holder:'alice',grantee:'bob',units:['h1'],
    starts:dec+60,ends:dec+480,grantedAt:dec+55,evidence:'纸面委托仅列 h1'
  });
  // 同一业主就同一房屋的第二份委托（受托人不同），关闭后各自补交撤销凭证。
  await h.apply('counter','proxy-grant',{
    id:'g2',proposal:'change',holder:'alice',grantee:'chen',units:['h1'],
    starts:dec+61,ends:dec+480,grantedAt:dec+56,evidence:'另一份纸面委托同样仅列 h1'
  });
  await h.apply('counter','proposal-ballot',
    {proposal:'change',choice:'approve',voter:'alice',grant:'g1',evidence:'委托代投赞成票'});
  await h.apply('bob','proposal-ballot',{proposal:'change',choice:'approve'});
  await h.apply('chen','proposal-ballot',{proposal:'change',choice:'approve'});
  // 第四名业主 deng 全程不参与；爱丽丝仅凭 h1 代理票参与，本人未表明总体意见。
  h.advance(dec+500);
  const closed=await h.apply('review','proposal-close',{id:'change',finding:'按冻结票据复点'});
  assert.equal(closed.totals.confirmed,true);
  assert.equal(closed.tariff.shopRate,410);
  // 关闭后柜台收到正式撤销凭证：只能登记发生时点与收到时点，不能改票或改委托。
  h.advance(dec+900);
  await h.apply('counter','proposal-ballot',
    {proposal:'change',choice:'reject',voter:'alice'},'vote-closed');
  const claim=await h.apply('counter','proxy-claim',{
    id:'c1',proposal:'change',grant:'g1',occurredAt:dec+300,
    evidence:'窗口内签署、窗口关闭后才送达柜台的撤销声明'
  });
  assert.equal(claim.claim.state,'pending');
  assert.equal(claim.claim.occurredAt,dec+300);
  assert.equal(claim.claim.receivedAt,dec+900);
  // 同一委托重复登记待复核凭证会被拒绝；另一份委托的凭证可独立登记。
  await h.apply('counter','proxy-claim',
    {id:'dup',proposal:'change',grant:'g1',occurredAt:dec+305,evidence:'重复提交'},'claim-duplicate');
  // 窗口已关闭，直接撤销动作也只能转成复核凭证登记，不改旧票。
  const second=await h.apply('counter','proxy-revoke',
    {grant:'g2',occurredAt:dec+310,evidence:'补交的撤销声明'});
  assert.equal(second.claim.state,'pending');
  const grant=await h.get('counter','proposal/change');
  assert.equal(grant.grants[0].revokedAt,null);
  assert.equal(grant.review.pending,2);
  // 复核岗独立于议案经办（counter），可裁决；先裁决第一笔，尚有一笔待办故结论不翻转。
  const first=await h.apply('review','proxy-adjudicate',
    {id:'c1',decision:'accepted',basis:'核对签署日期在窗口内'});
  assert.equal(first.claimsRemaining,1);
  assert.equal(first.review.flipped,false);
  // 已裁决的凭证不能重复复核。
  await h.apply('review','proxy-adjudicate',
    {id:'c1',decision:'rejected',basis:'重复复核'},'claim-state');
  h.advance(jan);
  // 复核未办结：仅争议房屋 h1 暂缓；无争议的 h2、h3 与不变价商铺按有效价目先出同月账。
  const preview=await h.get('cash','bill-preview?month=2027-01');
  assert.deepEqual(preview.heldByReview,['h1']);
  assert.deepEqual(preview.figures.map((f:any)=>f.unit),['h2','h3','shop']);
  const firstRun=await h.apply('cash','bill-issue',{id:'shop-only',month:'2027-01',tariff:'change-rate'});
  assert.deepEqual(firstRun.invoices.map((b:any)=>b.unit).sort(),['h2','h3','shop']);
  const shopBill=firstRun.invoices.find((b:any)=>b.unit==='shop');
  assert.equal(shopBill.lines[0].rate,410);
  // 暂缓期间 h1 开不出来（其余房屋已开）。
  await h.apply('cash','bill-issue',{id:'homes-now',month:'2027-01',tariff:'change-rate'},'billing-held');
  // 第二张凭证也被采纳：两份委托均在窗口内撤销，h1 代理票全部失效，通过结论被翻转。
  const done=await h.apply('review','proxy-adjudicate',
    {id:second.claim.id,decision:'accepted',basis:'签署时点早于截止，撤销有效'});
  assert.equal(done.review.flipped,true);
  assert.equal(done.proposalPhase,'rejected');
  assert.equal(done.tariffChange.rescinded,'change-rate');
  assert.equal(done.tariffChange.tariff.id,'change-rate-reviewed');
  const detail=await h.get('review','proposal-review/change-review');
  assert.equal(detail.original.confirmed,true);
  assert.equal(detail.recomputed.confirmed,false);
  assert.equal(detail.settledAt,jan);
  assert.equal(detail.bases.find((b:any)=>b.unit==='h1').choice,null);
  // 两份委托均按各自凭证记录撤销时点与柜台收到时点。
  assert.deepEqual(detail.claims.map((c:any)=>c.state).sort(),['accepted','accepted']);
  // 复核后只补尚未开具的 h1 账单，沿用原价 280，其余账单不重复开具。
  const later=await h.get('cash','bill-preview?month=2027-01');
  assert.deepEqual(later.heldByReview,[]);
  assert.deepEqual(later.figures.map((f:any)=>f.unit),['h1','h2','h3','shop']);
  const makeUp=await h.apply('cash','bill-issue',{id:'homes-makeup',month:'2027-01',tariff:'change-rate-reviewed'});
  assert.deepEqual(makeUp.invoices.map((b:any)=>b.unit),['h1']);
  const homeBill=makeUp.invoices[0];
  assert.equal(homeBill.lines[0].rate,280);
  assert.equal(homeBill.lines[0].tariff,'change-rate-reviewed');
  // 再次补开没有新账单可出。
  await h.apply('cash','bill-issue',{id:'again',month:'2027-01',tariff:'change-rate-reviewed'},'billing-sequence');
  const runs=await h.get('cash','runs?from=2027-01&until=2027-01');
  assert.equal(runs.length,2);
});

test('撤销发生在窗口关闭之后的凭证被采纳也不能改变冻结结果',async t=>{
  const h=await setup();
  t.after(h.close);
  await claimHoldings(h);
  await h.apply('counter','proposal-open',proposal('change',{shopRate:410}));
  h.advance(dec+70);
  await h.apply('counter','proxy-grant',{
    id:'g1',proposal:'change',holder:'alice',grantee:'bob',units:['h1'],
    starts:dec+60,ends:dec+480,grantedAt:dec+55,evidence:'纸面委托仅列 h1'
  });
  await h.apply('counter','proposal-ballot',
    {proposal:'change',choice:'approve',voter:'alice',grant:'g1',evidence:'委托代投'});
  await h.apply('bob','proposal-ballot',{proposal:'change',choice:'approve'});
  await h.apply('chen','proposal-ballot',{proposal:'change',choice:'approve'});
  h.advance(dec+500);
  await h.apply('review','proposal-close',{id:'change',finding:'复点'});
  h.advance(dec+900);
  await h.apply('counter','proxy-claim',{
    id:'late',proposal:'change',grant:'g1',occurredAt:dec+600,evidence:'关闭后才发生的撤销'
  });
  await h.apply('review','proxy-adjudicate',
    {id:'late',decision:'accepted',basis:'凭证真实但发生太晚'},'claim-time');
  const rejected=await h.apply('review','proxy-adjudicate',
    {id:'late',decision:'rejected',basis:'撤销晚于截止，不影响冻结结果'});
  assert.equal(rejected.review.flipped,false);
  assert.equal(rejected.review.settledAt,dec+900);
  assert.equal((await h.get('review','proposal/change')).phase,'confirmed');
});
