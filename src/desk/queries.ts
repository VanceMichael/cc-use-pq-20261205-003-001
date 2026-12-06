import type {Book} from '../foundation/book.js';
import type {Action} from '../foundation/types.js';
import {id,insist,month,monthAt,nextMonth,queryInt,select,sum} from '../foundation/values.js';
import {currentTenure,permit,rosterOverview,scoped} from '../registry/holdings.js';
import {coverage,readNotices} from '../governance/notices.js';
import {proposalView,reviewView,tariffFor} from '../governance/voting.js';
import {billFor,billingRuns,previewInvoices} from '../billing/issuance.js';
import {arrangements,schedule} from '../billing/installments.js';
import {mailbox,reminderDesk} from './reminders.js';
import {ledgerFor,residentBill} from '../billing/position.js';
import {caseDetail,triage} from '../cases/objections.js';
import {channels,creditRoom,receiptDetail} from '../settlement/moves.js';
import {cashDesk} from '../settlement/reconcile.js';
import {monthlyBoard,totals} from '../settlement/statements.js';
import {serviceScorecard} from '../services/scorecard.js';
import {cashExposure} from '../settlement/exposure.js';
import {dueFollowUp,visibleObservations} from '../services/inspection.js';
import {serviceDirectory} from '../services/plans.js';

function account(book:Book,ctx:Action,from:string,through:string){
  insist(from<=through&&through<=nextMonth(from,12),'invoice-window','账单查询范围须在一年内',400);
  const rows=book.rows('invoices',ctx.actor.estate).filter(v=>
    v.month>=from&&v.month<=through&&(ctx.actor.role!=='resident'||v.holder===ctx.actor.id));
  const bills=rows.sort((a,b)=>b.month.localeCompare(a.month)||a.id.localeCompare(b.id))
    .map(invoice=>residentBill(book,invoice,ctx.at));
  return {
    from,through,bills,
    payable:sum(bills,v=>v.accounting.payable),
    onHold:sum(bills,v=>v.accounting.frozen),
    excess:sum(bills,v=>v.accounting.surplus)
  };
}

function localReceivables(book:Book,ctx:Action,through:number) {
  permit(ctx.actor,'manager','cashier','clerk');
  insist(through>=ctx.at&&through-ctx.at<=31*86400,'collection-window','应收清单须在当下至未来三十一日',400);
  const invoices=book.rows('invoices',ctx.actor.estate);
  const entries=invoices.filter(v=>v.dueAt<=through).flatMap(invoice=>{
    const p=ledgerFor(book,invoice);
    const dueNow=schedule(book,invoice,ctx.at);
    if (!p.open&&!p.surplus) return [];
    return [{
      id:invoice.id,holder:invoice.holder,unit:invoice.unit,month:invoice.month,dueAt:invoice.dueAt,
      payable:p.payable,frozen:p.frozen,surplus:p.surplus,
      overdue:dueNow.expected>0,currentlyDue:dueNow.expected,nextTerm:dueNow.next,
      awaiting:p.held.map(v=>v.id)
    }];
  });
  entries.sort((a,b)=>a.dueAt-b.dueAt||a.unit.localeCompare(b.unit)||a.id.localeCompare(b.id));
  return {
    through,entries,overdue:entries.filter(v=>v.overdue).length,
    amounts:{payable:sum(entries,v=>v.payable),frozen:sum(entries,v=>v.frozen),pendingRefund:sum(entries,v=>v.surplus)}
  };
}

function aging(book:Book,ctx:Action,at:number) {
  permit(ctx.actor,'cashier','manager');
  insist(at<=ctx.at,'aging-future','到期统计须基于已经发生的时点',400);
  const estate=ctx.actor.estate;
  const buckets=[{
    label:'not-due',count:0,collectible:0,contested:0
  },{
    label:'1-30',count:0,collectible:0,contested:0
  },{
    label:'31-90',count:0,collectible:0,contested:0
  },{
    label:'91+',count:0,collectible:0,contested:0
  }];
  const pending=book.rows('invoices',estate).filter(b=>b.issuedAt<=at);
  for (const invoice of pending) {
    const result=ledgerFor(book,invoice,at+1);
    if (!result.open) continue;
    const delay=Math.ceil((at-invoice.dueAt)/86400);
    const bin=buckets[delay<=0?0:delay<=30?1:delay<=90?2:3];
    bin.count++;
    bin.collectible+=result.payable;
    bin.contested+=result.frozen;
  }
  return {
    asOf:at,buckets,
    cashDue:sum(buckets,b=>b.collectible),
    inReview:sum(buckets,b=>b.contested)
  };
}

function homeView(book:Book,ctx:Action) {
  permit(ctx.actor,'resident');
  const current=monthAt(ctx.at);
  const estate=ctx.actor.estate;
  const units=book.rows('units',estate).filter(u=>currentTenure(book,u,current)?.holder===ctx.actor.id)
    .map(r=>({id:r.id,label:r.alias,kind:r.kind,area:r.area,enabled:r.enabled}));
  const charges=book.rows('invoices',estate).filter(r=>r.holder===ctx.actor.id);
  const positions=charges.map(r=>ledgerFor(book,r));
  const upcoming=book.rows('proposals',estate).filter(p=>
    p.phase==='open'&&p.electorate.some(r=>r.holder===ctx.actor.id))
    .map(p=>({id:p.id,title:p.subject,effective:p.effective,opens:p.starts,closes:p.closes}));
  const notices=book.rows('notices',estate).filter(x=>x.holder===ctx.actor.id&&x.acknowledgedAt===null).length;
  const disputes=book.rows('issues',estate).filter(r=>r.holder===ctx.actor.id&&r.state==='open').map(r=>r.id);
  return {
    units,upcoming,notices,disputes,
    totals:{payable:sum(positions,x=>x.payable),onHold:sum(positions,x=>x.frozen),
      pendingRefund:sum(positions,x=>x.surplus)},
    mostRecent:charges.sort((a,b)=>b.month.localeCompare(a.month)||a.id.localeCompare(b.id)).slice(0,5).map(r=>r.id)
  };
}

export function query(book:Book,ctx:Action,route:string[],params:URLSearchParams) {
  const [name,arg]=route;
  const estate=ctx.actor.estate;
  const now=ctx.at;
  if (route.length===2) {
    if (name==='proposal') return proposalView(book,ctx,arg);
    if (name==='proposal-review') return reviewView(book,ctx,id(arg,'复核记录'));
    if (name==='notice-coverage') return coverage(book,ctx.actor,arg);
    if (name==='invoice') return residentBill(book,billFor(book,ctx,arg),now);
    if (name==='issue') {
      const detail=caseDetail(book,ctx,arg);
      const refs=book.rows('issueLinks',estate).filter(x=>x.issue===detail.issue.id);
      return {...detail,evidence:refs.map(r=>{
        const inspection=book.get('inspections',r.inspection);
        return {id:r.id,observation:r.inspection,at:r.at,result:inspection.verdict,description:inspection.observation};
      })};
    }
    if (name==='terms') return arrangements(book,ctx,arg);
    if (name==='refund-room') return creditRoom(book,ctx,arg);
    if (name==='payment') return receiptDetail(book,ctx,arg);
    if (name==='statement') {
      permit(ctx.actor,'manager','cashier','reviewer');
      return scoped(book,'statements',arg,estate);
    }
  }
  insist(route.length===1,'route','找不到工作台页面',404);
  const currentMonth=()=>month(params.get('month')??monthAt(now));
  const bound=()=>queryInt(params,'until',now,0,4102444800);
  const span=()=>[queryInt(params,'from',Math.max(0,now-86400),0,4102444800),bound()] as const;
  switch(name){
    case 'home':
      return homeView(book,ctx);
    case 'mailbox':
      return mailbox(book,ctx);
    case 'reminders':
      return reminderDesk(book,ctx);
    case 'invoices':
      return account(book,ctx,month(params.get('from')??monthAt(now)),month(params.get('through')??monthAt(now)));
    case 'notices':
      return readNotices(book,ctx.actor,queryInt(params,'after',0),queryInt(params,'limit',30,1,100));
    case 'roster':
      permit(ctx.actor,'manager','clerk','reviewer');
      return rosterOverview(book,estate,currentMonth());
    case 'tariff':
      return tariffFor(book,estate,currentMonth());
    case 'bill-preview':
      permit(ctx.actor,'manager','cashier','clerk');
      return previewInvoices(book,estate,currentMonth());
    case 'runs':
      permit(ctx.actor,'manager','clerk','cashier');
      return billingRuns(book,estate,month(params.get('from')??monthAt(now)),month(params.get('until')??monthAt(now)));
    case 'case-desk':
      return triage(book,ctx,bound());
    case 'collection-desk':
      return localReceivables(book,ctx,bound());
    case 'statement-preview':
      permit(ctx.actor,'cashier','manager');
      return totals(book,estate,...span());
    case 'bank':
      permit(ctx.actor,'cashier','manager');
      return cashDesk(book,estate,...span(),params.has('channel')?select(params.get('channel'),channels,'渠道'):undefined);
    case 'monthly':
      permit(ctx.actor,'cashier','manager','reviewer');
      return monthlyBoard(book,estate,currentMonth(),queryInt(params,'asOf',now+1,0,4102444800));
    case 'aging':
      return aging(book,ctx,queryInt(params,'asOf',now,0,4102444800));
    case 'cash-exposure':
      return cashExposure(book,ctx,...span());
    case 'service-scorecard':
      return serviceScorecard(book,ctx,month(params.get('from')??monthAt(now)),month(params.get('through')??monthAt(now)));
    case 'services':
      return serviceDirectory(book,ctx,currentMonth());
    case 'inspections':
      return visibleObservations(book,ctx,currentMonth());
    case 'followup':
      return dueFollowUp(book,ctx,bound());
    case 'history':
      permit(ctx.actor,'manager','reviewer');
      return book.history(estate,params.has('subject')?id(params.get('subject'),'主题'):null,
        queryInt(params,'after',0),queryInt(params,'limit',25,1,100));
    default:
      insist(false,'route','找不到工作台页面',404);
  }
}
