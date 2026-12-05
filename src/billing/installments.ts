import type {Book} from '../foundation/book.js';
import type {Action,Agreement,Invoice} from '../foundation/types.js';
import {id,instant,insist,list,money,prose,shape,sum} from '../foundation/values.js';
import {permit,scoped} from '../registry/holdings.js';
import {billFor} from './issuance.js';
import {ledgerFor} from './position.js';

function payments(raw:unknown) {
  const parts=list(raw,2,12,v=>{
    const d=shape(v,['by','amount']);
    return {by:instant(d.by,'付款日期'),amount:money(d.amount,'分期金额')};
  });
  insist(parts.every((p,i)=>i===0||p.by>parts[i-1].by),
    'installment-order','分期时间须从早到晚且不重复',400);
  return parts;
}

function latest(book:Book,invoice:Invoice,state:Agreement['state']) {
  return book.rows('agreements',invoice.estate).filter(v=>v.invoice===invoice.id&&v.state===state);
}

export function offerTerms(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'cashier');
  const d=shape(raw,['id','bill','portions','expires']);
  const invoice=billFor(book,ctx,d.bill);
  const current=ledgerFor(book,invoice);
  insist(current.open>0&&current.held.length===0,'installment-open','存在未决异议或没有尚欠款');
  insist(!latest(book,invoice,'active').length,'installment-active','此账单已有确认方案');
  insist(!latest(book,invoice,'offered').some(v=>v.expires>ctx.at),'installment-offered','此账单已有待确认方案');
  const expires=instant(d.expires,'待确认截止');
  const slices=payments(d.portions);
  insist(expires>ctx.at&&expires<=ctx.at+7*86400,'installment-expiry','候选有效期不得超过一周',400);
  insist(slices[0].by>expires&&slices.at(-1)!.by<=ctx.at+365*86400,'installment-window',
    '第一期须晚于确认截止，末期须在一年内',400);
  insist(sum(slices,v=>v.amount)===current.open,'installment-total','各期合计应等于当前实际欠款',400);
  const value:Agreement={
    id:id(d.id,'分期方案'),
    estate:invoice.estate,
    holder:invoice.holder,
    invoice:invoice.id,
    portions:slices,
    principal:current.open,
    startingNet:current.paid-current.refunded,
    proposedBy:ctx.actor.id,
    expires,state:'offered',confirmedAt:null,reason:null
  };
  return book.insert('agreements',value,invoice.estate);
}

export function acceptTerms(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'resident');
  const d=shape(raw,['id']);
  const row=scoped(book,'agreements',d.id,ctx.actor.estate);
  insist(row.holder===ctx.actor.id,'agreement-scope','仅该业主能确认',403);
  insist(row.state==='offered'&&row.expires>ctx.at,'installment-outdated','方案失效或已超时');
  const bill=book.get('invoices',row.invoice);
  const current=ledgerFor(book,bill);
  insist(current.open===row.principal&&current.paid-current.refunded===row.startingNet&&!current.held.length,
    'installment-changed','当前应收已有变化，须重新协商');
  return book.update('agreements',{...row,state:'active',confirmedAt:ctx.at});
}

export function closeTerms(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'cashier','resident');
  const d=shape(raw,['id','reason']);
  const row=scoped(book,'agreements',d.id,ctx.actor.estate);
  insist(ctx.actor.role!=='resident'||ctx.actor.id===row.holder,'agreement-scope','无法办理他人分期',403);
  insist(row.state==='offered','agreement-state','已确认分期须由主管另行关闭');
  const reason=prose(d.reason,'取消方案原因');
  return book.update('agreements',{...row,state:'annulled',reason});
}

export function endTerms(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'manager');
  const d=shape(raw,['id','reason']);
  const row=scoped(book,'agreements',d.id,ctx.actor.estate);
  insist(row.state==='active','agreement-state','当前没有在履行的分期');
  const bill=book.get('invoices',row.invoice);
  const position=ledgerFor(book,bill);
  insist(!position.open||position.held.length===0,
    'agreement-disputed','须先办理争议，或核实款项已经结清再结案');
  return book.update('agreements',{...row,state:'annulled',reason:prose(d.reason,'终结依据')});
}

export function schedule(book:Book,invoice:Invoice,at:number) {
  const p=ledgerFor(book,invoice);
  const row=latest(book,invoice,'active')[0]??null;
  if (!row) {
    return {agreement:null,rows:[],expected:invoice.dueAt<=at?p.payable:0,next:invoice.dueAt};
  }
  let paid=Math.max(0,p.paid-p.refunded-row.startingNet);
  let waived=Math.max(0,row.principal-paid-p.open);
  const applied=row.portions.map(r=>{
    const installmentPaid=Math.min(r.amount,paid);
    paid-=installmentPaid;
    return {...r,paid:installmentPaid,remaining:r.amount-installmentPaid,waived:0};
  });
  for (let i=applied.length-1;i>=0&&waived>0;i--) {
    const item=applied[i];
    const used=Math.min(item.remaining,waived);
    item.waived=used;
    item.remaining-=used;
    waived-=used;
  }
  let withheld=p.frozen;
  const items=applied.map(item=>{
    const block=Math.min(withheld,item.remaining);
    withheld-=block;
    return {...item,frozen:block,collectible:item.remaining-block};
  });
  return {
    agreement:row.id,
    rows:items,
    expected:sum(items.filter(r=>r.by<=at),v=>v.collectible),
    next:items.find(r=>r.remaining>0)?.by??null
  };
}

export function arrangements(book:Book,ctx:Action,bill:string) {
  const invoice=billFor(book,ctx,bill);
  const possible=book.rows('agreements',invoice.estate).filter(r=>r.invoice===invoice.id)
    .map(r=>({...r,available:r.state==='offered'&&r.expires>ctx.at}));
  return {invoice:invoice.id,plans:possible,current:schedule(book,invoice,ctx.at)};
}
