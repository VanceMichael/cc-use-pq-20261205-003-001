import type {Book} from '../foundation/book.js';
import type {Action,FollowUp,Inspection,IssueLink,Person} from '../foundation/types.js';
import {id,instant,insist,monthAt,prose,select,shape} from '../foundation/values.js';
import {currentTenure,permit,scoped} from '../registry/holdings.js';
import {issueFor} from '../cases/objections.js';
import {planAt} from './plans.js';

export function currentObservations(book:Book,estate:string) {
  const all=book.rows('inspections',estate);
  const replaced=new Set(all.flatMap(x=>x.supersedes?[x.supersedes]:[]));
  return all.filter(x=>!replaced.has(x.id));
}

export function observe(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'clerk','reviewer');
  const d=shape(raw,['id','item','occurred','observation','verdict'],['unit','previous']);
  const occurred=instant(d.occurred,'现场时间');
  insist(occurred<=ctx.at&&ctx.at-occurred<=90*86400,'observation-time','须为近九十日内的实际观察',400);
  const of=monthAt(occurred);
  const plan=planAt(book,ctx.actor.estate,of);
  insist(plan&&plan.activatedAt!==null&&plan.activatedAt<=occurred,'service-plan','观察时没有对应生效服务计划');
  const item=plan.items.find(r=>r.code===d.item);
  insist(item,'service-item','计划中没有该项服务',400);
  const unit=d.unit===undefined?null:scoped(book,'units',d.unit,ctx.actor.estate);
  insist(item.zone==='public'?unit===null:unit?.kind===item.zone,
    'inspection-scope','这项观察的房屋类型与计划不同',400);
  const active=currentObservations(book,ctx.actor.estate).filter(r=>r.plan===plan.id&&r.item===item.code&&r.unit===(unit?.id??null));
  const previous=d.previous===undefined?null:active.find(r=>r.id===d.previous);
  if (d.previous!==undefined) {
    insist(previous?.occurred===occurred,'inspection-previous','更正须引用仍有效的同次观察');
    insist(!book.rows('followUps',ctx.actor.estate).some(f=>f.source===previous.id),
      'followup-exists','已有处置单时保留原观察，在处置单中办理');
  } else {
    insist(!active.some(r=>r.occurred===occurred),'observation-repeat','同次现场观察已登记');
  }
  const row:Inspection={
    id:id(d.id,'检查编号'),estate:ctx.actor.estate,plan:plan.id,item:item.code,month:of,
    unit:unit?.id??null,occurred,reporter:ctx.actor.id,
    observation:prose(d.observation,'现场观察',500),
    verdict:select(d.verdict,['passed','deficient'],'实际结果'),
    supersedes:previous?.id??null,at:ctx.at
  };
  return book.insert('inspections',row,row.estate);
}

export function assign(book:Book,ctx:Action,raw:unknown,people:ReadonlyMap<string,Person>) {
  permit(ctx.actor,'manager');
  const d=shape(raw,['id','inspection','handler','due']);
  const source=scoped(book,'inspections',d.inspection,ctx.actor.estate);
  insist(source.verdict==='deficient'&&currentObservations(book,source.estate).some(v=>v.id===source.id),
    'followup-source','处置须引用尚有效的缺损观察');
  insist(!book.rows('followUps',source.estate).some(r=>r.source===source.id),'followup-repeat','该次检查已有处置');
  const due=instant(d.due,'预计完成');
  insist(due>ctx.at&&due-ctx.at<=30*86400,'followup-due','办理期限须在未来三十日内',400);
  const person=people.get(id(d.handler,'承办人'));
  insist(person?.role==='clerk'&&person.estate===source.estate,'followup-handler','承办人应属于本小区服务台',400);
  const row:FollowUp={id:id(d.id,'处置记录'),estate:source.estate,source:source.id,handledBy:person.id,
    due,state:'open',action:null,reportedAt:null,reviewedBy:null,checkedAt:null,conclusion:null};
  return book.insert('followUps',row,source.estate);
}

export function performFollowUp(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'clerk');
  const d=shape(raw,['id','action']);
  const row=scoped(book,'followUps',d.id,ctx.actor.estate);
  insist(row.handledBy===ctx.actor.id,'followup-owner','由实际承办人回报',403);
  insist(row.state==='open'||row.state==='reopened','followup-state','当前不接收处置回报');
  return book.update('followUps',{...row,state:'performed',action:prose(d.action,'实际处置',600),
    reportedAt:ctx.at,reviewedBy:null,checkedAt:null,conclusion:null});
}

export function reviewFollowUp(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'reviewer');
  const d=shape(raw,['id','outcome','basis']);
  const row=scoped(book,'followUps',d.id,ctx.actor.estate);
  insist(row.state==='performed','followup-state','只可复查实际完成的处置');
  return book.update('followUps',{...row,state:select(d.outcome,['closed','reopened'],'复查结论'),
    reviewedBy:ctx.actor.id,checkedAt:ctx.at,conclusion:prose(d.basis,'复查依据',600)});
}

export function linkObservation(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'resident','clerk','reviewer');
  const d=shape(raw,['id','issue','observation']);
  const issue=issueFor(book,ctx,d.issue);
  const record=scoped(book,'inspections',d.observation,ctx.actor.estate);
  const invoice=book.get('invoices',issue.invoice);
  insist(issue.state==='open','case-closed','案件已经办结');
  insist(record.month===invoice.month&&(record.unit===null||record.unit===invoice.unit),
    'inspection-link','这次观察不属于被异议账单的服务范围');
  insist(!book.rows('issueLinks',issue.estate).some(r=>r.issue===issue.id&&r.inspection===record.id),
    'inspection-linked','异议已有该项现场证据');
  const item:IssueLink={id:id(d.id,'材料编号'),estate:issue.estate,issue:issue.id,inspection:record.id,
    person:ctx.actor.id,at:ctx.at};
  return book.insert('issueLinks',item,item.estate);
}

export function visibleObservations(book:Book,ctx:Action,of:string) {
  const estate=ctx.actor.estate;
  const resident=ctx.actor.role==='resident';
  const scopedUnits=new Set(resident?book.rows('units',estate).filter(u=>
    currentTenure(book,u,of)?.holder===ctx.actor.id).map(u=>u.id):[]);
  const inspections=currentObservations(book,estate).filter(r=>
    r.month===of&&(!resident||r.unit===null||scopedUnits.has(r.unit)));
  const followUp=book.rows('followUps',estate);
  return inspections.sort((a,b)=>a.occurred-b.occurred||a.id.localeCompare(b.id)).map(r=>{
    const current=followUp.find(f=>f.source===r.id);
    return {id:r.id,unit:r.unit,item:r.item,occurred:r.occurred,observation:r.observation,verdict:r.verdict,
      followUp:current?{id:current.id,due:current.due,state:current.state,checkedAt:current.checkedAt}:null};
  });
}

export function dueFollowUp(book:Book,ctx:Action,through:number) {
  permit(ctx.actor,'reviewer','manager','clerk');
  insist(through>=ctx.at&&through-ctx.at<=30*86400,'followup-window','查看当下至未来三十日的办理期限',400);
  const rows=book.rows('followUps',ctx.actor.estate).filter(r=>r.state!=='closed'&&r.due<=through)
    .map(r=>{
      const source=book.get('inspections',r.source);
      return {...r,item:source.item,unit:source.unit,observedAt:source.occurred,
        needsReview:r.state==='performed',late:r.due<ctx.at};
    }).sort((a,b)=>a.due-b.due||a.id.localeCompare(b.id));
  return {through,rows,late:rows.filter(r=>r.late).length,review:rows.filter(r=>r.needsReview).length};
}
