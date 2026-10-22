import type { AnyConnectorPlugin } from '../framework/contract.js';
import { feishuPlugin } from './feishu/index.js';
import { giteePlugin } from './gitee/index.js';
import { githubPlugin } from './github/index.js';
import { imapPlugin } from './imap/index.js';
import { notionPlugin } from './notion/index.js';
import { dayuanPlugin, wecomCliPlugin } from './wecom/index.js';

/** The built-in connector plugins. Each lives in its own folder and only implements the framework contract. */
export const CONNECTOR_PLUGINS: readonly AnyConnectorPlugin[] = [
  githubPlugin,
  giteePlugin,
  feishuPlugin,
  wecomCliPlugin,
  dayuanPlugin,
  notionPlugin,
  imapPlugin,
];
