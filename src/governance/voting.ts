import type {Book} from '../foundation/book.js';
import type {Action,Ballot,Proposal,Tariff} from '../foundation/types.js';
import {externalId,id,instant,insist,integer,month,monthAt,prose,select,shape,sum} from '../foundation/values.js';
import {electorate,permit,scoped} from '../registry/holdings.js';
import {announceTariff} from './notices.js';

export function tariffFor(book:Book,estate:string,of:string) {
  const row=book.rows('tariffs',estate).filter(t=>t.after<=of)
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

export function cast(book:Book,ctx:Action,raw:unknown) {
  const d=shape(raw,['proposal','choice'],['voter','evidence']);
  const p=scoped(book,'proposals',d.proposal,ctx.actor.estate);
  insist(p.phase==='open'&&ctx.at>=p.starts&&ctx.at<p.closes,'vote-closed','当前不接受选票');
  const isResident=ctx.actor.role==='resident';
  if (!isResident) permit(ctx.actor,'clerk');
  insist(!isResident||d.voter===undefined&&d.evidence===undefined,'vote-self','业主只能办理本人选票',403);
  const voter=isResident?ctx.actor.id:id(d.voter,'选票所有人');
  insist(p.electorate.some(v=>v.holder===voter),'not-elector','冻结名录中没有这位业主',403);
  const record=book.rows('ballots',p.estate).find(v=>v.proposal===p.id&&v.voter===voter);
  const proof=isResident?null:prose(d.evidence,'纸质票证');
  const value:Ballot={
    id:record?.id??p.id+'-'+voter,
    proposal:p.id,
    voter,
    choice:select(d.choice,['approve','reject','abstain'],'选票'),
    at:ctx.at,
    count:(record?.count??0)+1,
    evidence:proof
  };
  // Use length-prefixed keys as IDs can contain the dash separator.
  value.id=p.id.length+'-'+p.id+'-'+voter;
  const old=record?.choice??null;
  if (record) book.update('ballots',value);
  else book.insert('ballots',value,p.estate);
  return {ballot:value,old};
}

const reaches=(part:number,whole:number,bps:number)=>whole>0&&part*10000>=whole*bps;

export function tally(book:Book,p:Proposal) {
  const ballots=new Map(book.rows('ballots',p.estate).filter(b=>b.proposal===p.id).map(v=>[v.voter,v]));
  const all=p.electorate;
  const attended=all.filter(v=>ballots.has(v.holder));
  const approves=attended.filter(v=>ballots.get(v.holder)?.choice==='approve');
  const totalArea=sum(all,v=>v.area);
  const attendedArea=sum(attended,v=>v.area);
  const approvedArea=sum(approves,v=>v.area);
  const quorum=reaches(attended.length,all.length,p.quorumBps)&&reaches(attendedArea,totalArea,p.quorumBps);
  const approval=reaches(approves.length,attended.length,p.approvalBps)&&
    reaches(approvedArea,attendedArea,p.approvalBps);
  return {electors:all.length,totalArea,attended:attended.length,attendedArea,approves:approves.length,approvedArea,
    rejects:attended.filter(v=>ballots.get(v.holder)?.choice==='reject').length,
    abstains:attended.filter(v=>ballots.get(v.holder)?.choice==='abstain').length,
    quorum,approval,confirmed:quorum&&approval};
}

export function closeVote(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'reviewer');
  const d=shape(raw,['id','finding']);
  const p=scoped(book,'proposals',d.id,ctx.actor.estate);
  insist(p.phase==='open'&&ctx.at>=p.closes,'vote-incomplete','尚未到独立复点时点');
  insist(p.by!==ctx.actor.id,'vote-reviewer','须由独立岗位确认',403);
  const finding=prose(d.finding,'依据');
  const totals=tally(book,p);
  let tariff:Tariff|null=null;
  if (totals.confirmed) {
    const newest=book.rows('tariffs',p.estate).sort((a,b)=>b.after.localeCompare(a.after))[0];
    insist(newest?.id===p.baseTariff&&newest.after<p.effective,'tariff-changed','上一费率已变更，须重新确认');
    insist(monthAt(ctx.at)<p.effective&&!book.rows('billingRuns',p.estate).some(r=>r.month>=p.effective),
      'vote-stale','预定生效月份已开始，须重新提案');
    tariff={id:p.id+'-rate',estate:p.estate,after:p.effective,proposal:p.id,homeRate:p.homeRate,shopRate:p.shopRate,announcedAt:ctx.at};
    book.insert('tariffs',tariff,p.estate);
    announceTariff(book,tariff,p.electorate);
  }
  const proposal=book.update('proposals',{...p,phase:tariff?'confirmed':'rejected',completedAt:ctx.at,confirmedBy:ctx.actor.id});
  return {proposal,tariff,totals,finding};
}

export function withdrawVote(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'manager');
  const d=shape(raw,['id','reason']);
  const p=scoped(book,'proposals',d.id,ctx.actor.estate);
  insist(p.phase==='open','vote-state','只可撤回尚未确认的议案');
  const reason=prose(d.reason,'撤回缘由');
  return {proposal:book.update('proposals',{...p,phase:'withdrawn',completedAt:ctx.at}),reason};
}

export function proposalView(book:Book,ctx:Action,proposal:string) {
  const p=scoped(book,'proposals',proposal,ctx.actor.estate);
  const self=p.electorate.find(r=>r.holder===ctx.actor.id);
  const privateAccount=ctx.actor.role==='resident';
  insist(!privateAccount||self,'vote-access','没有该议案的办理权限',403);
  const ballot=privateAccount ? book.rows('ballots',p.estate).find(b=>b.proposal===p.id&&b.voter===ctx.actor.id) : null;
  return {
    id:p.id,
    subject:p.subject,
    phase:p.phase,
    starts:p.starts,
    closes:p.closes,
    effective:p.effective,
    homeRate:p.homeRate,
    shopRate:p.shopRate,
    eligible:privateAccount?self?.scope:undefined,
    ownVote:ballot?.choice??null,
    totals:p.phase==='open'&&privateAccount?null:tally(book,p)
  };
}
