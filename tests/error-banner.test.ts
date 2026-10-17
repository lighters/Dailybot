import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ErrorBanner, isConnectionError } from '../web/src/ErrorBanner';

describe('error banner', () => {
  it('recognises lost connections across browsers', () => {
    expect(isConnectionError('Failed to fetch')).toBe(true);
    expect(isConnectionError('Load failed')).toBe(true);
    expect(isConnectionError('NetworkError when attempting to fetch resource.')).toBe(true);
    expect(isConnectionError('请选择 .txt、.md 或 .csv 文本文件')).toBe(false);
  });

  it('offers reconnect with a readable reason only when the connection was lost', () => {
    const lost = renderToStaticMarkup(createElement(ErrorBanner, { message: 'Failed to fetch', onReconnect() {}, onDismiss() {} }));
    expect(lost).toContain('连接不到 Dailybot');
    expect(lost).toContain('重新连接');
    expect(lost).not.toContain('Failed to fetch');
    const fileError = '请选择 .txt、.md 或 .csv 文本文件';
    const local = renderToStaticMarkup(createElement(ErrorBanner, { message: fileError, onReconnect() {}, onDismiss() {} }));
    expect(local).toContain('请选择 .txt、.md 或 .csv 文本文件');
    expect(local).not.toContain('重新连接');
    expect(local).toContain('关闭');
  });
});
