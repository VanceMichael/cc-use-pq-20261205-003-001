import type {Action,Estate,Models,Person,Role,Tenure,Unit} from '../foundation/types.js';
import type {Book} from '../foundation/book.js';
import {boolean,distinct,externalId,id,insist,integer,list,month,monthAt,prose,select,shape,sum} from '../foundation/values.js';

export const roles:readonly Role[]=['manager','clerk','reviewer','cashier','resident'];

export function directory(raw:unknown) {
  const members=distinct(list(raw,1,500,r=>{
    const d=shape(r,['id','role','estate']);
    return {id:id(d.id,'人员'),role:select(d.role,roles,'岗位'),estate:externalId(d.estate,'小区')};
  }),p=>p.id);
  return new Map(members.map(member=>[member.id,member]));
}

export function permit(person:Person,...allowed:Role[]) {
  insist(allowed.includes(person.role),'permission','这个岗位不能办理该操作',403);
}

export function scoped<K extends keyof Models>(book:Book,bucket:K,identity:unknown,estate:string) {
  const row=book.get(bucket,id(identity,'记录'));
  const owner='estate' in row ? row.estate : 'proposal' in row ? book.get('proposals',row.proposal).estate : row.id;
  insist(owner===estate,'scope','记录不存在',404);
  return row;
}

export function configureEstate(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'manager');
  const d=shape(raw,['label','firstMonth','homeRate','shopRate','quorumBps','approvalBps','collectionDay']);
  const estate:Estate={
    id:ctx.actor.estate,
    label:prose(d.label,'小区名称',90),
    firstMonth:month(d.firstMonth),
    homeRate:integer(d.homeRate,0,20000,'住宅费率'),
    shopRate:integer(d.shopRate,0,20000,'商铺费率'),
    quorumBps:integer(d.quorumBps,1,10000,'参与比例'),
    approvalBps:integer(d.approvalBps,1,10000,'赞同比例'),
    collectionDay:integer(d.collectionDay,1,28,'缴费日')
  };
  insist(estate.firstMonth<=monthAt(ctx.at),'estate-month','首期开账月份晚于今天',400);
  book.insert('estates',estate,estate.id);
  book.insert('tariffs',{id:estate.id+'-base',estate:estate.id,after:estate.firstMonth,proposal:null,
    homeRate:estate.homeRate,shopRate:estate.shopRate,announcedAt:ctx.at,rescindedAt:null},estate.id);
  return estate;
}

export function registerUnit(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'clerk','manager');
  const estate=book.get('estates',ctx.actor.estate);
  const d=shape(raw,['id','alias','area','kind']);
  const unit:Unit={
    id:externalId(d.id,'房屋'),
    estate:estate.id,
    alias:prose(d.alias,'门牌',80),
    area:integer(d.area,100,1000000,'面积百分之一平方米'),
    kind:select(d.kind,['home','shop'],'房屋类型'),
    enabled:true
  };
  insist(!book.rows('units',estate.id).some(v=>v.alias===unit.alias),'unit-alias','门牌已在本小区');
  return book.insert('units',unit,estate.id);
}

export function currentTenure(book:Book,unit:Unit,at:string) {
  return book.rows('tenures',unit.estate).find(r=>r.unit===unit.id&&r.starts<=at&&(r.ends===null||at<r.ends));
}

export function takeTitle(book:Book,ctx:Action,raw:unknown,people:ReadonlyMap<string,Person>) {
  permit(ctx.actor,'clerk','manager');
  const d=shape(raw,['id','unit','holder','from','proof'],['previous']);
  const unit=scoped(book,'units',d.unit,ctx.actor.estate);
  const estate=book.get('estates',unit.estate);
  insist(unit.enabled,'unit-state','停用房屋不能登记权属');
  const holder=people.get(id(d.holder,'业主'));
  insist(holder&&holder.role==='resident'&&holder.estate===unit.estate,'holder','业主账号不属于本小区',400);
  const from=month(d.from);
  insist(from>=estate.firstMonth,'tenure-range','早于开账月份',400);
  const before=book.rows('billingRuns',unit.estate).sort((a,b)=>b.month.localeCompare(a.month));
  const latestBill=before[0];
  const billed=latestBill!==undefined&&latestBill.month>=from;
  insist(!billed,'title-issued','已出账月份不可改写计费归属');
  const prior=book.rows('tenures',unit.estate).filter(t=>t.unit===unit.id).sort((a,b)=>a.starts.localeCompare(b.starts)).at(-1);
  if (prior) {
    insist(d.previous===prior.id&&prior.ends===null&&prior.starts<from&&holder.id!==prior.holder,
      'title-stale','须引用现行权属并明确不同业主和生效月份');
    book.update('tenures',{...prior,ends:from});
  } else {
    insist(d.previous===undefined,'title-first','首个权属没有前一个编号',400);
  }
  const row:Tenure={id:id(d.id,'权属'),estate:unit.estate,unit:unit.id,holder:holder.id,starts:from,
    ends:null,recordedAt:ctx.at,proof:prose(d.proof,'登记单据')};
  book.insert('tenures',row,unit.estate);
  return {tenure:row,previous:prior?.id??null,lastBillingRun:latestBill?.id??null};
}

export function changeAvailability(book:Book,ctx:Action,raw:unknown) {
  permit(ctx.actor,'manager');
  const d=shape(raw,['unit','enabled','reason']);
  const unit=scoped(book,'units',d.unit,ctx.actor.estate);
  const enabled=boolean(d.enabled,'启用');
  insist(enabled!==unit.enabled,'unit-state','房屋已处于该状态');
  const reason=prose(d.reason,'说明');
  if (!enabled) {
    insist(!book.rows('proposals',unit.estate).some(p=>p.phase==='open'&&p.electorate.some(e=>e.scope.includes(unit.id))),
      'unit-vote','有正在表决的冻结名录，不可停用');
  }
  return {unit:book.update('units',{...unit,enabled}),reason};
}

export function electorate(book:Book,estate:string,m:string) {
  const units=book.rows('units',estate).filter(u=>u.enabled);
  const roster=new Map<string,{holder:string;scope:string[];area:number}>();
  for (const unit of units) {
    const holding=currentTenure(book,unit,m);
    insist(holding,'roster-gap','名录缺少房屋权属：'+unit.alias);
    const row=roster.get(holding.holder)??{holder:holding.holder,scope:[],area:0};
    row.scope.push(unit.id);
    row.area+=unit.area;
    roster.set(row.holder,row);
  }
  return [...roster.values()].sort((a,b)=>a.holder.localeCompare(b.holder));
}

export function rosterOverview(book:Book,estate:string,m:string) {
  const units=book.rows('units',estate);
  const records=units.map(unit=>{
    const tenure=currentTenure(book,unit,m);
    return {unit:unit.id,label:unit.alias,kind:unit.kind,area:unit.area,enabled:unit.enabled,
      holder:tenure?.holder??null,tenure:tenure?.id??null};
  });
  const active=records.filter(v=>v.enabled);
  return {estate,month:m,units:records,incomplete:active.filter(v=>v.holder===null).map(v=>v.unit),
    votingArea:sum(active,v=>v.holder===null?0:v.area),holderCount:new Set(active.flatMap(v=>v.holder?[v.holder]:[])).size};
}
