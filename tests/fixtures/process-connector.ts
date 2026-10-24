import { fileURLToPath } from 'node:url';
import { Type } from '@earendil-works/pi-ai';
import { asRecord, asString, ConnectorError, type ProcessConnectorPlugin } from '../../src/connectors/framework/contract.js';

/** A tiny node script standing in for a connector's local program. */
export const PROGRAM = fileURLToPath(new URL('./connector-program.mjs', import.meta.url));

/** A local-process plugin with chat and page resources, running PROGRAM through the framework. */
export const processPlugin: ProcessConnectorPlugin = {
  transport: 'process',
  manifest: {
    id: 'local',
    name: 'Local',
    description: '本机程序',
    version: 1,
    auth: {
      kind: 'local_process',
      fields: [{ key: 'program', label: '程序路径', sensitive: false, required: false }],
      tokenUrl: 'https://local.test/install',
      scopesHint: '',
    },
    process: { command: process.execPath, commandField: 'program', stateEnv: ['DAYUAN_STATE_DIR'] },
    resource: { kind: 'chat', label: '群' },
  },
  verify: async program => {
    const output = await program.run([PROGRAM, 'env']);
    const home = asString(asRecord(asRecord(JSON.parse(output.stdout)).env).HOME);
    return { login: home, principalKey: `local:${home}` };
  },
  listResources: async () => ({
    items: [
      { id: 'chat:1', name: '周会群', private: true, url: '' },
      { id: 'page:1', name: '周报', private: true, url: '' },
    ],
    hasMore: false,
  }),
  readTools: [{
    name: 'local_env',
    label: '读环境',
    description: '读环境',
    effect: 'read',
    parameters: Type.Object({ chat: Type.String() }),
    execute: async (_args, { process: program, repo }) => {
      const output = await program.run([PROGRAM, 'env', repo]);
      return { items: [JSON.parse(output.stdout)], urls: [], truncated: false };
    },
  }, {
    name: 'local_page',
    label: '读页面',
    description: '读页面',
    effect: 'read',
    resource: 'page',
    parameters: Type.Object({ page: Type.String() }),
    execute: async (_args, { repo }) => ({ items: [{ page: repo }], urls: [], truncated: false }),
  }],
  writeTools: [{
    name: 'local_send',
    label: '发消息',
    description: '在群里发消息',
    effect: 'external_send',
    parameters: Type.Object({ chat: Type.String(), text: Type.String() }),
    preview: args => ({ target: asString(asRecord(args).chat), title: '发消息', body: asString(asRecord(args).text) }),
    send: async (_args, { process: program, repo, marker }) => {
      await program.runOnce([PROGRAM, 'env', repo, marker]);
      return { id: marker, url: '' };
    },
    reconcile: async () => undefined,
  }],
};

/** The same program with a QR login (PROGRAM login); it is verified by the `authorized` file the login writes. */
export const loginPlugin: ProcessConnectorPlugin = {
  ...processPlugin,
  manifest: {
    ...processPlugin.manifest,
    id: 'scan',
    name: 'Scan',
    process: { ...processPlugin.manifest.process, login: { args: [PROGRAM, 'login'], qrArgs: qrFile => [qrFile] } },
  },
  verify: async program => {
    const output = await program.run([PROGRAM, 'authorized']);
    if (output.stdout !== 'yes') throw new ConnectorError('needs_reauth', 'Scan 还没有登录');
    return { login: 'scanned-user', principalKey: 'scan:scanned-user' };
  },
};
