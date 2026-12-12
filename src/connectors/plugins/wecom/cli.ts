import { createHash } from 'node:crypto';
import { ConnectorError, type ProcessConnectorPlugin } from '../../framework/contract.js';
import { wecomAccountTools } from './account-tools.js';
import { wecomReadTools, wecomWriteTools } from './cli-tools.js';
import { checkWecomPage, listWecomResources } from './resources.js';
import { wecomIdentity, WECOM_LOGIN_HINT } from './shared.js';

const SCOPES_HINT = [
  '点“扫码登录”。缺少官方组件时，Dailybot 会在支持的平台上请你确认安装，装好后自动继续扫码。',
  'Dailybot 单独保存登录信息。连接后，在助手详情里选择要授权的资料。',
  '此连接不读取聊天记录。机器人只能向最近有往来的会话发消息，每次发送都要你确认。',
].join('');

export const wecomCliPlugin: ProcessConnectorPlugin = {
  transport: 'process',
  manifest: {
    id: 'wecom',
    name: '企业微信',
    description: '读取你授权的文档、表格、邮件、会议、日程和通讯录。机器人发消息前需你确认。',
    version: 1,
    auth: {
      kind: 'local_process',
      fields: [{
        key: 'program',
        label: 'wecom-cli 程序路径（可选）',
        placeholder: '/opt/homebrew/bin/wecom-cli',
        sensitive: false,
        required: false,
      }],
      tokenUrl: 'https://github.com/WecomTeam/wecom-cli',
      scopesHint: SCOPES_HINT,
    },
    process: {
      command: 'wecom-cli',
      commandField: 'program',
      stateEnv: ['WECOM_CLI_CONFIG_DIR'],
      // docs/cli-reference.md: --noninteractive skips the method prompt and uses the QR, --no-browser keeps it from
      // opening a browser, --output-qrcode <PATH> writes the QR as a PNG. The CLI itself waits 5 minutes for the scan.
      login: {
        args: ['auth', 'init'],
        qrArgs: qrFile => ['--noninteractive', '--no-browser', '--output-qrcode', qrFile],
      },
    },
    resource: { kind: 'chat', label: '内容', pasteHint: '最近打开的文档、表格链接或 ID' },
  },
  async verify(program) {
    const checked = await program.run(['auth', 'show', '--status']);
    if (checked.exitCode !== 0) throw new ConnectorError('unavailable', '无法检查企业微信授权，请稍后重新连接');
    const status = checked.stdout.trim();
    if (status === 'unauthorized') throw new ConnectorError('needs_reauth', WECOM_LOGIN_HINT);
    if (status !== 'authorized') {
      throw new ConnectorError('unavailable', '无法确认企业微信 CLI 的授权状态，请确认安装的是官方 wecom-cli');
    }
    const { userid, name, robotId } = await wecomIdentity(program);
    // Official auth show exposes the public robot ID, never its secret; a new robot changes access scope.
    const details = await program.run(['auth', 'show']);
    const botId = /^Bot ID: (\S+)$/mu.exec(details.stdout)?.[1];
    if (details.exitCode !== 0 || !botId) {
      throw new ConnectorError('unavailable', '无法确认企业微信机器人身份，请重新扫码连接');
    }
    const principalKey = createHash('sha256').update(JSON.stringify(['wecom', botId, robotId, userid])).digest('hex');
    return { login: userid, principalKey, ...(name ? { name } : {}) };
  },
  listResources: listWecomResources,
  checkResource: checkWecomPage,
  readTools: [...wecomReadTools, ...wecomAccountTools],
  writeTools: wecomWriteTools,
};
