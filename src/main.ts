import {mkdirSync,readFileSync} from 'node:fs';
import {dirname} from 'node:path';
import {integer} from './foundation/values.js';
import {Book} from './foundation/book.js';
import {directory} from './registry/holdings.js';
import {api,credentials} from './http.js';

const file=process.env.COMMUNITY_DB??'var/community.sqlite';
const people=directory(JSON.parse(readFileSync(process.env.COMMUNITY_PEOPLE??'examples/people.json','utf8')));
const configured=credentials(people,JSON.parse(process.env.COMMUNITY_KEYS??'{}'));
const port=integer(Number(process.env.PORT??4000),1,65535,'服务端口');
mkdirSync(dirname(file),{recursive:true});
const book=new Book(file);
const service=api(book,people,configured);
service.listen(port,process.env.HOST??'127.0.0.1',()=>{
  console.log('小区物业费工作台已启动：'+port);
});
function stop() {
  service.close(()=>book.close());
}
process.once('SIGTERM',stop);
process.once('SIGINT',stop);
