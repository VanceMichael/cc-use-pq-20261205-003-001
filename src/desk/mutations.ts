import type {Book} from '../foundation/book.js';
import type {Action,Person} from '../foundation/types.js';
import {RuleError} from '../foundation/values.js';
import {configureEstate,registerUnit,takeTitle,changeAvailability} from '../registry/holdings.js';
import {cast,closeVote,openVote,withdrawVote,registerProxyGrant,revokeProxy,registerClaim,adjudicateClaim} from '../governance/voting.js';
import {acceptTerms,closeTerms,endTerms,offerTerms} from '../billing/installments.js';
import {queueReminder,readReminder,withdrawReminder} from './reminders.js';
import {markReceived} from '../governance/notices.js';
import {issue} from '../billing/issuance.js';
import {addNote,cancelCase,conclude,openIssue} from '../cases/objections.js';
import {payment,returnMoney} from '../settlement/moves.js';
import {importBank,rematch} from '../settlement/reconcile.js';
import {closeBooks} from '../settlement/statements.js';
import {activatePlan,discardPlan,draftPlan} from '../services/plans.js';
import {assign,linkObservation,observe,performFollowUp,reviewFollowUp} from '../services/inspection.js';

export function actions(book:Book,ctx:Action,name:string,raw:unknown,people:ReadonlyMap<string,Person>):
{subject:string;result:unknown;history?:unknown} {
  switch(name){
    case 'estate-open': {
      const result=configureEstate(book,ctx,raw);
      return {subject:result.id,result,history:{firstMonth:result.firstMonth}};
    }
    case 'unit-register': {
      const result=registerUnit(book,ctx,raw);
      return {subject:result.id,result,history:{area:result.area,kind:result.kind}};
    }
    case 'unit-toggle': {
      const result=changeAvailability(book,ctx,raw);
      return {subject:result.unit.id,result,history:{enabled:result.unit.enabled,reason:result.reason}};
    }
    case 'title-record': {
      const result=takeTitle(book,ctx,raw,people);
      return {subject:result.tenure.unit,result,history:{tenure:result.tenure.id,from:result.tenure.starts,previous:result.previous}};
    }
    case 'proposal-open': {
      const result=openVote(book,ctx,raw);
      return {subject:result.id,result,history:{effective:result.effective,base:result.baseTariff}};
    }
    case 'proposal-ballot': {
      const result=cast(book,ctx,raw);
      return {subject:result.ballot.proposal,result,history:{voter:result.ballot.voter,choice:result.ballot.choice,prior:result.old}};
    }
    case 'proposal-close': {
      const result=closeVote(book,ctx,raw);
      return {subject:result.proposal.id,result,history:{tariff:result.tariff?.id,totals:result.totals,finding:result.finding}};
    }
    case 'proposal-withdraw': {
      const result=withdrawVote(book,ctx,raw);
      return {subject:result.proposal.id,result,history:{reason:result.reason}};
    }
    case 'proxy-grant': {
      const result=registerProxyGrant(book,ctx,raw,people);
      return {subject:result.proposal,result,history:{grant:result.id,holder:result.holder,grantee:result.grantee,units:result.units}};
    }
    case 'proxy-revoke': {
      const result=revokeProxy(book,ctx,raw);
      return {subject:result.grant.proposal,result,
        history:{grant:result.grant.id,revokedAt:result.grant.revokedAt,claim:result.claim?.id??null}};
    }
    case 'proxy-claim': {
      const result=registerClaim(book,ctx,raw);
      return {subject:result.claim.proposal,result,history:{claim:result.claim.id,grant:result.claim.grant,
        occurredAt:result.claim.occurredAt,receivedAt:result.claim.receivedAt}};
    }
    case 'proxy-adjudicate': {
      const result=adjudicateClaim(book,ctx,raw);
      return {subject:result.claim.proposal,result,history:{claim:result.claim.id,decision:result.claim.state,
        flipped:result.review.flipped,tariff:result.tariffChange?.tariff.id??null}};
    }
    case 'notice-receive': {
      const result=markReceived(book,ctx,raw);
      return {subject:result.tariff,result,history:{notice:result.id,at:result.acknowledgedAt}};
    }
    case 'bill-issue': {
      const result=issue(book,ctx,raw);
      return {subject:result.run.id,result,history:{month:result.run.month,tariff:result.run.tariff,count:result.invoices.length}};
    }
    case 'issue-open': {
      const result=openIssue(book,ctx,raw);
      return {subject:result.invoice,result,history:{id:result.id,amount:result.requested,withheld:result.held}};
    }
    case 'issue-note': {
      const result=addNote(book,ctx,raw);
      return {subject:result.issue,result,history:{note:result.id,classification:result.classification}};
    }
    case 'issue-evidence': {
      const result=linkObservation(book,ctx,raw);
      return {subject:result.issue,result,history:{inspection:result.inspection}};
    }
    case 'issue-conclude': {
      const result=conclude(book,ctx,raw);
      return {subject:result.issue.invoice,result,history:{issue:result.issue.id,result:result.issue.state,amount:result.issue.adjustment}};
    }
    case 'issue-cancel': {
      const result=cancelCase(book,ctx,raw);
      return {subject:result.invoice,result,history:{issue:result.id,reason:result.finding}};
    }
    case 'terms-offer': {
      const result=offerTerms(book,ctx,raw);
      return {subject:result.invoice,result,history:{id:result.id,principal:result.principal,expires:result.expires}};
    }
    case 'terms-accept': {
      const result=acceptTerms(book,ctx,raw);
      return {subject:result.invoice,result,history:{id:result.id,confirmed:result.confirmedAt}};
    }
    case 'terms-decline': {
      const result=closeTerms(book,ctx,raw);
      return {subject:result.invoice,result,history:{id:result.id,why:result.reason}};
    }
    case 'terms-end': {
      const result=endTerms(book,ctx,raw);
      return {subject:result.invoice,result,history:{id:result.id,why:result.reason}};
    }
    case 'reminder-draft': {
      const result=queueReminder(book,ctx,raw);
      return {subject:ctx.actor.estate,result,history:{amount:result.amount,ids:result.items.map(r=>r.id)}};
    }
    case 'reminder-read': {
      const result=readReminder(book,ctx,raw);
      return {subject:result.bill,result,history:{id:result.id,readAt:result.readAt}};
    }
    case 'reminder-withdraw': {
      const result=withdrawReminder(book,ctx,raw);
      return {subject:result.bill,result,history:{id:result.id,reason:result.reason}};
    }
    case 'payment': {
      const result=payment(book,ctx,raw);
      return {subject:result.id,result,history:{amount:result.amount,allocations:result.allocations}};
    }
    case 'refund': {
      const result=returnMoney(book,ctx,raw);
      return {subject:result.refund.invoice,result,history:{refund:result.refund.id,source:result.refund.receipt,amount:result.refund.amount}};
    }
    case 'bank-import': {
      const result=importBank(book,ctx,raw);
      return {subject:ctx.actor.estate,result,history:{ids:result.items.map(v=>v.id),matched:result.matched}};
    }
    case 'bank-match': {
      const result=rematch(book,ctx,raw);
      return {subject:result.id,result,history:{receipt:result.receipt,refund:result.refund,state:result.status}};
    }
    case 'statement-close': {
      const result=closeBooks(book,ctx,raw);
      return {subject:result.id,result,history:{from:result.from,before:result.before,payment:result.payment,refund:result.refund}};
    }
    case 'service-draft': {
      const result=draftPlan(book,ctx,raw);
      return {subject:result.id,result,history:{starts:result.starts,until:result.until,items:result.items.map(v=>v.code)}};
    }
    case 'service-activate': {
      const result=activatePlan(book,ctx,raw);
      return {subject:result.plan.id,result,history:{basis:result.basis}};
    }
    case 'service-discard': {
      const result=discardPlan(book,ctx,raw);
      return {subject:result.plan.id,result,history:{reason:result.reason}};
    }
    case 'inspection-record': {
      const result=observe(book,ctx,raw);
      return {subject:result.id,result,history:{plan:result.plan,unit:result.unit,item:result.item,verdict:result.verdict}};
    }
    case 'followup-assign': {
      const result=assign(book,ctx,raw,people);
      return {subject:result.id,result,history:{source:result.source,handler:result.handledBy,due:result.due}};
    }
    case 'followup-perform': {
      const result=performFollowUp(book,ctx,raw);
      return {subject:result.id,result,history:{at:result.reportedAt,description:result.action}};
    }
    case 'followup-review': {
      const result=reviewFollowUp(book,ctx,raw);
      return {subject:result.id,result,history:{at:result.checkedAt,conclusion:result.conclusion,state:result.state}};
    }
    default:
      throw new RuleError('unknown-action','这个动作未登记',404);
  }
}
