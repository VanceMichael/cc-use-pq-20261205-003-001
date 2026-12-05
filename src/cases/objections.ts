import type {Book} from '../foundation/book.js';
import type {Action,CaseNote,Credit,Issue} from '../foundation/types.js';
import {id,insist,integer,money,prose,select,shape} from '../foundation/values.js';
import {permit,scoped} from '../registry/holdings.js';
import {billFor} from '../billing/issuance.js';
import {ledgerFor} from '../billing/position.js';

export function openIssue(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'resident','clerk');
  const d=shape(raw,['id','bill','amount','reason']);
  const invoice=billFor(book,ctx,d.bill);
  const amount=money(d.amount,'争议金额');
  const account=ledgerFor(book,invoice);
  insist(amount<=invoice.amount-account.credited,'dispute-size','争议金额超过未调整账额',400);
  insist(account.held.length===0,'case-open','该账单有未办结异议');
  const row:Issue={
    id:id(d.id,'异议'),estate:invoice.estate,unit:invoice.unit,invoice:invoice.id,holder:invoice.holder,by:ctx.actor.id,
    reason:prose(d.reason,'异议原因',430),filedAt:ctx.at,requested:amount,held:Math.min(amount,account.open),
    state:'open',decidedAt:null,decisionBy:null,adjustment:0,finding:null
  };
  return book.insert('issues',row,invoice.estate);
}

export function issueFor(book:Book,ctx:Action,value:unknown) {
  const row=scoped(book,'issues',value,ctx.actor.estate);
  insist(ctx.actor.role!=='resident'||row.holder===ctx.actor.id,'issue-scope','不能查看他人的异议',403);
  return row;
}

export function addNote(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'resident','clerk','reviewer');
  const d=shape(raw,['id','issue','class','content']);
  const row=issueFor(book,ctx,d.issue);
  insist(row.state==='open','case-closed','案件已经办结');
  const note:CaseNote={
    id:id(d.id,'材料记录'),estate:row.estate,issue:row.id,at:ctx.at,by:ctx.actor.id,
    classification:select(d.class,['communication','evidence'],'材料类型'),
    content:prose(d.content,'补充内容',600)
  };
  return book.insert('notes',note,row.estate);
}

export function conclude(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'reviewer');
  const d=shape(raw,['issue','decision','amount','finding']);
  const issue=issueFor(book,ctx,d.issue);
  insist(issue.state==='open','case-closed','案件已经办结');
  insist(issue.by!==ctx.actor.id,'case-reviewer','经手人不能复核自己的记录',403);
  const status=select(d.decision,['affirmed','adjusted'],'处置结论');
  const adjustment=integer(d.amount,0,issue.requested,'确认调减');
  insist((status==='adjusted')===(adjustment>0),'case-result','处理结论与调减额不一致',400);
  const finding=prose(d.finding,'处置依据',600);
  const invoice=book.get('invoices',issue.invoice);
  const account=ledgerFor(book,invoice);
  insist(adjustment<=invoice.amount-account.credited,'credit-amount','累计调减不能超过原账单');
  let credit:Credit|null=null;
  if (adjustment) {
    credit=book.insert('credits',{id:issue.id,estate:issue.estate,issue:issue.id,invoice:invoice.id,
      amount:adjustment,at:ctx.at,by:ctx.actor.id},issue.estate);
  }
  const closed=book.update('issues',{...issue,state:status,decidedAt:ctx.at,decisionBy:ctx.actor.id,adjustment,finding});
  const current=ledgerFor(book,invoice);
  return {issue:closed,credit,payable:current.payable,refundable:current.surplus};
}

export function cancelCase(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'resident','clerk');
  const d=shape(raw,['issue','reason']);
  const row=issueFor(book,ctx,d.issue);
  insist(row.state==='open','case-closed','案件已经办结');
  insist(ctx.actor.id===row.holder||ctx.actor.id===row.by,'case-owner','由该业主或原受理人撤回',403);
  return book.update('issues',{...row,state:'withdrawn',decidedAt:ctx.at,decisionBy:ctx.actor.id,
    finding:prose(d.reason,'撤回原因')});
}

export function caseDetail(book:Book,ctx:Action,value:string) {
  const row=issueFor(book,ctx,value);
  const notes=book.rows('notes',row.estate).filter(n=>n.issue===row.id)
    .sort((a,b)=>a.at-b.at||a.id.localeCompare(b.id));
  return {
    issue:row,
    notes:notes.map(n=>({...n,by:ctx.actor.role==='resident'&&n.by!==ctx.actor.id?'服务台':n.by})),
    openFor:Math.max(0,(row.decidedAt??ctx.at)-row.filedAt)
  };
}

export function triage(book:Book,ctx:Action,through:number) {
  permit(ctx.actor,'reviewer','clerk','manager');
  insist(through>=ctx.at&&through-ctx.at<=31*86400,'case-window','分办范围须在一月内',400);
  const cases=book.rows('issues',ctx.actor.estate).filter(i=>i.state==='open');
  const notes=book.rows('notes',ctx.actor.estate);
  const items=cases.map(i=>{
    const bill=book.get('invoices',i.invoice);
    const ledger=ledgerFor(book,bill);
    return {
      id:i.id,invoice:i.invoice,unit:i.unit,holder:i.holder,
      at:i.filedAt,age:ctx.at-i.filedAt,dueAt:bill.dueAt,
      dueSoon:bill.dueAt<=through,
      evidence:notes.filter(n=>n.issue===i.id&&n.classification==='evidence').length,
      frozen:ledger.frozen,payable:ledger.payable
    };
  }).sort((a,b)=>a.dueAt-b.dueAt||a.at-b.at||a.id.localeCompare(b.id));
  return {items,frozen:items.reduce((n,i)=>n+i.frozen,0),dueSoon:items.filter(i=>i.dueSoon).length};
}
