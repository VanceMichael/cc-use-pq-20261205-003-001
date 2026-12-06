import type {Book} from '../foundation/book.js';
import type {Action,Ballot,BallotReview,BallotSource,Person,Proposal,ProxyClaim,ProxyGrant,Tariff,TallySnapshot} from '../foundation/types.js';
import {externalId,id,instant,insist,integer,list,month,monthAt,prose,select,shape,sum} from '../foundation/values.js';
import {electorate,permit,scoped} from '../registry/holdings.js';
import {announceTariff} from './notices.js';

export function tariffFor(book:Book,estate:string,of:string) {
  const row=book.rows('tariffs',estate).filter(t=>t.after<=of&&t.rescindedAt===null)
    .sort((a,b)=>b.after.localeCompare(a.after))[0];
  insist(row,'tariff-gap','该账期没有已确认的收费表');
  return row;
}

export function openVote(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'clerk','manager');
  const estate=book.get('estates',ctx.actor.estate);
  const d=shape(raw,['id','subject','effective','starts','closes','homeRate','shopRate']);
  const effective=month(d.effective);
  const current=monthAt(ctx.at);
  const last=book.rows('tariffs',estate.id).sort((a,b)=>b.after.localeCompare(a.after))[0];
  insist(effective>current&&effective>last.after,'effective','新费率只适用于未来且晚于已有费率');
  insist(!book.rows('billingRuns',estate.id).some(r=>r.month>=effective),'issued','有效月份已开账');
  insist(!book.rows('proposals',estate.id).some(p=>p.phase==='open'),'vote-active','小区已有待决议案');
  const starts=instant(d.starts,'接受票据起点');
  const closes=instant(d.closes,'接受票据截止');
  insist(starts>=ctx.at&&closes>starts&&closes-starts<=31*86400,'vote-window','表决时间窗口不合适',400);
  insist(monthAt(closes)<effective,'vote-deadline','须在生效月份之前完成表决',400);
  const roster=electorate(book,estate.id,current);
  insist(roster.length>0,'empty-roster','没有可表决权属');
  const homeRate=integer(d.homeRate,0,20000,'住宅单价');
  const shopRate=integer(d.shopRate,0,20000,'商铺单价');
  insist(homeRate!==last.homeRate||shopRate!==last.shopRate,'no-change','至少有一项收费改变',400);
  const p:Proposal={id:externalId(d.id,'议案'),estate:estate.id,subject:prose(d.subject,'说明'),phase:'open',
    by:ctx.actor.id,baseTariff:last.id,effective,starts,closes,homeRate,shopRate,electorate:roster,
    quorumBps:estate.quorumBps,approvalBps:estate.approvalBps,confirmedBy:null,completedAt:null};
  return book.insert('proposals',p,estate.id);
}

function unitArea(book:Book,p:Proposal) {
  const map=new Map<string,number>();
  for (const unit of book.rows('units',p.estate)) map.set(unit.id,unit.area);
  return map;
}

function activeGrantsFor(book:Book,p:Proposal) {
  return book.rows('proxyGrants',p.estate).filter(g=>g.proposal===p.id);
}

function grantEffectiveInWindow(g:ProxyGrant) {
  return g.revokedAt===null;
}

function ballotGrant(book:Book,p:Proposal,b:Ballot):ProxyGrant|null {
  if (b.source!=='proxy'||b.grant===null) return null;
  const grant=book.rows('proxyGrants',p.estate).find(g=>g.id===b.grant&&g.proposal===p.id);
  return grant??null;
}

// 截止时仍属有效的票据：本人票始终有效；代理票要求授权未在窗口内撤销。
// 窗口关闭后才收到的撤销依据不会改动授权，须由复核凭证裁决后才影响重算结果。
function effectiveBallots(book:Book,p:Proposal,closed:boolean) {
  return book.rows('ballots',p.estate).filter(b=>b.proposal===p.id).filter(b=>{
    if (b.source==='self') return true;
    const grant=ballotGrant(book,p,b);
    if (!grant) return false;
    if (closed) return grantEffectiveInWindow(grant);
    return grantLiveAt(grant,b.at);
  });
}

function grantLiveAt(g:ProxyGrant,at:number) {
  return g.revokedAt===null&&at>=g.starts&&at<=g.ends;
}

const reaches=(part:number,whole:number,bps:number)=>whole>0&&part*10000>=whole*bps;

export interface UnitBasis {
  unit:string;
  area:number;
  kind:'home'|'shop';
  choice:'approve'|'reject'|'abstain'|null;
  source:BallotSource|null;
  ballot:string|null;
  grant:string|null;
  grantee:string|null;
}
export interface Tally extends TallySnapshot {
  homeArea:number;
  shopArea:number;
  attendedHomeArea:number;
  attendedShopArea:number;
  approvedHomeArea:number;
  approvedShopArea:number;
  bases:UnitBasis[];
}

// 逐房屋核对真正有效的凭据：本人就该房屋的意见优先于代理意见；
// 参加人数对同一业主只计一次，但面积与意见按各房屋的凭据分别核对。
export function tally(book:Book,p:Proposal,closed=true):Tally {
  const areas=unitArea(book,p);
  const ballots=effectiveBallots(book,p,closed);
  const kinds=new Map(book.rows('units',p.estate).map(u=>[u.id,u.kind]));
  const bases:UnitBasis[]=[];
  const attendedHolders=new Set<string>();
  const approvingHolders=new Set<string>();
  let totalArea=0,attendedArea=0,approvedArea=0;
  let homeArea=0,shopArea=0,attendedHomeArea=0,attendedShopArea=0,approvedHomeArea=0,approvedShopArea=0;
  let rejects=0,abstains=0;
  for (const elector of p.electorate) {
    // 本人票按其实际 scope 覆盖对应房屋；无 scope 的旧票覆盖业主全部房屋。
    const selfBallots=ballots.filter(b=>b.source==='self'&&b.holder===elector.holder);
    const selfFor=(unit:string)=>selfBallots
      .filter(b=>b.scope.length===0||b.scope.includes(unit))
      .sort((a,b)=>b.at-a.at||a.id.localeCompare(b.id))[0]??null;
    const proxyFor=(unit:string)=>ballots
      .filter(b=>b.source==='proxy'&&b.holder===elector.holder&&b.scope.includes(unit))
      .sort((a,b)=>b.at-a.at||a.id.localeCompare(b.id))[0]??null;
    let holderTookPart=false;
    for (const unit of elector.scope) {
      const area=areas.get(unit)??0;
      const kind=kinds.get(unit)==='shop'?'shop':'home';
      totalArea+=area;
      if (kind==='shop') shopArea+=area; else homeArea+=area;
      const self=selfFor(unit);
      const proxy=proxyFor(unit);
      const chosen=self??proxy;
      const basis:UnitBasis={unit,area,kind,choice:chosen?.choice??null,
        source:chosen?.source??null,ballot:chosen?.id??null,grant:chosen?.grant??null,
        grantee:chosen?.grantee??null};
      bases.push(basis);
      if (chosen) {
        holderTookPart=true;
        attendedArea+=area;
        if (kind==='shop') attendedShopArea+=area; else attendedHomeArea+=area;
        if (chosen.choice==='approve') {
          approvedArea+=area;
          if (kind==='shop') approvedShopArea+=area; else approvedHomeArea+=area;
        }
      }
    }
    if (holderTookPart) {
      attendedHolders.add(elector.holder);
      // 只有本人表明总体意见时才按本人意见计入人数；仅有部分代理票不能替业主作总体赞同。
      const blanket=selfBallots.find(b=>b.scope.length===0);
      const coversAll=elector.scope.every(u=>selfFor(u)!==null);
      const ownOverall=blanket??(coversAll?selfBallots.sort((a,b)=>b.at-a.at)[0]:null);
      if (ownOverall) {
        if (ownOverall.choice==='approve') approvingHolders.add(elector.holder);
        else if (ownOverall.choice==='reject') rejects++;
        else abstains++;
      }
    }
  }
  const attended=attendedHolders.size;
  const approves=approvingHolders.size;
  const quorum=reaches(attended,p.electorate.length,p.quorumBps)&&reaches(attendedArea,totalArea,p.quorumBps);
  const approval=reaches(approves,attended,p.approvalBps)&&
    reaches(approvedArea,attendedArea,p.approvalBps);
  return {electors:p.electorate.length,totalArea,attended,attendedArea,approves,approvedArea,rejects,abstains,
    quorum,approval,confirmed:quorum&&approval,homeArea,shopArea,attendedHomeArea,attendedShopArea,
    approvedHomeArea,approvedShopArea,bases};
}

function snapshot(t:Tally):TallySnapshot {
  return {electors:t.electors,totalArea:t.totalArea,attended:t.attended,attendedArea:t.attendedArea,
    approves:t.approves,approvedArea:t.approvedArea,rejects:t.rejects,abstains:t.abstains,
    quorum:t.quorum,approval:t.approval,confirmed:t.confirmed};
}

export function cast(book:Book,ctx:Action,raw:unknown) {
  const d=shape(raw,['proposal','choice'],['voter','evidence','units','grant']);
  const p=scoped(book,'proposals',d.proposal,ctx.actor.estate);
  insist(p.phase==='open'&&ctx.at>=p.starts&&ctx.at<p.closes,'vote-closed','当前不接受选票');
  const isResident=ctx.actor.role==='resident';
  if (!isResident) permit(ctx.actor,'clerk');
  // 业主只能就名录中本人名下的面积投票（本人票或本人受托的代投票）；纸票依据只由柜台录。
  insist(!isResident||d.voter===undefined&&d.evidence===undefined,
    'vote-self','业主只能办理本人选票',403);
  const elector=p.electorate.find(v=>v.holder===(isResident?ctx.actor.id:id(d.voter,'选票所有人')));
  insist(elector,'not-elector','冻结名录中没有这位业主',403);
  const choice=select(d.choice,['approve','reject','abstain'],'选票');
  let source:BallotSource='self';
  let holder=elector.holder;
  let grantee:string|null=null;
  let grantId:string|null=null;
  let scope:string[]=[];
  if (d.grant!==undefined) {
    source='proxy';
    const grant=book.rows('proxyGrants',p.estate).find(g=>g.id===id(d.grant,'委托编号')&&g.proposal===p.id);
    insist(grant,'proxy-missing','没有这份书面委托',400);
    insist(grant.holder===elector.holder,'proxy-owner','委托不属于该业主',403);
    insist(grant.holder!==grant.grantee,'proxy-grantee','委托人不能凭自己的委托代投',403);
    // 业主自助渠道只可作为受托人代投；柜台依据纸面委托代录时，受托人记录在票上备查。
    insist(!isResident||grant.grantee===ctx.actor.id,'proxy-grantee','只有受托业主可凭这份委托代投',403);
    insist(ctx.at>=grant.starts&&ctx.at<=grant.ends,'proxy-window','代投不在委托期限内');
    insist(grant.revokedAt===null,'proxy-revoked','这份委托已在窗口内撤销');
    grantId=grant.id;
    grantee=grant.grantee;
    const asked=d.units===undefined?grant.units:list(d.units,1,elector.scope.length,v=>id(v,'房屋'));
    for (const unit of asked) {
      insist(grant.units.includes(unit),'proxy-scope','委托仅含其中一间房屋，不能代投其他面积',403);
      insist(elector.scope.includes(unit),'roster-scope','冻结名录不含该房屋',403);
    }
    scope=[...new Set(asked)].sort();
  } else if (d.units!==undefined) {
    scope=list(d.units,1,elector.scope.length,v=>id(v,'房屋'));
    for (const unit of scope) insist(elector.scope.includes(unit),'roster-scope','冻结名录不含该房屋',403);
    scope=[...new Set(scope)].sort();
  }
  const existing=book.rows('ballots',p.estate).filter(v=>v.proposal===p.id&&v.holder===holder&&
    v.source===source&&(source==='self'||v.grant===grantId)&&v.scope.join('|')===scope.join('|'));
  const record=existing.sort((a,b)=>b.at-a.at)[0];
  const proof=isResident?null:prose(d.evidence??(source==='proxy'?'委托代投':'纸质票证'),'纸质票证');
  const keyScope=scope.length?scope.join('-'):'all';
  const value:Ballot={
    id:p.id.length+'-'+p.id+'-'+holder+'-'+source+'-'+(grantId??'self')+'-'+keyScope,
    proposal:p.id,voter:holder,holder,grantee,grant:grantId,choice,at:ctx.at,
    count:(record?.count??0)+1,evidence:proof,source,scope
  };
  const old=record?.choice??null;
  if (record) book.update('ballots',value);
  else book.insert('ballots',value,p.estate);
  return {ballot:value,old};
}

export function registerProxyGrant(book:Book,ctx:Action,raw:unknown,people:ReadonlyMap<string,Person>) {
  permit(ctx.actor,'clerk','manager');
  const d=shape(raw,['id','proposal','holder','grantee','units','starts','ends','grantedAt','evidence']);
  const p=scoped(book,'proposals',d.proposal,ctx.actor.estate);
  insist(p.phase==='open','vote-state','只可对进行中的议案登记委托');
  const holder=id(d.holder,'委托人');
  const elector=p.electorate.find(v=>v.holder===holder);
  insist(elector,'not-elector','冻结名录中没有这位业主',403);
  const grantee=people.get(id(d.grantee,'受托人'));
  insist(grantee&&grantee.role==='resident'&&grantee.estate===p.estate&&grantee.id!==holder,
    'proxy-grantee','受托人须为本小区另一位业主',400);
  const units=list(d.units,1,elector.scope.length,v=>id(v,'房屋'));
  for (const unit of units) {
    insist(elector.scope.includes(unit),'proxy-scope','委托只能覆盖业主在冻结名录内的房屋',403);
  }
  const scope=[...new Set(units)].sort();
  const starts=instant(d.starts,'委托起点');
  const ends=instant(d.ends,'委托终点');
  const grantedAt=instant(d.grantedAt,'委托发生时点');
  insist(starts>=p.starts&&ends<=p.closes&&starts<=ends,'proxy-window','委托期限须落在表决窗口内',400);
  insist(grantedAt>=p.starts&&grantedAt<=ctx.at,'proxy-time','委托发生时点不合适',400);
  const prior=activeGrantsFor(book,p);
  for (const unit of scope) {
    insist(!prior.some(g=>g.revokedAt===null&&g.grantee===grantee.id&&g.units.includes(unit)),
      'proxy-duplicate','该房屋对同一受托人已有有效委托',409);
  }
  const row:ProxyGrant={id:id(d.id,'委托'),estate:p.estate,proposal:p.id,holder,grantee:grantee.id,
    units:scope,starts,ends,grantedAt,recordedAt:ctx.at,evidence:prose(d.evidence,'委托凭据'),
    revokedAt:null,revokeRecordedAt:null,revokeEvidence:null};
  return book.insert('proxyGrants',row,p.estate);
}

export function revokeProxy(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'clerk','manager');
  const d=shape(raw,['grant','occurredAt','evidence']);
  const grant=scoped(book,'proxyGrants',d.grant,ctx.actor.estate);
  const p=book.get('proposals',grant.proposal);
  insist(grant.estate===ctx.actor.estate,'scope','记录不存在',404);
  insist(grant.revokedAt===null,'proxy-revoked','这份委托已经撤销',409);
  const occurredAt=instant(d.occurredAt,'撤销发生时点');
  insist(occurredAt>=grant.grantedAt&&occurredAt<=ctx.at,'proxy-time','撤销发生时点不合适',400);
  const evidence=prose(d.evidence,'撤销凭据');
  // 窗口关闭后才收到的撤销依据不得直接改动已冻结票据，改为登记复核凭证。
  if (ctx.at>=p.closes||occurredAt>=p.closes) {
    return registerClaim(book,ctx,{proposal:p.id,grant:grant.id,occurredAt,evidence});
  }
  const row:ProxyGrant={...grant,revokedAt:occurredAt,revokeRecordedAt:ctx.at,revokeEvidence:evidence};
  return {grant:book.update('proxyGrants',row),claim:null};
}

export function registerClaim(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'clerk','manager');
  const d=shape(raw,['proposal','grant','occurredAt','evidence'],['id']);
  const p=scoped(book,'proposals',d.proposal,ctx.actor.estate);
  insist(p.phase!=='open','vote-open','表决窗口未关闭，撤销应直接在委托上办理',409);
  const grant=book.rows('proxyGrants',p.estate).find(g=>g.id===id(d.grant,'委托编号')&&g.proposal===p.id);
  insist(grant,'proxy-missing','没有这份书面委托',400);
  const occurredAt=instant(d.occurredAt,'撤销发生时点');
  insist(occurredAt>=grant.grantedAt,'proxy-time','撤销发生时点早于委托',400);
  const review=book.rows('ballotReviews',p.estate).find(r=>r.proposal===p.id);
  insist(review,'review-missing','该议案还没有冻结复核记录',409);
  const pending=book.rows('proxyClaims',p.estate);
  insist(!pending.some(c=>c.grant===grant.id&&c.state==='pending'),'claim-duplicate','该委托已有待复核凭证',409);
  const sequence=pending.length+1;
  const row:ProxyClaim={id:(d.id===undefined?p.id+'-claim-'+sequence:id(d.id,'复核凭证')),
    estate:p.estate,proposal:p.id,grant:grant.id,recordedBy:ctx.actor.id,occurredAt,
    receivedAt:ctx.at,evidence:prose(d.evidence,'正式凭证'),state:'pending',
    decidedAt:null,decidedBy:null,basis:null};
  return {grant,claim:book.insert('proxyClaims',row,p.estate)};
}

function replaceConfirmedTariff(book:Book,p:Proposal,ctx:Action) {
  const confirmed=book.rows('tariffs',p.estate).find(t=>t.proposal===p.id);
  if (!confirmed) return null;
  const fallback=book.rows('tariffs',p.estate).filter(t=>t.after<=p.effective&&t.id!==confirmed.id&&t.rescindedAt===null)
    .sort((a,b)=>b.after.localeCompare(a.after))[0];
  insist(fallback,'tariff-gap','缺少复核后可沿用的原收费表');
  book.update('tariffs',{...confirmed,proposal:null,rescindedAt:ctx.at});
  const corrected:Tariff={...fallback,id:p.id+'-rate-reviewed',after:p.effective,proposal:p.id,
    announcedAt:ctx.at,rescindedAt:null};
  book.insert('tariffs',corrected,p.estate);
  return {rescinded:confirmed.id,tariff:corrected};
}

export function adjudicateClaim(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'reviewer');
  const d=shape(raw,['id','decision','basis']);
  const claim=scoped(book,'proxyClaims',d.id,ctx.actor.estate);
  insist(claim.state==='pending','claim-state','该凭证已经复核',409);
  const p=book.get('proposals',claim.proposal);
  insist(p.by!==ctx.actor.id,'claim-reviewer','须由独立于议案经办的复核岗位确认',403);
  const review=book.rows('ballotReviews',p.estate).find(r=>r.proposal===p.id);
  insist(review,'review-missing','缺少冻结复核记录',409);
  const decision=select(d.decision,['accepted','rejected'],'复核结论');
  const basis=prose(d.basis,'复核依据',600);
  const grant=book.get('proxyGrants',claim.grant);
  // 先校验可裁决性，再落库；不满足时整笔办理不产生任何变更。
  if (decision==='accepted') {
    insist(claim.occurredAt<p.closes,'claim-time','撤销发生在窗口关闭之后，不能影响冻结结果',400);
  }
  const decided:ProxyClaim={...claim,state:decision,decidedAt:ctx.at,decidedBy:ctx.actor.id,basis};
  book.update('proxyClaims',decided);
  if (decision==='accepted') {
    book.update('proxyGrants',{...grant,revokedAt:claim.occurredAt,
      revokeRecordedAt:claim.receivedAt,revokeEvidence:claim.evidence});
  }
  const remaining=book.rows('proxyClaims',p.estate).filter(c=>c.proposal===p.id&&c.state==='pending');
  let recomputed:TallySnapshot|null=review.recomputed;
  let flipped=review.flipped;
  let tariffChange:{rescinded:string;tariff:Tariff}|null=null;
  let settledAt=review.settledAt;
  if (remaining.length===0) {
    const totals=snapshot(tally(book,p,true));
    recomputed=totals;
    flipped=totals.confirmed!==review.original.confirmed;
    settledAt=ctx.at;
    if (flipped&&p.phase==='confirmed'&&!totals.confirmed) {
      tariffChange=replaceConfirmedTariff(book,p,ctx);
      book.update('proposals',{...p,phase:'rejected',completedAt:ctx.at});
    }
  }
  const updated:BallotReview={...review,recomputed,flipped,settledAt};
  book.update('ballotReviews',updated);
  return {claim:decided,review:updated,tariffChange,
    claimsRemaining:remaining.length,proposalPhase:book.get('proposals',p.id).phase};
}

export function closeVote(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'reviewer');
  const d=shape(raw,['id','finding']);
  const p=scoped(book,'proposals',d.id,ctx.actor.estate);
  insist(p.phase==='open'&&ctx.at>=p.closes,'vote-incomplete','尚未到独立复点时点');
  insist(p.by!==ctx.actor.id,'vote-reviewer','须由独立岗位确认',403);
  const finding=prose(d.finding,'依据');
  const totals=tally(book,p,true);
  let tariff:Tariff|null=null;
  if (totals.confirmed) {
    const newest=book.rows('tariffs',p.estate).sort((a,b)=>b.after.localeCompare(a.after))[0];
    insist(newest?.id===p.baseTariff&&newest.after<p.effective,'tariff-changed','上一费率已变更，须重新确认');
    insist(monthAt(ctx.at)<p.effective&&!book.rows('billingRuns',p.estate).some(r=>r.month>=p.effective),
      'vote-stale','预定生效月份已开始，须重新提案');
    tariff={id:p.id+'-rate',estate:p.estate,after:p.effective,proposal:p.id,homeRate:p.homeRate,shopRate:p.shopRate,announcedAt:ctx.at,rescindedAt:null};
    book.insert('tariffs',tariff,p.estate);
    announceTariff(book,tariff,p.electorate);
  }
  const proposal=book.update('proposals',{...p,phase:tariff?'confirmed':'rejected',completedAt:ctx.at,confirmedBy:ctx.actor.id});
  const review:BallotReview={id:p.id+'-review',estate:p.estate,proposal:p.id,closedAt:ctx.at,
    original:snapshot(totals),recomputed:null,flipped:false,settledAt:null};
  book.insert('ballotReviews',review,p.estate);
  return {proposal,tariff,totals,finding,review};
}

export function withdrawVote(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'manager');
  const d=shape(raw,['id','reason']);
  const p=scoped(book,'proposals',d.id,ctx.actor.estate);
  insist(p.phase==='open','vote-state','只可撤回尚未确认的议案');
  const reason=prose(d.reason,'撤回缘由');
  return {proposal:book.update('proposals',{...p,phase:'withdrawn',completedAt:ctx.at}),reason};
}

export function reviewView(book:Book,ctx:Action,id:string) {
  permit(ctx.actor,'manager','clerk','reviewer','cashier');
  const review=scoped(book,'ballotReviews',id,ctx.actor.estate);
  const p=book.get('proposals',review.proposal);
  const claims=book.rows('proxyClaims',p.estate).filter(c=>c.proposal===p.id)
    .sort((a,b)=>a.receivedAt-b.receivedAt||a.id.localeCompare(b.id))
    .map(c=>({...c,grant:book.get('proxyGrants',c.grant)}));
  const totals=tally(book,p,true);
  return {
    id:review.id,proposal:p.id,phase:book.get('proposals',p.id).phase,
    closedAt:review.closedAt,original:review.original,recomputed:review.recomputed,
    flipped:review.flipped,settledAt:review.settledAt,
    pending:claims.filter(c=>c.state==='pending').length,
    claims,
    kinds:{
      home:{total:totals.homeArea,attended:totals.attendedHomeArea,approved:totals.approvedHomeArea},
      shop:{total:totals.shopArea,attended:totals.attendedShopArea,approved:totals.approvedShopArea}
    },
    bases:totals.bases
  };
}

// 复核悬而未决时，仅有撤销争议的具体房屋暂缓开账；
// 同类型但凭据无争议的房屋、以及已确认不变价的另一类型房屋都不受影响。
export function unitsHeldByReview(book:Book,p:Proposal) {
  const review=book.rows('ballotReviews',p.estate).find(r=>r.proposal===p.id);
  if (!review||review.settledAt!==null) return new Set<string>();
  const pendingGrants=new Set(book.rows('proxyClaims',p.estate)
    .filter(c=>c.state==='pending').map(c=>c.grant));
  const held=new Set<string>();
  for (const grant of book.rows('proxyGrants',p.estate)) {
    if (!pendingGrants.has(grant.id)) continue;
    for (const unit of grant.units) held.add(unit);
  }
  return held;
}

export function pendingReviewUnits(book:Book,estate:string,month:string) {
  const held=new Set<string>();
  for (const p of book.rows('proposals',estate).filter(row=>row.effective<=month)) {
    for (const unit of unitsHeldByReview(book,p)) held.add(unit);
  }
  return held;
}

export function proposalView(book:Book,ctx:Action,proposal:string) {
  const p=scoped(book,'proposals',proposal,ctx.actor.estate);
  const self=p.electorate.find(r=>r.holder===ctx.actor.id);
  const privateAccount=ctx.actor.role==='resident';
  insist(!privateAccount||self,'vote-access','没有该议案的办理权限',403);
  const ownBallots=book.rows('ballots',p.estate).filter(b=>b.proposal===p.id&&b.holder===ctx.actor.id);
  const ownGrants=book.rows('proxyGrants',p.estate).filter(g=>g.proposal===p.id&&
    (g.holder===ctx.actor.id||g.grantee===ctx.actor.id));
  const review=book.rows('ballotReviews',p.estate).find(r=>r.proposal===p.id)??null;
  if (privateAccount) {
    return {
      id:p.id,subject:p.subject,phase:p.phase,starts:p.starts,closes:p.closes,effective:p.effective,
      homeRate:p.homeRate,shopRate:p.shopRate,eligible:self?.scope,
      ownVote:ownBallots.filter(b=>b.source==='self').sort((a,b)=>b.at-a.at)[0]?.choice??null,
      totals:null,
      myBallots:ownBallots.map(b=>({id:b.id,choice:b.choice,source:b.source,scope:b.scope,at:b.at,grant:b.grant})),
      myDelegations:ownGrants.map(g=>({id:g.id,units:g.units,grantee:g.grantee,holder:g.holder,
        starts:g.starts,ends:g.ends,revokedAt:g.revokedAt}))
    };
  }
  const totals=tally(book,p,true);
  return {
    id:p.id,subject:p.subject,phase:p.phase,starts:p.starts,closes:p.closes,effective:p.effective,
    homeRate:p.homeRate,shopRate:p.shopRate,eligible:undefined,
    ownVote:null,
    totals,
    review:review?{id:review.id,flipped:review.flipped,settledAt:review.settledAt,
      pending:book.rows('proxyClaims',p.estate).filter(c=>c.state==='pending').length,
      original:review.original,recomputed:review.recomputed}:null,
    grants:book.rows('proxyGrants',p.estate).filter(g=>g.proposal===p.id)
      .map(g=>({...g,claims:book.rows('proxyClaims',p.estate).filter(c=>c.grant===g.id).map(c=>c.id)}))
  };
}
