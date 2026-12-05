import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {mkdtemp,rm} from 'node:fs/promises';
import {once} from 'node:events';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import type {AddressInfo} from 'node:net';
import {api,credentials} from '../src/http.js';
import {Book} from '../src/foundation/book.js';
import {directory} from '../src/registry/holdings.js';

export const dec=Date.UTC(2026,11,1,2)/1000;
export const jan=Date.UTC(2027,0,1,2)/1000;
export const feb=Date.UTC(2027,1,1,2)/1000;
const people=directory(JSON.parse(await readFile('examples/people.json','utf8')));
const keys=Object.fromEntries([...people.keys()].map(id=>[id,'sample-community-'+id+'-0123456789']));

export async function setup(at=dec) {
  const folder=await mkdtemp(join(tmpdir(),'community-dues-'));
  const file=join(folder,'data.sqlite');
  let book=new Book(file);
  let revision=0;
  let clock=at;
  let seq=0;
  const make=()=>api(book,people,credentials(people,keys),()=>clock);
  let server=make();
  const start=async()=>{
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    return 'http://127.0.0.1:'+(server.address() as AddressInfo).port;
  };
  let base=await start();
  async function fetchJson(path:string,user:string|null,options:RequestInit={}) {
    const headers:Record<string,string>={};
    if (user) {
      headers['X-Estate-Actor']=user;
      headers.Authorization='Bearer '+(keys[user]??'unknown');
    }
    const res=await fetch(base+path,{...options,headers:{...headers,...options.headers}});
    return {status:res.status,data:await res.json() as any};
  }
  function request(person:string,action:string,data:unknown,name='req-'+(++seq)) {
    const body=JSON.stringify({request:name,revision,action,data});
    return ()=>fetchJson('/v1/commands',person,{method:'POST',body,headers:{'Content-Type':'application/json'}});
  }
  async function apply(person:string,action:string,data:unknown,failure?:string) {
    const response=await request(person,action,data)();
    if (failure) {
      assert.equal(response.data.error,failure,JSON.stringify(response.data));
      assert.ok(response.status>=400&&response.status<500);
      return response.data;
    }
    assert.equal(response.status,200,JSON.stringify(response.data));
    assert.equal(response.data.revision,revision+1);
    revision=response.data.revision;
    return response.data.result;
  }
  async function get(person:string,path:string) {
    const response=await fetchJson('/v1/'+path,person);
    assert.equal(response.status,200,JSON.stringify(response.data));
    return response.data.result;
  }
  async function stop() {
    await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));
    book.close();
  }
  return {
    get revision(){return revision;},
    set revision(value:number){revision=value;},
    advance(at:number){assert.ok(at>=clock);clock=at;},
    fetchJson,request,apply,get,
    async restart(){
      await stop();
      book=new Book(file);
      server=make();
      base=await start();
      assert.equal((await fetchJson('/health',null)).data.revision,revision);
    },
    async close(){
      await stop();
      await rm(folder,{recursive:true,force:true});
    }
  };
}

export type Harness=Awaited<ReturnType<typeof setup>>;
export const register={
  label:'合成东区',firstMonth:'2026-12',homeRate:280,shopRate:410,
  quorumBps:6000,approvalBps:6500,collectionDay:10
};
export const house=(id:string,area=6200,kind='home')=>({id,alias:'门牌-'+id,area,kind});
export const title=(unit:string,holder:string,from='2026-12',id='title-'+unit)=>({
  id,unit,holder,from,proof:'模拟不动产登记摘录'
});
export const proposal=(id='change',extra:Record<string,unknown>={})=>({
  id,subject:'拟定下一期服务费目',effective:'2027-01',starts:dec+50,closes:dec+500,
  homeRate:300,shopRate:440,...extra
});

export async function holdings(h:Harness){
  await h.apply('manage','estate-open',register);
  for (const unit of [house('n1',8000),house('n2',6000),house('shop',14000,'shop')]) {
    await h.apply('counter','unit-register',unit);
  }
  for (const [unit,owner] of [['n1','alice'],['n2','bob'],['shop','chen']]) {
    await h.apply('counter','title-record',title(unit,owner));
  }
}

export async function issueDec(h:Harness) {
  return h.apply('cash','bill-issue',{id:'d',month:'2026-12',tariff:'east-base'});
}

export function invoice(run:any,unit:string) {
  const item=run.invoices.find((r:any)=>r.unit===unit);
  assert.ok(item);
  return item;
}

export function pay(bill:any,amount:number,name='paid-1',ref=name) {
  return {id:name,holder:bill.holder,channel:'card',reference:ref,total:amount,
    allocations:[{bill:bill.id,amount}]};
}

export function bank(id:string,reference:string,amount:number,direction='in') {
  return {id,reference,amount,direction,channel:'card'};
}

export async function approved(h:Harness) {
  await h.apply('counter','proposal-open',proposal());
  h.advance(dec+50);
  await h.apply('alice','proposal-ballot',{proposal:'change',choice:'approve'});
  await h.apply('bob','proposal-ballot',{proposal:'change',choice:'approve'});
  await h.apply('chen','proposal-ballot',{proposal:'change',choice:'approve'});
  h.advance(dec+500);
  return h.apply('review','proposal-close',{id:'change',finding:'按现场名录重新核对选票'});
}

export const servicePlan={
  id:'daily',title:'公共通道和房屋巡查',starts:'2026-12',until:'2027-03',
  items:[
    {code:'light',frequency:4,zone:'public',description:'公共走道照明巡查'},
    {code:'entry',frequency:2,zone:'shop',description:'商铺入口设施巡查'}
  ]
};

export async function services(h:Harness) {
  await h.apply('counter','service-draft',servicePlan);
  await h.apply('review','service-activate',{id:'daily',basis:'核对双方已约定的公共设施服务'});
}
