import type {Book} from '../foundation/book.js';
import type {Invoice,StatementEntry} from '../foundation/types.js';
import {sum} from '../foundation/values.js';

export function ledgerFor(book:Book,invoice:Invoice,before=Number.MAX_SAFE_INTEGER) {
  const estate=invoice.estate;
  const receipts=book.rows('receipts',estate).filter(r=>r.at<before&&r.allocations.some(a=>a.invoice===invoice.id));
  const credits=book.rows('credits',estate).filter(r=>r.at<before&&r.invoice===invoice.id);
  const refunds=book.rows('refunds',estate).filter(r=>r.at<before&&r.invoice===invoice.id);
  const held=book.rows('issues',estate).filter(r=>
    r.invoice===invoice.id&&r.filedAt<before&&(r.decidedAt===null||r.decidedAt>=before));
  const paid=sum(receipts,p=>sum(p.allocations.filter(a=>a.invoice===invoice.id),a=>a.amount));
  const credited=sum(credits,c=>c.amount);
  const refunded=sum(refunds,r=>r.amount);
  const price=invoice.amount-credited;
  const net=paid-refunded;
  const open=Math.max(0,price-net);
  const frozen=Math.min(open,sum(held,r=>r.held));
  return {
    original:invoice.amount,
    credited,
    paid,
    refunded,
    open,
    frozen,
    payable:open-frozen,
    surplus:Math.max(0,net-price),
    held,
    receipts,credits,refunds
  };
}

export function statementLine(book:Book,invoice:Invoice,before:number):StatementEntry {
  const line=ledgerFor(book,invoice,before);
  return {
    bill:invoice.id,holder:invoice.holder,gross:line.original,collected:line.paid,
    credited:line.credited,refunded:line.refunded,due:line.open,
    surplus:line.surplus,openHeld:line.frozen
  };
}

export function residentBill(book:Book,invoice:Invoice,at:number) {
  const account=ledgerFor(book,invoice);
  return {
    ...invoice,
    accounting:{
      credited:account.credited,
      paid:account.paid,
      refunded:account.refunded,
      open:account.open,
      frozen:account.frozen,
      payable:account.payable,
      surplus:account.surplus
    },
    pastDue:invoice.dueAt<=at&&account.payable>0,
    receipts:account.receipts.map(r=>({
      receipt:r.id,
      channel:r.channel,
      amount:r.allocations.find(a=>a.invoice===invoice.id)?.amount??0,
      at:r.at
    })),
    credits:account.credits.map(r=>({id:r.id,issue:r.issue,amount:r.amount,at:r.at})),
    refunds:account.refunds.map(r=>({id:r.id,receipt:r.receipt,amount:r.amount,at:r.at})),
    holds:account.held.map(r=>({id:r.id,amount:r.held,filedAt:r.filedAt}))
  };
}
