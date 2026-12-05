import type {Book} from '../foundation/book.js';
import type {Action,Elector,Notice,Person,Tariff} from '../foundation/types.js';
import {id,insist,shape} from '../foundation/values.js';
import {permit,scoped} from '../registry/holdings.js';

export function announceTariff(book:Book,tariff:Tariff,roster:Elector[]) {
  const records=book.rows('notices',tariff.estate);
  let sequence=Math.max(0,...records.map(x=>x.sequence));
  for (const recipient of roster) {
    const row:Notice={
      id:(++sequence)+'-'+tariff.estate,estate:tariff.estate,holder:recipient.holder,tariff:tariff.id,
      sequence,units:[...recipient.scope],at:tariff.announcedAt,acknowledgedAt:null
    };
    book.insert('notices',row,tariff.estate);
  }
}

export function markReceived(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'resident');
  const d=shape(raw,['id']);
  const n=scoped(book,'notices',d.id,ctx.actor.estate);
  insist(n.holder===ctx.actor.id,'notice-owner','本账号不接收这条告知',403);
  if (n.acknowledgedAt!==null) return n;
  return book.update('notices',{...n,acknowledgedAt:ctx.at});
}

export function readNotices(book:Book,actor:Person,after:number,limit:number) {
  permit(actor,'resident');
  const all=book.rows('notices',actor.estate).filter(n=>n.holder===actor.id);
  const seen=all.filter(n=>n.sequence>after).sort((a,b)=>a.sequence-b.sequence);
  const items=seen.slice(0,limit).map(n=>{
    const tariff=book.get('tariffs',n.tariff);
    return {id:n.id,sequence:n.sequence,tariff:tariff.id,effective:tariff.after,units:n.units,
      announced:n.at,acknowledgedAt:n.acknowledgedAt,homeRate:tariff.homeRate,shopRate:tariff.shopRate};
  });
  return {items,cursor:items.at(-1)?.sequence??after,more:seen.length>limit,
    pending:all.filter(n=>n.acknowledgedAt===null).length};
}

export function coverage(book:Book,actor:Person,tariffId:string) {
  permit(actor,'manager','clerk','reviewer');
  const tariff=scoped(book,'tariffs',id(tariffId,'费率'),actor.estate);
  const rows=book.rows('notices',actor.estate).filter(n=>n.tariff===tariff.id);
  return {
    tariff:tariff.id,
    effect:tariff.after,
    total:rows.length,
    acknowledged:rows.filter(n=>n.acknowledgedAt!==null).length,
    waiting:rows.filter(n=>n.acknowledgedAt===null).map(n=>({holder:n.holder,units:n.units,sequence:n.sequence}))
  };
}
