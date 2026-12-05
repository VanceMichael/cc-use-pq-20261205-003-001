import type {Book} from '../foundation/book.js';
import type {Action,Statement} from '../foundation/types.js';
import {id,instant,insist,shape,sum} from '../foundation/values.js';
import {permit} from '../registry/holdings.js';
import {statementLine} from '../billing/position.js';

export function totals(book:Book,estate:string,from:number,before:number) {
  insist(from<before&&before-from<=31*86400,'statement-window','结账范围须非空且不超过 31 天',400);
  const receipts=book.rows('receipts',estate).filter(r=>r.at>=from&&r.at<before);
  const refunds=book.rows('refunds',estate).filter(r=>r.at>=from&&r.at<before);
  const credits=book.rows('credits',estate).filter(r=>r.at>=from&&r.at<before);
  const rows=book.rows('invoices',estate).filter(r=>r.issuedAt<before).map(r=>statementLine(book,r,before));
  const result={
    from,before,
    rows,
    payment:sum(receipts,r=>r.amount),
    refund:sum(refunds,r=>r.amount),
    credit:sum(credits,r=>r.amount)
  };
  return {
    ...result,
    netFlow:result.payment-result.refund,
    debt:sum(rows,r=>r.due),
    surplus:sum(rows,r=>r.surplus),
    frozen:sum(rows,r=>r.openHeld)
  };
}

export function closeBooks(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'manager');
  const d=shape(raw,['id','from','before']);
  const from=instant(d.from,'开始');
  const before=instant(d.before,'截止');
  insist(before<=ctx.at,'statement-future','不能封存尚未结束的窗口');
  const prior=book.rows('statements',ctx.actor.estate).sort((a,b)=>b.before-a.before)[0];
  insist(!prior||prior.before===from,'statement-sequence','下一段须衔接上次结账边界');
  const computed=totals(book,ctx.actor.estate,from,before);
  const row:Statement={
    id:id(d.id,'对账单'),estate:ctx.actor.estate,from,before,rows:computed.rows,
    payment:computed.payment,refund:computed.refund,credit:computed.credit,
    frozenAt:ctx.at,by:ctx.actor.id
  };
  return book.insert('statements',row,row.estate);
}

export function monthlyBoard(book:Book,estate:string,month:string,asOf:number) {
  const invoices=book.rows('invoices',estate).filter(row=>row.month===month && row.issuedAt<asOf);
  const entries=invoices.map(row=>{
    const ledger=statementLine(book,row,asOf);
    return {
      ...ledger,unit:row.unit,dueAt:row.dueAt,overdue:row.dueAt<asOf&&ledger.due>ledger.openHeld,
      tariff:row.lines[0].tariff
    };
  });
  return {
    estate,month,asOf,
    counts:{
      invoices:entries.length,
      overdue:entries.filter(row=>row.overdue).length,
      contested:entries.filter(row=>row.openHeld>0).length,
      clear:entries.filter(row=>!row.due&&!row.surplus).length
    },
    invoiced:sum(entries,r=>r.gross),
    credits:sum(entries,r=>r.credited),
    paid:sum(entries,r=>r.collected),
    refunded:sum(entries,r=>r.refunded),
    uncollected:sum(entries,r=>r.due),
    subjectToReview:sum(entries,r=>r.openHeld),
    excess:sum(entries,r=>r.surplus),
    entries
  };
}
