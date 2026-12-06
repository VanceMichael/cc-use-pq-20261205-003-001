export type Role='manager'|'clerk'|'reviewer'|'cashier'|'resident';
export type UnitKind='home'|'shop';
export type Decision='approve'|'reject'|'abstain';
export type PayMethod='card'|'transfer'|'cash';

export interface Person {
  id:string;
  role:Role;
  estate:string;
}
export interface Action {
  actor:Person;
  at:number;
  request:string;
}
export interface Estate {
  id:string;
  label:string;
  firstMonth:string;
  homeRate:number;
  shopRate:number;
  quorumBps:number;
  approvalBps:number;
  collectionDay:number;
}
export interface Unit {
  id:string;
  estate:string;
  alias:string;
  area:number;
  kind:UnitKind;
  enabled:boolean;
}
export interface Tenure {
  id:string;
  estate:string;
  unit:string;
  holder:string;
  starts:string;
  ends:string|null;
  recordedAt:number;
  proof:string;
}
export interface Elector {
  holder:string;
  scope:string[];
  area:number;
}
export interface Proposal {
  id:string;
  estate:string;
  subject:string;
  by:string;
  phase:'open'|'rejected'|'confirmed'|'withdrawn';
  baseTariff:string;
  effective:string;
  starts:number;
  closes:number;
  homeRate:number;
  shopRate:number;
  electorate:Elector[];
  quorumBps:number;
  approvalBps:number;
  confirmedBy:string|null;
  completedAt:number|null;
}
export type BallotSource='self'|'proxy';
export interface Ballot {
  id:string;
  proposal:string;
  voter:string;
  holder:string;
  grantee:string|null;
  grant:string|null;
  choice:Decision;
  at:number;
  count:number;
  evidence:string|null;
  source:BallotSource;
  scope:string[];
}
export interface ProxyGrant {
  id:string;
  estate:string;
  proposal:string;
  holder:string;
  grantee:string;
  units:string[];
  starts:number;
  ends:number;
  grantedAt:number;
  recordedAt:number;
  evidence:string;
  revokedAt:number|null;
  revokeRecordedAt:number|null;
  revokeEvidence:string|null;
}
export type ClaimState='pending'|'accepted'|'rejected';
export interface ProxyClaim {
  id:string;
  estate:string;
  proposal:string;
  grant:string;
  recordedBy:string;
  occurredAt:number;
  receivedAt:number;
  evidence:string;
  state:ClaimState;
  decidedAt:number|null;
  decidedBy:string|null;
  basis:string|null;
}
export interface TallySnapshot {
  electors:number;
  totalArea:number;
  attended:number;
  attendedArea:number;
  approves:number;
  approvedArea:number;
  rejects:number;
  abstains:number;
  quorum:boolean;
  approval:boolean;
  confirmed:boolean;
}
export interface BallotReview {
  id:string;
  estate:string;
  proposal:string;
  closedAt:number;
  original:TallySnapshot;
  recomputed:TallySnapshot|null;
  flipped:boolean;
  settledAt:number|null;
}
export interface Tariff {
  id:string;
  estate:string;
  after:string;
  proposal:string|null;
  homeRate:number;
  shopRate:number;
  announcedAt:number;
  rescindedAt:number|null;
}
export interface Notice {
  id:string;
  estate:string;
  holder:string;
  tariff:string;
  sequence:number;
  units:string[];
  at:number;
  acknowledgedAt:number|null;
}
export interface BillLine {
  id:string;
  category:'service';
  tariff:string;
  area:number;
  rate:number;
  amount:number;
}
export interface Invoice {
  id:string;
  batch:string;
  estate:string;
  unit:string;
  month:string;
  holder:string;
  tenure:string;
  amount:number;
  lines:BillLine[];
  issuedAt:number;
  dueAt:number;
}
export interface Issue {
  id:string;
  estate:string;
  unit:string;
  invoice:string;
  holder:string;
  by:string;
  reason:string;
  filedAt:number;
  requested:number;
  held:number;
  state:'open'|'affirmed'|'adjusted'|'withdrawn';
  decidedAt:number|null;
  decisionBy:string|null;
  adjustment:number;
  finding:string|null;
}
export interface Allocation {
  invoice:string;
  amount:number;
}
export interface Receipt {
  id:string;
  estate:string;
  holder:string;
  channel:PayMethod;
  reference:string;
  amount:number;
  allocations:Allocation[];
  at:number;
  by:string;
}
export interface Credit {
  id:string;
  estate:string;
  issue:string;
  invoice:string;
  amount:number;
  at:number;
  by:string;
}
export interface Refund {
  id:string;
  estate:string;
  receipt:string;
  invoice:string;
  holder:string;
  amount:number;
  reference:string;
  at:number;
  by:string;
}
export interface BillingRun {
  id:string;
  estate:string;
  month:string;
  invoices:string[];
  tariff:string;
  amount:number;
  at:number;
}
export interface StatementEntry {
  bill:string;
  holder:string;
  gross:number;
  collected:number;
  credited:number;
  refunded:number;
  due:number;
  surplus:number;
  openHeld:number;
}
export interface Statement {
  id:string;
  estate:string;
  before:number;
  from:number;
  rows:StatementEntry[];
  payment:number;
  refund:number;
  credit:number;
  frozenAt:number;
  by:string;
}
export interface CaseNote {
  id:string;
  estate:string;
  issue:string;
  at:number;
  by:string;
  classification:'communication'|'evidence';
  content:string;
}
export interface BankEntry {
  id:string;
  estate:string;
  channel:PayMethod;
  reference:string;
  receipt:string|null;
  refund:string|null;
  status:'matched'|'pending'|'difference';
  direction:'in'|'out';
  amount:number;
  reason:string|null;
  arrivedAt:number;
  matchedAt:number|null;
}
export interface ServicePlan {
  id:string;
  estate:string;
  title:string;
  starts:string;
  until:string;
  items:Array<{code:string; frequency:number; zone:'public'|'home'|'shop'; description:string}>;
  by:string;
  activatedAt:number|null;
  reviewer:string|null;
  closedAt:number|null;
}

export interface Inspection {
  id:string;
  estate:string;
  plan:string;
  item:string;
  month:string;
  unit:string|null;
  occurred:number;
  reporter:string;
  observation:string;
  verdict:'passed'|'deficient';
  supersedes:string|null;
  at:number;
}

export interface FollowUp {
  id:string;
  estate:string;
  source:string;
  handledBy:string;
  due:number;
  state:'open'|'performed'|'closed'|'reopened';
  action:string|null;
  reportedAt:number|null;
  reviewedBy:string|null;
  checkedAt:number|null;
  conclusion:string|null;
}

export interface IssueLink {
  id:string;
  estate:string;
  issue:string;
  inspection:string;
  person:string;
  at:number;
}

export interface Agreement {
  id:string;
  estate:string;
  holder:string;
  invoice:string;
  portions:Array<{by:number;amount:number}>;
  principal:number;
  startingNet:number;
  proposedBy:string;
  expires:number;
  state:'offered'|'active'|'annulled';
  confirmedAt:number|null;
  reason:string|null;
}
export interface Reminder {
  id:string;
  estate:string;
  holder:string;
  bill:string;
  asOf:number;
  due:number;
  installment:string|null;
  state:'available'|'read'|'withdrawn';
  readAt:number|null;
  withdrawnAt:number|null;
  reason:string|null;
}

export interface Models {
  agreements:Agreement;
  reminders:Reminder;
  servicePlans:ServicePlan;
  inspections:Inspection;
  followUps:FollowUp;
  issueLinks:IssueLink;
  estates:Estate;
  units:Unit;
  tenures:Tenure;
  proposals:Proposal;
  ballots:Ballot;
  proxyGrants:ProxyGrant;
  proxyClaims:ProxyClaim;
  ballotReviews:BallotReview;
  tariffs:Tariff;
  notices:Notice;
  invoices:Invoice;
  issues:Issue;
  receipts:Receipt;
  credits:Credit;
  refunds:Refund;
  billingRuns:BillingRun;
  statements:Statement;
  notes:CaseNote;
  bank:BankEntry;
}
export type Bucket=keyof Models;
export interface Event {
  sequence:number;
  revision:number;
  actor:string;
  subject:string;
  estate:string;
  action:string;
  at:number;
  data:unknown;
}
