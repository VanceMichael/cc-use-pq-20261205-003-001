import type {Book} from '../foundation/book.js';
import type {Action,Inspection} from '../foundation/types.js';
import {insist,monthAt,nextMonth,sum} from '../foundation/values.js';
import {currentTenure,permit} from '../registry/holdings.js';
import {currentObservations} from './inspection.js';
import {planAt} from './plans.js';

function kindCount(book:Book,estate:string,month:string,kind:'home'|'shop') {
  return book.rows('units',estate).filter(u=>u.kind===kind&&u.enabled&&currentTenure(book,u,month)).length;
}

function aggregate(observed:Inspection[],expected:number,remediation:Map<string,string>) {
  const failed=observed.filter(x=>x.verdict==='deficient');
  const passed=observed.length-failed.length;
  const resolved=failed.filter(v=>remediation.get(v.id)==='closed').length;
  const still=failed.filter(v=>remediation.get(v.id)==='performed').length;
  return {
    expected,
    observed:observed.length,
    passed,
    deficient:failed.length,
    recovered:resolved,
    pendingReview:still,
    pendingWork:failed.length-resolved-still,
    notObserved:Math.max(0,expected-observed.length)
  };
}

export function serviceScorecard(book:Book,ctx:Action,from:string,through:string){
  permit(ctx.actor,'reviewer','manager','clerk');
  insist(from<=through&&through<=nextMonth(from,5)&&through<=monthAt(ctx.at),
    'scorecard-range','服务报告仅支持六个已发生月份',400);
  const estate=ctx.actor.estate;
  const rem=new Map(book.rows('followUps',estate).map(row=>[row.source,row.state]));
  const all=currentObservations(book,estate);
  const months=[];
  for (let of=from;of<=through;of=nextMonth(of)) {
    const plan=planAt(book,estate,of);
    const home=kindCount(book,estate,of,'home');
    const shop=kindCount(book,estate,of,'shop');
    const items=(plan?.items??[]).map(v=>{
      const count=v.zone==='public'?1:v.zone==='home'?home:shop;
      const observations=all.filter(o=>o.plan===plan?.id&&o.item===v.code&&o.month===of);
      return {code:v.code,zone:v.zone,frequency:v.frequency,units:count,
        ...aggregate(observations,v.frequency*count,rem)};
    });
    months.push({month:of,plan:plan?.id??null,items,
      notObserved:sum(items,row=>row.notObserved),
      unresolved:sum(items,row=>row.pendingWork+row.pendingReview)});
  }
  return {
    from,through,months,
    withoutPlan:months.filter(x=>x.plan===null).map(x=>x.month),
    unresolved:sum(months,x=>x.unresolved)
  };
}
