export class RuleError extends Error {
  constructor(readonly code:string, message:string, readonly status=409) {
    super(message);
  }
}

export function insist(condition:unknown,code:string,message:string,status=409):asserts condition {
  if (!condition) throw new RuleError(code,message,status);
}

export function shape(raw:unknown, required:readonly string[], optional:readonly string[]=[]){
  insist(raw!==null&&typeof raw==='object'&&!Array.isArray(raw),'shape','数据须为对象',400);
  const value=raw as Record<string,unknown>;
  const allowed=new Set([...required,...optional]);
  for (const k of Object.keys(value)) {
    insist(allowed.has(k),'unexpected','无此字段：'+k,400);
  }
  for (const k of required) {
    insist(Object.hasOwn(value,k),'required','必填字段：'+k,400);
  }
  return value;
}

export function id(raw:unknown,label:string) {
  insist(typeof raw==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,159}$/.test(raw),
    'id','编号格式不合适：'+label,400);
  return raw;
}

export function externalId(raw:unknown,label:string) {
  const valid=id(raw,label);
  insist(valid.length<=60,'id','外部编号不能超过 60 位：'+label,400);
  return valid;
}

export function prose(raw:unknown,label:string,max=350) {
  insist(typeof raw==='string'&&raw.trim().length>0&&raw.length<=max,
    'prose','说明为空或超长：'+label,400);
  return raw.trim();
}

export function integer(raw:unknown,min:number,max:number,label:string) {
  insist(typeof raw==='number'&&Number.isSafeInteger(raw)&&raw>=min&&raw<=max,
    'integer','整数超出允许范围：'+label,400);
  return raw;
}

export function list<T>(raw:unknown,min:number,max:number,read:(entry:unknown)=>T) {
  insist(Array.isArray(raw) && raw.length>=min && raw.length<=max,
    'list','条目数量超出允许范围',400);
  return raw.map(read);
}

export function distinct<T>(rows:T[],name:(v:T)=>string) {
  const seen=new Set<string>();
  for (const row of rows) {
    const k=name(row);
    insist(!seen.has(k),'duplicate','存在重复条目：'+k,400);
    seen.add(k);
  }
  return rows;
}

export function select<T extends string>(raw:unknown,choices:readonly T[],label:string):T {
  insist(choices.some(value=>value===raw),'choice','不支持这个选项：'+label,400);
  return raw as T;
}

export function boolean(raw:unknown,label:string) {
  insist(typeof raw==='boolean','boolean','需要明确标记：'+label,400);
  return raw;
}

export const money=(v:unknown,label:string)=>integer(v,1,100000000,label);
export const instant=(v:unknown,label:string)=>integer(v,0,4102444800,label);

export function month(v:unknown) {
  insist(typeof v==='string'&&/^20[2-9]\d-(0[1-9]|1[0-2])$/.test(v),
    'month','账期须为 YYYY-MM',400);
  return v;
}

export function nextMonth(v:string,n=1) {
  const [y,m]=v.split('-').map(Number);
  return new Date(Date.UTC(y,m-1+n,1)).toISOString().slice(0,7);
}

export function monthAt(at:number) {
  return new Date((at+28800)*1000).toISOString().slice(0,7);
}

export function cents(area:number,rate:number) {
  return Math.floor((area*rate+50)/100);
}

export function queryInt(q:URLSearchParams,k:string,fallback:number,min=0,max=Number.MAX_SAFE_INTEGER) {
  const entry=q.get(k);
  if (entry===null) return fallback;
  insist(/^\d{1,16}$/.test(entry),'query-int','整数查询参数无效：'+k,400);
  return integer(Number(entry),min,max,k);
}

export function sum<T>(rows:T[],read:(row:T)=>number) {
  return rows.reduce((result,row)=>result+read(row),0);
}
