import type {Book} from '../foundation/book.js';
import type {Action,BankEntry,PayMethod} from '../foundation/types.js';
import {distinct,id,instant,insist,list,money,select,shape,sum} from '../foundation/values.js';
import {permit,scoped} from '../registry/holdings.js';
import {channels} from './moves.js';

type Candidate=Pick<BankEntry,'channel'|'reference'|'amount'|'direction'>;
interface Match {
  receipt:string|null;
  refund:string|null;
  amount:number;
}

function referenceKey(entry:Pick<Candidate,'channel'|'reference'|'direction'>) {
  return [entry.channel,entry.reference,entry.direction].join(':');
}

function internal(book:Book,estate:string) {
  const matches=new Map<string,Match>();
  const receipts=book.rows('receipts',estate);
  for (const row of receipts) {
    matches.set(referenceKey({...row,direction:'in'}),{receipt:row.id,refund:null,amount:row.amount});
  }
  const channelsByReceipt=new Map(receipts.map(r=>[r.id,r.channel]));
  for (const row of book.rows('refunds',estate)) {
    const channel=channelsByReceipt.get(row.receipt);
    if (!channel) throw new Error('missing refund reference');
    matches.set(referenceKey({...row,channel,direction:'out'}),{receipt:null,refund:row.id,amount:row.amount});
  }
  return matches;
}

function qualification(item:Candidate,seen:Map<string,Match>,at:number) {
  const match=seen.get(referenceKey(item));
  let verdict:Pick<BankEntry,'receipt'|'refund'|'status'|'reason'|'matchedAt'>={
    reason:'尚无同渠道、同方向的凭单',
    status:'pending',receipt:null,refund:null,matchedAt:null
  };
  if (match) {
    const same=match.amount===item.amount;
    verdict={
      receipt:match.receipt,refund:match.refund,matchedAt:same?at:null,
      status:same?'matched':'difference',
      reason:same?null:'实际到账额与已登记金额不一致'
    };
  }
  return verdict;
}

function parseEntry(raw:unknown) {
  const d=shape(raw,['id','channel','reference','amount','direction']);
  return {
    id:id(d.id,'到款条目'),
    channel:select(d.channel,channels,'资金渠道'),
    reference:id(d.reference,'渠道凭单'),
    amount:money(d.amount,'银行入账金额'),
    direction:select(d.direction,['in','out'],'资金方向')
  };
}

export function importBank(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'cashier','manager');
  const d=shape(raw,['entries']);
  const entries=distinct(distinct(list(d.entries,1,100,parseEntry),r=>r.id),referenceKey);
  const existing=new Set(book.rows('bank',ctx.actor.estate).map(referenceKey));
  const matches=internal(book,ctx.actor.estate);
  const items=entries.map(entry=>{
    insist(!existing.has(referenceKey(entry)),'bank-repeat','该银行依据已收件');
    return book.insert('bank',{
      ...entry,...qualification(entry,matches,ctx.at),
      estate:ctx.actor.estate,arrivedAt:ctx.at
    },ctx.actor.estate);
  });
  return {items,matched:items.filter(r=>r.status==='matched').length,difference:items.filter(r=>r.status==='difference').length};
}

export function rematch(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'cashier','manager');
  const d=shape(raw,['id']);
  const prior=scoped(book,'bank',d.id,ctx.actor.estate);
  insist(prior.status!=='matched','bank-matched','这笔已经核对');
  const result=qualification(prior,internal(book,prior.estate),ctx.at);
  insist(result.status!==prior.status||result.receipt!==prior.receipt||result.refund!==prior.refund,
    'bank-no-change','未发现新的收付款依据');
  return book.update('bank',{...prior,...result});
}

export function cashDesk(book:Book,estate:string,from:number,until:number,channel?:PayMethod) {
  instant(from,'开始');
  instant(until,'截止');
  insist(until>from&&until-from<=31*86400,'bank-window','对账区间须非空且不超过一月',400);
  const rows=book.rows('bank',estate).filter(x=>x.arrivedAt>=from&&x.arrivedAt<until&&(!channel||x.channel===channel));
  const categorized=channels.filter(c=>!channel||c===channel).map(c=>{
    const entries=rows.filter(x=>x.channel===c);
    const matched=entries.filter(x=>x.status==='matched');
    return {
      channel:c,
      incoming:sum(entries.filter(x=>x.direction==='in'),x=>x.amount),
      outgoing:sum(entries.filter(x=>x.direction==='out'),x=>x.amount),
      matchedIn:sum(matched.filter(x=>x.direction==='in'),x=>x.amount),
      matchedOut:sum(matched.filter(x=>x.direction==='out'),x=>x.amount),
      difference:entries.filter(x=>x.status==='difference').length,
      pending:entries.filter(x=>x.status==='pending').length
    };
  });
  return {from,until,channels:categorized,items:rows.sort((a,b)=>a.arrivedAt-b.arrivedAt||a.id.localeCompare(b.id))};
}
