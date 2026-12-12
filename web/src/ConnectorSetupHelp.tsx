import type { ReactNode, SyntheticEvent } from 'react';
import type { ConnectorCatalogEntry } from '../../src/connectors/framework/service';
import './connector-setup-help.css';

function revealHelp({ currentTarget }: SyntheticEvent<HTMLDetailsElement>) {
  const form = currentTarget.closest('form');
  const target = currentTarget.open ? form?.querySelector('.connector-form-actions') : form;
  target?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  // A short viewport may fit the explanation or the actions but not both. Keep the focused summary visible.
  if (currentTarget.open) currentTarget.querySelector('summary')?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
}

function SetupHelp({ title = '需要哪些权限？', children }: { title?: string; children: ReactNode }) {
  return (
    <details className="connector-setup-help" onToggle={revealHelp}>
      <summary>{title}</summary>
      <dl>{children}</dl>
    </details>
  );
}

const wecomHelp = (
  <SetupHelp title="可用资料与常见问题">
    <dt>可读资料</dt>
    <dd>连接后，为助手选择在线文档、表格、邮箱、会议、日程或通讯录。表格按整个工作簿授权。</dd>
    <dt>找不到文件</dt>
    <dd>只核对最近打开的在线文档和表格。请用同一账号打开文件，选择资料时粘贴原文链接。</dd>
    <dt>权限不足</dt>
    <dd>在企业微信的「工作台 → 智能机器人」里检查对应权限。</dd>
    <dt>发送消息</dt>
    <dd>仅限已授权且与机器人最近有往来的会话。每次发送都要你确认。</dd>
  </SetupHelp>
);

const giteeHelp = (
  <SetupHelp>
    <dt>生成令牌</dt>
    <dd>点「去获取密钥」→「生成新令牌」，按需勾选权限。提交后将令牌粘贴到上方。</dd>
    <dt>账号与仓库</dt>
    <dd>用 <code>user_info</code> 验证账号，用 <code>projects</code> 查看仓库和提交。</dd>
    <dt>读取 PR</dt>
    <dd><code>pull_requests</code> 用于查看合并请求。</dd>
    <dt>处理 Issue</dt>
    <dd><code>issues</code> 包含写入权限。新建 Issue 或发表评论前，助手会请你确认。</dd>
    <dt>找不到仓库</dt>
    <dd>确认账号能访问仓库。连接后，选择资料时可粘贴仓库、Issue 或 PR 链接。授权范围是整个仓库。</dd>
  </SetupHelp>
);

function FeishuHelp({ lark }: { lark: boolean }) {
  return (
    <SetupHelp>
      <dt>应用凭证</dt>
      <dd>按需开通权限并发布，待审核时联系管理员。在「{lark ? 'Credentials & Basic Info' : '凭证与基础信息'}」复制两项凭证。</dd>
      <dt>查看群</dt>
      <dd>开通 <code>im:chat:readonly</code>，将机器人加入目标群。</dd>
      <dt>读群消息</dt>
      <dd>还需 <code>im:message:readonly</code> 和 <code>im:message.group_msg</code>（可读群内所有消息）。</dd>
      <dt>发群消息</dt>
      <dd><code>im:message:send_as_bot</code>。每次发送前都会请你确认。</dd>
      <dt>新版文档</dt>
      <dd><code>docx:document:readonly</code> 用于阅读。列出文档另需 <code>drive:drive:readonly</code>。</dd>
      <dt>知识库链接</dt>
      <dd>
        {lark ? <>另需 <code>wiki:wiki:readonly</code>，应用须加入该知识空间并能查看这篇文档。</>
          : <>另需 <code>wiki:node:read</code>，请给应用这篇文档的查看权限。</>}
        也可直接粘贴已共享的新版文档链接。
      </dd>
      <dt>找不到文档</dt>
      <dd>
        请所有者在「··· → {lark ? 'More → Add Application' : '更多 → 添加文档应用'}」授予阅读权限。
        连接后粘贴同一服务域的新版文档链接。
      </dd>
    </SetupHelp>
  );
}

type Guide = { note?: string; placeholders?: Record<string, string>; help?: ReactNode };

export function setupGuide(entry: ConnectorCatalogEntry, domain?: string): Guide {
  if (entry.login) {
    const note = `用手机上的${entry.name}扫码。如需安装官方组件，会先请你确认。`;
    return entry.id === 'wecom' ? { note: note + '此连接不读取聊天记录。', help: wecomHelp } : { note };
  }
  if (entry.id === 'gitee') return {
    note: '请用 gitee.com 个人设置里的私人令牌。此处不支持企业版的 MCP 企业令牌。',
    placeholders: { token: '粘贴 Gitee 私人令牌' },
    help: giteeHelp,
  };
  if (entry.id === 'feishu') {
    const lark = domain === 'larksuite.com';
    return {
      note: `在${lark ? ' Lark ' : '飞书'}开发者后台创建企业自建应用，启用机器人并发布。飞书和 Lark 的凭证不通用。`,
      placeholders: lark ? { app_secret: '粘贴 Lark 应用的 App Secret' } : undefined,
      help: <FeishuHelp lark={lark} />,
    };
  }
  return {};
}
