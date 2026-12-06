import assert from 'node:assert/strict';
import {test} from 'node:test';
import {dec,house,proposal,setup,title,type Harness} from './support.js';

// 两名业主各有两间房（一间住宅、一间商铺），第三名业主只有一间住宅。
async function splitHoldings(h:Harness) {
  await h.apply('manage','estate-open',{
    label:'合成南区',firstMonth:'2026-12',homeRate:280,shopRate:410,
    quorumBps:6000,approvalBps:7500,collectionDay:10
  });
  for (const unit of [
    house('h1',5000),house('h2',5000),house('h3',4000),
    house('s1',3000,'shop'),house('s2',3000,'shop')
  ]) {
    await h.apply('counter','unit-register',unit);
  }
  for (const [unit,owner] of [
    ['h1','alice'],['s1','alice'],
    ['h2','bob'],['s2','bob'],
    ['h3','chen']
  ] as const) {
    await h.apply('counter','title-record',title(unit,owner));
  }
}

const homeOnly=(id='change')=>proposal(id,{shopRate:410});
const grant=(id:string,holder:string,grantee:string,units:string[],extra:Record<string,unknown>={})=>({
  id,proposal:'change',holder,grantee,units,
  starts:dec+60,ends:dec+480,grantedAt:dec+55,evidence:'纸面委托：仅就列明房屋代投调价票',...extra
});

test('部分委托只覆盖对应面积，撤销一间房后代理票与本人票按凭据分别核计',async t=>{
  const h=await setup();
  t.after(h.close);
  await splitHoldings(h);
  await h.apply('counter','proposal-open',homeOnly());
  h.advance(dec+70);
  // 爱丽丝只就住宅 h1 委托鲍勃代投，商铺 s1 不在委托内。
  await h.apply('counter','proxy-grant',grant('g1','alice','bob',['h1']));
  // 双向委托可以并存，只要业主、房屋、受托人不冲突。
  await h.apply('counter','proxy-grant',grant('g2','bob','alice',['s2'],{evidence:'鲍勃就其商铺委托爱丽丝'}));
  // 受托范围之外的房屋不能代投。
  await h.apply('counter','proposal-ballot',
    {proposal:'change',choice:'approve',voter:'alice',grant:'g1',units:['s1'],evidence:'越权纸票'},
    'proxy-scope');
  await h.apply('counter','proposal-ballot',
    {proposal:'change',choice:'approve',voter:'alice',grant:'g1',evidence:'委托代投'});
  await h.apply('alice','proposal-ballot',{proposal:'change',choice:'reject',units:['s1']});
  await h.apply('counter','proposal-ballot',
    {proposal:'change',choice:'approve',voter:'bob',grant:'g2',evidence:'委托代投'});
  h.advance(dec+120);
  // 爱丽丝在窗口内撤销 h1 的委托，原代理票随即失效。
  await h.apply('counter','proxy-revoke',{grant:'g1',occurredAt:dec+110,evidence:'业主当面撤销委托'});
  await h.apply('counter','proposal-ballot',
    {proposal:'change',choice:'approve',voter:'alice',grant:'g1',evidence:'撤销后代投'},
    'proxy-revoked');
  // 鲍勃本人只就住宅 h2 表态，其商铺 s2 仍由爱丽丝的代理票代表。
  await h.apply('bob','proposal-ballot',{proposal:'change',choice:'reject',units:['h2']});
  await h.apply('chen','proposal-ballot',{proposal:'change',choice:'approve'});
  const view=await h.get('review','proposal/change');
  const totals=view.totals;
  // 三名业主都参与（爱丽丝的 s1 本人票、鲍勃本人票、陈本人票），人数只计一次。
  assert.equal(totals.attended,3);
  // 参与面积：s1(3000)+h2(5000)+s2(3000)+h3(4000)=15000；被撤销的 h1(5000) 不计。
  assert.equal(totals.attendedArea,15000);
  // 赞同面积：s2 代理票(3000)+h3 本人票(4000)=7000；h1 代理票已撤销，s1/h2 本人反对。
  assert.equal(totals.approvedArea,7000);
  const h1=totals.bases.find((b:any)=>b.unit==='h1');
  assert.equal(h1.choice,null);
  assert.equal(h1.ballot,null);
  const s1=totals.bases.find((b:any)=>b.unit==='s1');
  assert.equal(s1.choice,'reject');
  assert.equal(s1.source,'self');
  const s2=totals.bases.find((b:any)=>b.unit==='s2');
  assert.equal(s2.choice,'approve');
  assert.equal(s2.source,'proxy');
  assert.equal(s2.grantee,'alice');
  const h2=totals.bases.find((b:any)=>b.unit==='h2');
  assert.equal(h2.choice,'reject');
  assert.equal(h2.source,'self');
  // 总体赞同人数只有陈（爱丽丝仅部分表态且含反对，鲍勃本人仅对 h2 反对）。
  assert.equal(totals.approves,1);
  assert.equal(totals.approval,false);
  const mine=await h.get('alice','proposal/change');
  assert.equal(mine.myDelegations.find((g:any)=>g.id==='g1').revokedAt,dec+110);
});

test('只有部分代理票而本人未表明总体意见时计参与但不计总体赞同，本人票随后覆盖代理意见',async t=>{
  const h=await setup();
  t.after(h.close);
  await splitHoldings(h);
  // 四名业主、赞同门槛 75%：只有真正本人总体赞同才计入人数。
  await h.apply('counter','unit-register',house('h4',3000));
  await h.apply('counter','title-record',title('h4','deng'));
  await h.apply('counter','proposal-open',homeOnly('change2'));
  h.advance(dec+70);
  await h.apply('counter','proxy-grant',{
    ...grant('g1','alice','bob',['h1']),proposal:'change2'
  });
  await h.apply('counter','proposal-ballot',
    {proposal:'change2',choice:'approve',voter:'alice',grant:'g1',evidence:'委托代投'});
  await h.apply('bob','proposal-ballot',{proposal:'change2',choice:'approve'});
  await h.apply('chen','proposal-ballot',{proposal:'change2',choice:'approve'});
  const before=await h.get('review','proposal/change2');
  // 爱丽丝参与（有 h1 代理票）但代理票不能替她作总体赞同：
  // 赞同人数只有 bob、chen 共 2/4=50%，达不到 75%；若错把代理票当本人赞同会得 3/4 而误通过。
  assert.equal(before.totals.attended,3);
  assert.equal(before.totals.approves,2);
  assert.equal(before.totals.approval,false);
  // h1 面积仍按代理凭据计赞同，只是不计业主总体赞同。
  assert.equal(before.totals.bases.find((b:any)=>b.unit==='h1').choice,'approve');
  // 爱丽丝本人后来投全房反对：覆盖 h1 代理意见，并形成她本人的总体反对。
  await h.apply('alice','proposal-ballot',{proposal:'change2',choice:'reject'});
  const after=await h.get('review','proposal/change2');
  assert.equal(after.totals.attended,3);
  assert.equal(after.totals.approves,2);
  assert.equal(after.totals.rejects,1);
  const h1=after.totals.bases.find((b:any)=>b.unit==='h1');
  assert.equal(h1.choice,'reject');
  assert.equal(h1.source,'self');
});

test('同一房屋本人与代理意见相反时以本人凭据为准，两张凭据均保留可查',async t=>{
  const h=await setup();
  t.after(h.close);
  await splitHoldings(h);
  await h.apply('counter','proposal-open',homeOnly('change3'));
  h.advance(dec+70);
  await h.apply('counter','proxy-grant',{
    ...grant('g1','alice','bob',['h1']),proposal:'change3'
  });
  // 代理先投赞成。
  await h.apply('counter','proposal-ballot',
    {proposal:'change3',choice:'approve',voter:'alice',grant:'g1',evidence:'代理赞成纸票'});
  // 本人随后就同一房屋投反对：本人意见优先，但代理票凭据仍保留。
  await h.apply('alice','proposal-ballot',{proposal:'change3',choice:'reject',units:['h1']});
  const view=await h.get('review','proposal/change3');
  const h1=view.totals.bases.find((b:any)=>b.unit==='h1');
  assert.equal(h1.choice,'reject');
  assert.equal(h1.source,'self');
  assert.equal(h1.grant,null);
  // 业主自助视图同时看得到本人票与代理票两张凭据。
  const mine=await h.get('alice','proposal/change3');
  const sources=mine.myBallots.map((b:any)=>b.source).sort();
  assert.deepEqual(sources,['proxy','self']);
  const proxyBallot=mine.myBallots.find((b:any)=>b.source==='proxy');
  assert.equal(proxyBallot.choice,'approve');
  assert.equal(proxyBallot.grant,'g1');
  // 部分本人票只决定 h1 面积意见，不构成业主总体反对，故总体反对人数为 0；
  // 她凭这张票参与，参加人数计一次，代理票不替业主作总体赞同。
  assert.equal(view.totals.rejects,0);
  assert.equal(view.totals.approves,0);
  assert.equal(view.totals.attended,1);
  // h1 面积按本人反对核对，不计入赞同面积。
  assert.equal(view.totals.approvedArea,0);
  assert.equal(view.totals.attendedArea,5000);
});
