import type {Book} from '../foundation/book.js';
import type {Action,Reminder} from '../foundation/types.js';
import {distinct,externalId,id,insist,list,prose,shape,sum} from '../foundation/values.js';
import {permit,scoped} from '../registry/holdings.js';
import {billFor} from '../billing/issuance.js';
import {schedule} from '../billing/installments.js';

export function queueReminder(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'clerk','cashier');
  const d=shape(raw,['id','bills']);
  const batch=externalId(d.id,'提醒批号');
  const ids=distinct(list(d.bills,1,60,v=>id(v,'账单')),v=>v);
  const past=book.rows('reminders',ctx.actor.estate);
  const rows:Reminder[]=ids.map(value=>{
    const bill=billFor(book,ctx,value);
    const now=schedule(book,bill,ctx.at);
    insist(now.expected>0,'reminder-not-due','该账单当下没有可提醒的到期款');
    insist(!past.some(r=>r.bill===bill.id&&r.state==='available'),'reminder-pending','原提醒尚未处理');
    return {
      id:batch.length+'-'+batch+'-'+(ids.indexOf(value)+1),
      estate:bill.estate,
      holder:bill.holder,
      bill:bill.id,
      asOf:ctx.at,
      due:now.expected,
      installment:now.agreement,
      state:'available',
      readAt:null,
      withdrawnAt:null,
      reason:null
    };
  });
  return {items:rows.map(row=>book.insert('reminders',row,row.estate)),amount:sum(rows,v=>v.due)};
}

export function readReminder(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'resident');
  const d=shape(raw,['id']);
  const row=scoped(book,'reminders',d.id,ctx.actor.estate);
  insist(row.holder===ctx.actor.id,'reminder-scope','这条提醒不属于本账号',403);
  insist(row.state!=='withdrawn','reminder-withdrawn','这条提醒曾被撤回');
  if (row.state==='read') return row;
  const bill=book.get('invoices',row.bill);
  const current=schedule(book,bill,ctx.at);
  insist(current.expected===row.due&&current.agreement===row.installment,'reminder-outdated','请核对当前账单，旧提醒已经变化');
  return book.update('reminders',{...row,state:'read',readAt:ctx.at});
}

export function withdrawReminder(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'clerk','manager','cashier');
  const d=shape(raw,['id','reason']);
  const row=scoped(book,'reminders',d.id,ctx.actor.estate);
  insist(row.state==='available','reminder-state','仅未读且未撤回的提醒可撤回');
  return book.update('reminders',{...row,state:'withdrawn',withdrawnAt:ctx.at,reason:prose(d.reason,'撤回依据')});
}

export function mailbox(book:Book,ctx:Action) {
  permit(ctx.actor,'resident');
  const rows=book.rows('reminders',ctx.actor.estate).filter(r=>r.holder===ctx.actor.id);
  const entries=rows.map(r=>{
    const current=schedule(book,book.get('invoices',r.bill),ctx.at);
    return {id:r.id,bill:r.bill,recorded:r.due,valid:r.state!=='withdrawn'&&current.expected===r.due&&
      current.agreement===r.installment,payableNow:current.expected,asOf:r.asOf,readAt:r.readAt,state:r.state};
  }).sort((a,b)=>b.asOf-a.asOf||a.id.localeCompare(b.id));
  return {items:entries,pending:entries.filter(r=>r.valid&&r.state==='available').length};
}

export function reminderDesk(book:Book,ctx:Action) {
  permit(ctx.actor,'manager','reviewer','clerk','cashier');
  const items=book.rows('reminders',ctx.actor.estate).map(r=>{
    const invoice=book.get('invoices',r.bill);
    const current=schedule(book,invoice,ctx.at);
    return {
      id:r.id,issued:r.asOf,invoice:r.bill,month:invoice.month,holder:r.holder,
      dueAtPublication:r.due,dueNow:current.expected,
      stale:r.state==='available'&&(current.expected!==r.due||current.agreement!==r.installment),
      state:r.state
    };
  }).sort((a,b)=>b.issued-a.issued||a.id.localeCompare(b.id));
  return {
    items,
    queued:items.filter(r=>r.state==='available'&&!r.stale).length,
    toWithdraw:items.filter(r=>r.stale).map(r=>r.id),
    viewed:items.filter(r=>r.state==='read').length
  };
}
