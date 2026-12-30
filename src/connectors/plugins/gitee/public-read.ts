import { AppError } from '../../../contracts/domain.js';
import { workLink } from '../../../contracts/work-link.js';
import { articleLink, materialText, MATERIAL_TEXT_LIMIT, type GiteeFile } from '../../../contracts/work-material.js';
import { asRecord, asString, ConnectorError, type ConnectorHttp } from '../../framework/contract.js';
import { createConnectorHttp, type ConnectorFetch } from '../../framework/http.js';
import { giteePlugin } from './index.js';
import { repoPath } from './shared.js';

const MAX_TITLE = 300;
const PUBLIC_READ_FAILED = '无法公开读取这条记录。请检查链接，也可以粘贴有权使用的原文。';

function clip(body: string) {
  return {
    body: body.slice(0, MATERIAL_TEXT_LIMIT).replace(/[\uD800-\uDBFF]$/u, ''),
    truncated: body.length > MATERIAL_TEXT_LIMIT, capturedAt: new Date().toISOString(),
  };
}

async function markdown(http: ConnectorHttp, file: GiteeFile) {
  const base = repoPath(file.resource).base;
  const repository = asRecord(await http.getJson(base));
  if (repository.full_name !== file.resource || repository.private !== false) throw new AppError(PUBLIC_READ_FAILED, 502);
  const path = file.path.split('/').map(encodeURIComponent).join('/');
  const row = asRecord(await http.getJson(base + '/contents/' + path, { ref: file.ref }));
  const title = asString(row.name);
  const content = asString(row.content).replace(/[\r\n]/gu, '');
  if (row.type !== 'file' || row.path !== file.path || title !== file.path.split('/').at(-1) || title.length > MAX_TITLE
    || row.html_url !== file.url || row.encoding !== 'base64' || !content) throw new AppError(PUBLIC_READ_FAILED, 502);
  const bytes = Buffer.from(content, 'base64');
  if (row.size !== bytes.length || bytes.toString('base64') !== content) throw new AppError(PUBLIC_READ_FAILED, 502);
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (!text.trim() || text.includes('\u0000')) throw new AppError(PUBLIC_READ_FAILED, 502);
  return { url: file.url, title, ...clip(materialText(text)) };
}

/** A composer preview only. No grant, connector session, saved credential, comments or model call. */
export async function readPublicGitee(url: string, fetcher: ConnectorFetch) {
  const link = workLink(url) ?? articleLink(url);
  if (!link || link.url !== url || link.connectorId !== 'gitee'
    || (link.kind !== 'issue' && link.kind !== 'pr' && link.kind !== 'article')) {
    throw new AppError('请使用不带参数的 Gitee Issue、PR 或 Markdown 文件链接');
  }
  const http = createConnectorHttp(giteePlugin.manifest, undefined, (input, init) =>
    fetcher(input, { ...init, credentials: 'omit' }));
  try {
    if (link.kind === 'article') return await markdown(http, link);
    const number = url.split('/').at(-1);
    const path = repoPath(link.resource).base + (link.kind === 'issue' ? '/issues/' : '/pulls/') + number;
    const row = asRecord(await http.getJson(path));
    const repo = asRecord(link.kind === 'issue' ? row.repository : asRecord(row.base).repo);
    const title = materialText(asString(row.title));
    const state = asString(row.state);
    if (row.html_url !== url || String(row.number) !== number || repo.private !== false || repo.full_name !== link.resource
      || !title || title.length > MAX_TITLE || !/^[a-z_]{1,32}$/u.test(state)
      || (row.body != null && typeof row.body !== 'string')) {
      throw new AppError(PUBLIC_READ_FAILED, 502);
    }
    const body = materialText(asString(row.body));
    const updatedAt = asString(row.updated_at);
    return {
      url, title, state, ...clip(body),
      ...(updatedAt.length <= 40 && Number.isFinite(Date.parse(updatedAt)) ? { updatedAt } : {}),
    };
  } catch (error) {
    if (error instanceof ConnectorError && error.kind === 'rate_limited') {
      throw new AppError('Gitee 公开接口暂时限流，请稍后再试或粘贴原文。', 429);
    }
    throw new AppError(PUBLIC_READ_FAILED, 502);
  }
}
