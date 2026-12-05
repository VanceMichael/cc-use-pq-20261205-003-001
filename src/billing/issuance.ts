import type {Book} from '../foundation/book.js';
import type {Action,BillingRun,Invoice,Unit} from '../foundation/types.js';
import {cents,externalId,instant,insist,month,monthAt,nextMonth,shape,sum} from '../foundation/values.js';
import {currentTenure,permit,scoped} from '../registry/holdings.js';
import {tariffFor} from '../governance/voting.js';

export function calculate(book:Book,unit:Unit,of:string) {
  const estate=book.get('estates',unit.estate);
  const schedule=tariffFor(book,estate.id,of);
  const recorded=currentTenure(book,unit,of);
  insist(recorded,'missing-title','本期缺少房屋权属：'+unit.alias);
  const rate=unit.kind==='shop'?schedule.shopRate:schedule.homeRate;
  const amount=cents(unit.area,rate);
  const [year,monthNumber]=of.split('-').map(Number);
  const dueAt=Date.UTC(year,monthNumber-1,estate.collectionDay+1)/1000-28800;
  return {tariff:schedule.id,unit:unit.id,month:of,holder:recorded.holder,tenure:recorded.id,
    category:'service' as const,area:unit.area,rate,amount,dueAt};
}

export function previewInvoices(book:Book,estate:string,of:string) {
  const settings=book.get('estates',estate);
  insist(of>=settings.firstMonth,'billing-start','早于首个账期',400);
  const units=book.rows('units',estate).filter(unit=>unit.enabled);
  const missing=units.filter(v=>!currentTenure(book,v,of)).map(v=>v.id);
  const figures=units.filter(v=>!missing.includes(v.id)).map(v=>calculate(book,v,of));
  const tariff=tariffFor(book,estate,of);
  const outstanding=book.rows('proposals',estate).filter(row=>row.phase==='open'&&row.effective<=of);
  return {
    month:of,tariff:tariff.id,projected:figures.length,missing,figures,
    total:sum(figures,v=>v.amount),
    awaitingDecision:outstanding.map(p=>p.id),
    issued:book.rows('billingRuns',estate).some(r=>r.month===of)
  };
}

export function issue(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'cashier','manager');
  const d=shape(raw,['id','month','tariff']);
  const estate=book.get('estates',ctx.actor.estate);
  const identifier=externalId(d.id,'开账批号');
  const of=month(d.month);
  insist(of<=monthAt(ctx.at),'forecast','未来月份只能预览');
  const last=book.rows('billingRuns',estate.id).sort((a,b)=>b.month.localeCompare(a.month))[0];
  const expected=last?nextMonth(last.month):estate.firstMonth;
  insist(expected===of,'billing-sequence','下一期开账月份为 '+expected);
  const preview=previewInvoices(book,estate.id,of);
  insist(preview.tariff===d.tariff,'billing-tariff','费率已变更，须刷新计价预览');
  insist(!preview.awaitingDecision.length,'billing-decision','须先办完影响本期的表决');
  insist(!preview.missing.length&&preview.figures.length>0,'billing-roster','有应收费房屋的计费归属不明确');
  const invoices=preview.figures.map(v=>{
    const bill:Invoice={
      id:identifier.length+'-'+identifier+'-'+v.unit,
      batch:identifier,estate:estate.id,unit:v.unit,month:of,tenure:v.tenure,holder:v.holder,
      amount:v.amount,issuedAt:ctx.at,dueAt:instant(v.dueAt,'账单到期'),
      lines:[{id:'service',category:v.category,area:v.area,rate:v.rate,tariff:v.tariff,amount:v.amount}]
    };
    return book.insert('invoices',bill,estate.id);
  });
  const run:BillingRun={id:identifier,estate:estate.id,month:of,invoices:invoices.map(v=>v.id),tariff:preview.tariff,
    amount:preview.total,at:ctx.at};
  return {run:book.insert('billingRuns',run,estate.id),invoices};
}

export function billFor(book:Book,ctx:Action,bill:unknown) {
  const row=scoped(book,'invoices',bill,ctx.actor.estate);
  insist(ctx.actor.role!=='resident'||row.holder===ctx.actor.id,'invoice-scope','只能查看自己的账单',403);
  return row;
}

export function billingRuns(book:Book,estate:string,from:string,until:string) {
  insist(from<=until&&until<=nextMonth(from,12),'period','开账查询只支持一年内的账期',400);
  return book.rows('billingRuns',estate).filter(r=>r.month>=from&&r.month<=until)
    .sort((a,b)=>a.month.localeCompare(b.month)).map(r=>{
      const bills=r.invoices.map(v=>book.get('invoices',v));
      const lines=bills.flatMap(v=>v.lines);
      return {
        id:r.id,
        month:r.month,
        issuedAt:r.at,
        tariff:r.tariff,
        invoiceCount:bills.length,
        net:r.amount,
        units:new Set(bills.map(v=>v.unit)).size,
        serviceArea:sum(lines,v=>v.area)
      };
    });
}
