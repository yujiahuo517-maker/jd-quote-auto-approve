---
name: jd-quote-auto-approve
description: 部署和维护京东京喜报价采纳本机自动化与实时看板。用户要求安装、分享、启用或巡检报价自动采纳、高于已采纳采购价自动驳回、quote-auto-approve 服务时使用。仅处理 approvalType=10 且 preyId 为当前用户本人 ERP 的待办，不扩展到其他审批类别。
---

# 报价自动审批与实时看板

## 确认授权边界

先取得当前用户对本人 ERP 和自动审批的明确授权，不使用技能作者或他人的 ERP，不根据当前审批人推断猎物归属。

- 仅处理 `approvalType=10`、`nodeStatus=1`、`preyId=<本人ERP>` 的报价采纳待办，不限当前审批人。
- 当前报价严格低于 `minAdoptPrice` 时自动通过；区间以 `minAdoptPrice` 为比较基准。
- 当前报价严格高于 `minAdoptPrice` 时自动驳回，原因固定为 `当前竞价价格过高，大于当前供货价`。
- 价格相同、字段异常、其他猎物 ERP 和其他审批类别均不处理。
- 不修改规则以处理同价或上涨通过，不自动重提或清理 `review` 记录。

## 部署独立实例

1. 将本 Skill 目录记为 `$skillDir`，运行离线规则测试：

   ```powershell
   node "$skillDir\scripts\test-rule.cjs"
   ```

2. 安装新的本机实例，避免覆盖已有配置：

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File "$skillDir\scripts\install.ps1" -Destination "$env:USERPROFILE\.joycode\quote-auto-approve"
   $app = "$env:USERPROFILE\.joycode\quote-auto-approve"
   ```

3. 确认本机有 Node.js 和全局 `@jd/webcli`，打开审批中心让用户完成本人内网登录：

   ```powershell
   node "$app\open-login.mjs"
   ```

   遇到登录或权限问题立即提示用户，不绕过认证，不读取、打印或保存 Cookie。

4. 先启动观察模式，仅读取待办，不提交通过或驳回：

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File "$app\run.ps1" -OwnerErp '<本人ERP>' -DryRun -OpenDashboard
   ```

5. 请求 `http://127.0.0.1:17841/api/state`，确认 `owner` 为本人 ERP、`dryRun=true`，并核对 `ownedPending`、`approvable`、`rejectable`、各记录的 `action` 和 `skipReason`。需要价格样本时使用 `references/verification.md`。

6. 仅在用户查看观察结果并明确同意正式启用后，停止观察实例并启动正式模式：

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File "$app\stop.ps1"
   powershell -NoProfile -ExecutionPolicy Bypass -File "$app\run.ps1" -OwnerErp '<本人ERP>' -OpenDashboard
   ```

## 监控与恢复

- 每 10 秒扫描待办，网页每 2 秒刷新；提交前重新读取待办并逐项核对标识、价格和归属。
- 提交后回读审批详情及已审批列表，只有明确确认成功才计入 `approved` 或 `rejected`；否则记录 `review`，等待人工核查。
- 服务异常时先检查 `/api/state` 和本机日志，再使用原目录 `run.ps1` 恢复；不得重复启动不同 ERP 或不同模式的实例。
- 电脑重启、Chrome 关闭或内网登录过期后，重新打开登录页并恢复服务。
- 保持 `state.json`、`outcomes.json`、`events.ndjson`、`connection.json`、截图和日志在本机，不上传 GitHub 或在线看板。