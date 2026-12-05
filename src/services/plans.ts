import type {Book} from '../foundation/book.js';
import type {Action,ServicePlan} from '../foundation/types.js';
import {distinct,externalId,id,insist,integer,list,month,monthAt,nextMonth,prose,select,shape} from '../foundation/values.js';
import {permit,scoped} from '../registry/holdings.js';

function promise(raw:unknown):ServicePlan['items'][number] {
  const d=shape(raw,['code','frequency','zone','description']);
  return {
    code:externalId(d.code,'服务项'),
    frequency:integer(d.frequency,1,31,'月度约定次数'),
    zone:select(d.zone,['public','home','shop'],'服务范围'),
    description:prose(d.description,'现场可核对内容',420)
  };
}

export function draftPlan(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'clerk','manager');
  const d=shape(raw,['id','title','starts','until','items']);
  const estate=book.get('estates',ctx.actor.estate);
  const starts=month(d.starts);
  const until=month(d.until);
  insist(starts>=monthAt(ctx.at)&&starts<until&&until<=nextMonth(starts,24),
    'service-window','服务计划须明确未来两年内的起止月份',400);
  const row:ServicePlan={
    id:externalId(d.id,'服务计划'),
    estate:estate.id,
    title:prose(d.title,'服务计划'),
    starts,until,
    items:distinct(list(d.items,1,40,promise),v=>v.code),
    by:ctx.actor.id,
    activatedAt:null,reviewer:null,closedAt:null
  };
  return book.insert('servicePlans',row,estate.id);
}

export function activatePlan(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'reviewer');
  const d=shape(raw,['id','basis']);
  const row=scoped(book,'servicePlans',d.id,ctx.actor.estate);
  insist(row.activatedAt===null&&row.closedAt===null,'service-state','只有未办的计划可确认');
  insist(monthAt(ctx.at)<=row.starts,'service-stale','已超过服务起点，须重新登记');
  const overlapping=book.rows('servicePlans',row.estate).some(r=>
    r.activatedAt!==null&&r.starts<row.until&&row.starts<r.until);
  insist(!overlapping,'service-overlap','已有同一期间的生效计划');
  const basis=prose(d.basis,'核定依据');
  return {plan:book.update('servicePlans',{...row,activatedAt:ctx.at,reviewer:ctx.actor.id}),basis};
}

export function discardPlan(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'manager');
  const d=shape(raw,['id','reason']);
  const row=scoped(book,'servicePlans',d.id,ctx.actor.estate);
  insist(row.activatedAt===null&&row.closedAt===null,'service-state','仅未生效计划可取消');
  const reason=prose(d.reason,'取消缘由');
  return {plan:book.update('servicePlans',{...row,closedAt:ctx.at}),reason};
}

export function planAt(book:Book,estate:string,forMonth:string) {
  return book.rows('servicePlans',estate).find(r=>
    r.activatedAt!==null&&r.starts<=forMonth&&forMonth<r.until)??null;
}

export function serviceDirectory(book:Book,ctx:Action,at:string) {
  const plan=planAt(book,ctx.actor.estate,at);
  if (ctx.actor.role==='resident') {
    return {
      month:at,
      mayRead:Boolean(plan),
      plan:plan?{id:plan.id,label:plan.title,starts:plan.starts,until:plan.until,items:plan.items}:null
    };
  }
  return {
    month:at,
    plan,
    candidates:book.rows('servicePlans',ctx.actor.estate).filter(r=>
      r.activatedAt===null&&r.closedAt===null).map(r=>({
        id:r.id,title:r.title,starts:r.starts,until:r.until,itemCount:r.items.length
      }))
  };
}
