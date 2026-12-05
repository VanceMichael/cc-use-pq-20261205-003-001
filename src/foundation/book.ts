import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import type {Action,Bucket,Event,Models,Person} from './types.js';
import {id,instant,insist,integer,shape} from './values.js';

export function canonical(value:unknown):string {
  if (Array.isArray(value)) return '['+value.map(canonical).join(',')+']';
  if (value!==null&&typeof value==='object') {
    return '{'+Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0)
      .map(([k,v])=>JSON.stringify(k)+':'+canonical(v)).join(',')+'}';
  }
  return JSON.stringify(value);
}

export function readCommand(raw:unknown) {
  const v=shape(raw,['request','revision','action','data']);
  return {
    request:id(v.request,'请求'),
    revision:integer(v.revision,0,Number.MAX_SAFE_INTEGER-1,'修订'),
    action:id(v.action,'操作'),
    data:v.data
  };
}

interface Outcome {
  subject:string;
  result:unknown;
  history?:unknown;
}

interface Response {
  revision:number;
  event:number;
  at:number;
  result:unknown;
}

export class Book {
  private readonly sql:DatabaseSync;

  constructor(file:string) {
    this.sql=new DatabaseSync(file);
    this.sql.exec(`
      PRAGMA busy_timeout=6000;
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS work_clock (
        singleton INTEGER NOT NULL PRIMARY KEY CHECK(singleton=1),
        revision INTEGER NOT NULL,
        seconds INTEGER NOT NULL
      ) STRICT;
      INSERT OR IGNORE INTO work_clock VALUES(1,0,0);
      CREATE TABLE IF NOT EXISTS objects (
        kind TEXT NOT NULL,
        key TEXT NOT NULL,
        estate TEXT NOT NULL,
        payload TEXT NOT NULL CHECK(json_valid(payload)),
        PRIMARY KEY(kind,key)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS objects_estate ON objects(kind,estate,key);
      CREATE TABLE IF NOT EXISTS requests (
        person TEXT NOT NULL,
        key TEXT NOT NULL,
        digest TEXT NOT NULL,
        payload TEXT NOT NULL,
        PRIMARY KEY(person,key)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS actions (
        seq INTEGER PRIMARY KEY,
        revision INTEGER NOT NULL UNIQUE,
        estate TEXT NOT NULL,
        subject TEXT NOT NULL,
        verb TEXT NOT NULL,
        actor TEXT NOT NULL,
        seconds INTEGER NOT NULL,
        payload TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS actions_subject ON actions(estate,subject,seq);
      CREATE INDEX IF NOT EXISTS actions_estate ON actions(estate,seq);
    `);
  }

  close() {
    this.sql.close();
  }

  clock() {
    return this.sql.prepare('SELECT revision, seconds FROM work_clock WHERE singleton=1').get() as {revision:number;seconds:number};
  }

  lookup<K extends Bucket>(kind:K,key:string) {
    const record=this.sql.prepare('SELECT payload FROM objects WHERE kind=? AND key=?').get(kind,key);
    return record ? JSON.parse(String(record.payload)) as Models[K] : null;
  }

  get<K extends Bucket>(kind:K,key:string) {
    const row=this.lookup(kind,key);
    insist(row,'unknown','记录不存在',404);
    return row;
  }

  rows<K extends Bucket>(kind:K,estate:string) {
    return this.sql.prepare('SELECT payload FROM objects WHERE kind=? AND estate=? ORDER BY key')
      .all(kind,estate).map(record=>JSON.parse(String(record.payload)) as Models[K]);
  }

  insert<K extends Bucket>(kind:K,value:Models[K],estate:string) {
    insist(!this.lookup(kind,value.id),'id-in-use','这个编号已经使用');
    this.sql.prepare('INSERT INTO objects(kind,key,estate,payload) VALUES(?,?,?,?)')
      .run(kind,value.id,estate,JSON.stringify(value));
    return value;
  }

  update<K extends Bucket>(kind:K,value:Models[K]) {
    const result=this.sql.prepare('UPDATE objects SET payload=? WHERE kind=? AND key=?')
      .run(JSON.stringify(value),kind,value.id);
    insist(result.changes===1,'unknown','记录不存在',404);
    return value;
  }

  private transaction<T>(mode:''|' IMMEDIATE',apply:()=>T):T {
    this.sql.exec('BEGIN'+mode);
    try {
      const value=apply();
      this.sql.exec('COMMIT');
      return value;
    } catch (e) {
      this.sql.exec('ROLLBACK');
      throw e;
    }
  }

  evaluate<T>(query:()=>T) {
    return this.transaction('',query);
  }

  execute(actor:Person,raw:unknown,now:number,decide:(ctx:Action,verb:string,data:unknown)=>Outcome):Response {
    const request=readCommand(raw);
    const fingerprint=createHash('sha256').update(canonical(request)).digest('hex');
    return this.transaction(' IMMEDIATE',()=>{
      const old=this.sql.prepare('SELECT digest,payload FROM requests WHERE person=? AND key=?')
        .get(actor.id,request.request);
      if (old) {
        insist(old.digest===fingerprint,'request-reused','请求编号已用于不同内容');
        return JSON.parse(String(old.payload)) as Response;
      }
      const current=this.clock();
      insist(current.revision===request.revision,'stale','工作台已有修改，刷新后核对');
      const at=instant(now,'办理时间');
      insist(at>=current.seconds,'clock','时钟早于上一次办理');
      const resolution=decide({actor,at,request:request.request},request.action,request.data);
      const revision=current.revision+1;
      const event=this.sql.prepare(`INSERT INTO actions(revision,estate,subject,verb,actor,seconds,payload)
        VALUES(?,?,?,?,?,?,?)`).run(revision,actor.estate,resolution.subject,request.action,
        actor.id,at,JSON.stringify(resolution.history??null));
      const result={revision,at,event:Number(event.lastInsertRowid),result:resolution.result};
      this.sql.prepare('INSERT INTO requests VALUES (?,?,?,?)')
        .run(actor.id,request.request,fingerprint,JSON.stringify(result));
      this.sql.prepare('UPDATE work_clock SET revision=?,seconds=? WHERE singleton=1').run(revision,at);
      return result;
    });
  }

  history(estate:string,subject:string|null,after:number,limit:number) {
    const selection=subject===null
      ? this.sql.prepare('SELECT * FROM actions WHERE estate=? AND seq>? ORDER BY seq LIMIT ?').all(estate,after,limit+1)
      : this.sql.prepare('SELECT * FROM actions WHERE estate=? AND subject=? AND seq>? ORDER BY seq LIMIT ?')
        .all(estate,subject,after,limit+1);
    const rows:Event[]=selection.slice(0,limit).map(r=>({
      sequence:Number(r.seq),
      revision:Number(r.revision),
      actor:String(r.actor),
      estate:String(r.estate),
      subject:String(r.subject),
      action:String(r.verb),
      at:Number(r.seconds),
      data:JSON.parse(String(r.payload))
    }));
    return {rows,cursor:rows.at(-1)?.sequence??after,more:selection.length>limit};
  }
}
