import type {Book} from '../foundation/book.js';
import type {Action,Allocation,PayMethod,Receipt,Refund} from '../foundation/types.js';
import {distinct,id,insist,list,money,select,shape,sum} from '../foundation/values.js';
import {permit,scoped} from '../registry/holdings.js';
import {ledgerFor} from '../billing/position.js';

export const channels:readonly PayMethod[]=['card','transfer','cash'];

function allocation(raw:unknown):Allocation {
  const d=shape(raw,['bill','amount']);
  return {invoice:id(d.bill,'账单'),amount:money(d.amount,'入账额')};
}

export function payment(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'cashier');
  const d=shape(raw,['id','holder','channel','reference','total','allocations']);
  const holder=id(d.holder,'缴款业主');
  const allocations=distinct(list(d.allocations,1,30,allocation),row=>row.invoice);
  const total=money(d.total,'实收总额');
  insist(sum(allocations,v=>v.amount)===total,'allocation','分配数之和应等于实际收款',400);
  for (const line of allocations) {
    const invoice=scoped(book,'invoices',line.invoice,ctx.actor.estate);
    insist(invoice.holder===holder,'allocation-owner','该账单不属于缴款人');
    const ledger=ledgerFor(book,invoice);
    insist(line.amount<=ledger.payable,'payment-limit','超过当前可收金额：'+invoice.id);
  }
  const channel=select(d.channel,channels,'收款渠道');
  const reference=id(d.reference,'渠道凭单');
  insist(!book.rows('receipts',ctx.actor.estate).some(r=>r.channel===channel&&r.reference===reference),
    'payment-duplicate','这一渠道凭单已登记');
  const row:Receipt={id:id(d.id,'收款'),estate:ctx.actor.estate,holder,channel,reference,amount:total,
    allocations,at:ctx.at,by:ctx.actor.id};
  return book.insert('receipts',row,row.estate);
}

export function returnMoney(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'cashier');
  const d=shape(raw,['id','receipt','bill','amount','reference']);
  const receipt=scoped(book,'receipts',d.receipt,ctx.actor.estate);
  const invoice=scoped(book,'invoices',d.bill,ctx.actor.estate);
  const source=receipt.allocations.find(v=>v.invoice===invoice.id);
  insist(source&&receipt.holder===invoice.holder,'refund-source','这一收款没有分配给该账单');
  const amount=money(d.amount,'实退额');
  const ledger=ledgerFor(book,invoice);
  const used=sum(ledger.refunds.filter(v=>v.receipt===receipt.id),r=>r.amount);
  insist(amount<=ledger.surplus&&used+amount<=source.amount,'refund-limit','超过当前可退额或原凭单余额');
  const reference=id(d.reference,'实际退款凭单');
  const prior=book.rows('refunds',receipt.estate);
  insist(!prior.some(r=>r.reference===reference&&book.get('receipts',r.receipt).channel===receipt.channel),
    'refund-duplicate','退款凭单已登记');
  const row:Refund={id:id(d.id,'退款'),estate:receipt.estate,receipt:receipt.id,invoice:invoice.id,holder:invoice.holder,
    amount,reference,at:ctx.at,by:ctx.actor.id};
  book.insert('refunds',row,row.estate);
  return {refund:row,remaining:ledger.surplus-amount,receiptRemaining:source.amount-used-amount};
}

export function creditRoom(book:Book,ctx:Action,bill:string) {
  permit(ctx.actor,'cashier','reviewer','manager');
  const invoice=scoped(book,'invoices',bill,ctx.actor.estate);
  const ledger=ledgerFor(book,invoice);
  return {
    bill,
    credit:ledger.credited,
    excess:ledger.surplus,
    refunds:ledger.refunds.map(r=>({id:r.id,amount:r.amount,receipt:r.receipt,at:r.at})),
    sources:ledger.receipts.map(r=>{
      const portion=r.allocations.find(a=>a.invoice===bill)?.amount??0;
      const returned=sum(ledger.refunds.filter(f=>f.receipt===r.id),f=>f.amount);
      return {
        id:r.id,
        channel:r.channel,
        portion,
        returned,
        remaining:Math.min(ledger.surplus,portion-returned)
      };
    })
  };
}

export function receiptDetail(book:Book,ctx:Action,value:string) {
  const receipt=scoped(book,'receipts',value,ctx.actor.estate);
  insist(ctx.actor.role==='cashier'||ctx.actor.role==='manager'||ctx.actor.id===receipt.holder,
    'receipt-scope','无权查看这一收款凭单',403);
  const refunds=book.rows('refunds',receipt.estate).filter(x=>x.receipt===receipt.id);
  const items=receipt.allocations.map(row=>{
    const invoice=book.get('invoices',row.invoice);
    const sumRefund=sum(refunds.filter(x=>x.invoice===row.invoice),x=>x.amount);
    return {invoice:row.invoice,unit:invoice.unit,month:invoice.month,amount:row.amount,returned:sumRefund};
  });
  return {
    id:receipt.id,
    at:receipt.at,
    amount:receipt.amount,
    channel:receipt.channel,
    reference:receipt.reference,
    totalReturned:sum(refunds,r=>r.amount),
    items
  };
}
