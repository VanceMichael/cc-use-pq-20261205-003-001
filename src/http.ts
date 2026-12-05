import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {createHash,timingSafeEqual} from 'node:crypto';
import type {Person} from './foundation/types.js';
import type {Book} from './foundation/book.js';
import {insist,RuleError} from './foundation/values.js';
import {actions} from './desk/mutations.js';
import {query} from './desk/queries.js';

const cap=96*1024;
const fingerprint=(value:string)=>createHash('sha256').update(value).digest();
export function credentials(people:ReadonlyMap<string,Person>,raw:unknown){
  insist(raw!==null&&typeof raw==='object'&&!Array.isArray(raw),'keys','按人员提供运行密钥');
  const keys=new Map<string,Buffer>();
  const used=new Set<string>();
  for (const [person,key] of Object.entries(raw)) {
    insist(people.has(person)&&typeof key==='string'&&key.length>=24&&key.length<=200&&!/\s/.test(key),
      'keys','密钥须属于已知人员、长度合适且无空格');
    insist(!used.has(key),'keys','值守账号须用不同密钥');
    used.add(key);
    keys.set(person,fingerprint(key));
  }
  return keys;
}
function auth(req:IncomingMessage,people:ReadonlyMap<string,Person>,keys:ReadonlyMap<string,Buffer>){
  const user=req.headers['x-estate-actor'];
  const key=req.headers.authorization;
  const person=typeof user==='string'?people.get(user):undefined;
  const expected=typeof user==='string'?keys.get(user):undefined;
  insist(person&&expected&&key?.startsWith('Bearer ')&&timingSafeEqual(expected,fingerprint(key.slice(7))),
    'auth','值守凭据缺失或不匹配',401);
  return person;
}
function send(res:ServerResponse,status:number,value:unknown){
  const body=JSON.stringify(value);
  res.writeHead(status,{
    'Content-Type':'application/json; charset=utf-8',
    'Content-Length':Buffer.byteLength(body),
    'X-Content-Type-Options':'nosniff',
    'Cache-Control':'no-store'
  });
  res.end(body);
}
async function contents(req:IncomingMessage){
  insist(/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']??''),'content-type','请提交 JSON',415);
  const size=Number(req.headers['content-length']??0);
  insist(size<=cap,'too-big','请求超出大小限制',413);
  let consumed=0;
  const chunks:Buffer[]=[];
  for await (const raw of req.iterator({destroyOnReturn:false})) {
    const buffer=Buffer.isBuffer(raw)?raw:Buffer.from(raw);
    consumed+=buffer.length;
    insist(consumed<=cap,'too-big','请求超出大小限制',413);
    chunks.push(buffer);
  }
  try {
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))) as unknown;
  } catch {
    throw new RuleError('json','请求不是合法 UTF-8 JSON',400);
  }
}
function segments(path:string){
  try {
    return path.slice(4).split('/').map(decodeURIComponent);
  } catch {
    throw new RuleError('path','路径编码无效',400);
  }
}
export function api(book:Book,people:ReadonlyMap<string,Person>,keys:ReadonlyMap<string,Buffer>,
                    clock=()=>Math.floor(Date.now()/1000)){
  const server=createServer(async (req,res)=>{
    try {
      const url=new URL(req.url??'/','http://localhost');
      if (req.method==='GET'&&url.pathname==='/health') {
        send(res,200,{ok:true,revision:book.clock().revision});
        return;
      }
      insist(url.pathname.startsWith('/v1/'),'path','未找到服务路由',404);
      const actor=auth(req,people,keys);
      if (req.method==='POST'&&url.pathname==='/v1/commands') {
        const payload=await contents(req);
        const result=book.execute(actor,payload,clock(),(ctx,name,data)=>actions(book,ctx,name,data,people));
        send(res,200,{ok:true,...result});
        return;
      }
      insist(req.method==='GET'&&url.pathname!=='/v1/commands','method','不接受当前请求方法',405);
      const result=book.evaluate(()=>query(book,{actor,at:Math.max(clock(),book.clock().seconds),request:'read'},
        segments(url.pathname),url.searchParams));
      send(res,200,{ok:true,result});
    } catch (error) {
      if (error instanceof RuleError) {
        send(res,error.status,{ok:false,error:error.code,message:error.message});
      } else {
        console.error(error instanceof Error?error.name:'InternalError');
        send(res,500,{ok:false,error:'internal',message:'办理未完成'});
      }
    }
  });
  server.requestTimeout=10000;
  server.headersTimeout=5000;
  return server;
}
