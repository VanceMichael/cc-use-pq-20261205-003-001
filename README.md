# 小区物业费办理工作台

在门店式值守工作台办理物业费表决、账单、异议、收退款和资金核对。示例完全使用合成资料。金额按分，面积按百分之一平方米，账期按北京时间的 YYYY-MM。表决比例按基点，于开户时按本地业务规则登记。

## 运行

需要 Node.js 22.16 至 22.x。准备锁定依赖后运行以下命令。

```sh
npm run build
npm start
npm test
npm run acceptance
```

通过 `COMMUNITY_DB` 指定数据库文件，默认 `var/community.sqlite`。通过 `COMMUNITY_PEOPLE` 指定人员文件，默认 `examples/people.json`。监听地址及端口默认为 `127.0.0.1:4000`，可由 `HOST`、`PORT` 修改。
`COMMUNITY_KEYS` 为按人员编号配置的 JSON 对象，每名人员必须使用独立随机密钥。办理时提交 `X-Estate-Actor` 和 `Authorization: Bearer <密钥>`。生产入口可以在应用前配置 TLS。服务只记录实际收款和退款凭据，不向银行发起付款。

## 办理

`GET /health` 返回当前工作台修订。`POST /v1/commands` 接收 `{request,revision,action,data}`。同一人员以相同请求重试会读回原回执。若工作台已被修改，要先刷新再重办。

- 管理人员用 `estate-open` 配置首期与比例，柜台用 `unit-register`、`title-record` 按月登记面积和权属。
- `proposal-open` 固定表决时段及名录。开放期间业主递交电子票，柜台可代录有依据的纸票。复核人员到期后用 `proposal-close` 核对通过条件。
- 部分委托用 `proxy-grant` 登记，须列明适用房屋、委托期限与纸面凭据；`proposal-ballot` 带 `grant` 时只就委托范围内的面积代投。本人就同一房屋的意见优先于代理意见；参加人数对同一业主只计一次，仅有部分代理票而本人未表明总体意见时计参与但不计总体赞同，面积与意见仍按各房屋的有效凭据分别核对。
- 窗口内用 `proxy-revoke` 撤销委托，代理票随即失效。窗口关闭后才收到的撤销依据不能改旧票：柜台用 `proxy-claim`（或关闭后办理 `proxy-revoke`）分别登记撤销发生时点与柜台收到时点，复核人员用 `proxy-adjudicate` 裁决。`proposal-close` 留存冻结时原计票与复核重算结果及是否翻转（`flipped`），可在 `/v1/proposal-review/<复核>` 查询逐房屋凭据。
- 通过的未来价目形成业主告知。业主可读取 `/v1/notices` 并用 `notice-receive` 确认。账务用 `/v1/bill-preview` 预览；`bill-issue` 必须带本期有效价目。复核未办结时仅暂缓有撤销争议的具体房屋，已确认不变价的其他房屋可按有效价目先出同月账；复核结束后只补尚未开具的账单，账单行保留所用价目编号可查，已开账单不重复开具。
- 业主可用 `issue-open`、`issue-note`、`issue-evidence` 补充异议。未决金额不再催缴，独立复核用 `issue-conclude` 录已确认决定。
- `payment` 可将同一收款分配到同一业主的多张账单。`refund` 引用原收款及账单。分期方案由账务提出，业主根据当前余额确认。柜台提醒以实际到期份额为准。
- `bank-import` 接受本期的合成到账或已退流水，`bank-match` 补核已有柜台凭单。`statement-close` 冻结闭开区间内的往来。
- 两岗确认服务计划后方可观察。`inspection-record` 登记实际现场发现；分办、回报、再核验各自留据。

常用公开给已认证人员的查询包括 `/v1/home`、`/v1/invoices`、`/v1/invoice/<账单>`、`/v1/proposal/<议案>`、`/v1/issue/<异议>`、`/v1/terms/<账单>`、`/v1/payment/<收款>`、`/v1/statement/<对账>`。值守人员可用 `/v1/proposal-review/<复核>`、`/v1/collection-desk`、`/v1/aging`、`/v1/cash-exposure`、`/v1/service-scorecard` 与 `/v1/history` 核对进度。流水查询的上界 `until` 不包含在范围内。可运行的业务请求见 `tests/acceptance.ts`。