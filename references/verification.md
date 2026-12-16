# 核验与排障

## 结果判定

仅接受 `approvalNode.nodeId` 与提交记录精确匹配且 `confirmUser` 等于配置的本人 ERP 的回读结果：

- 自动通过：`nodeStatus=2`。
- 自动驳回：`nodeStatus=3`，且 `reason` 完整等于 `当前竞价价格过高，大于当前供货价`。
- 已审批列表未包含已流转节点时继续查询审批详情，不把“列表消失”当作成功。
- 接口失败或无法确认结果时写入 `review`，不自动重提，也不自动清理历史 `review`。

## 看板字段

`owner` 是当前实例 ERP；`dryRun=true` 表示观察模式。`ownedPending` 是本人猎物待办，`approvable` 和 `rejectable` 分别表示符合通过、驳回规则的数量。`approved`、`rejected` 来自本机已确认结果，观察模式不会增加。节省金额只统计自动通过，不包含驳回。

## 观察模式验收

1. 使用无匹配待办的测试 ERP 做启动检查时，应看到 `ownedPending=0`、`approvable=0`、`rejectable=0`。
2. 使用本人 ERP 验收时，只读核对每条记录，不直接发送审批接口。
3. 观察模式下 `dryRun=true`；服务主循环在提交前停止，不调用 `confirmApproval` 或 `rejectApproval`。
4. 正式模式切换前必须停止观察实例，避免沿用旧环境变量。

## 常见问题

- `QUOTE_OWNER_ERP` 未配置：通过 `run.ps1 -OwnerErp '<本人ERP>'` 启动，不直接修改代码写死 ERP。
- 端口已有不同 ERP 或不同模式：不要接管；核实原目录后使用对应 `stop.ps1`。
- 登录态失效：运行 `open-login.mjs`，请用户本人登录，不能绕过权限或复制他人登录态。
- 提交后显示 `review`：人工到审批中心核对真实结果，不重新提交。