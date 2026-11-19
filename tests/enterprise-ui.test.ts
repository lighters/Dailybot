import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { EnterpriseModel } from '../web/src/EnterpriseModel';

const render = (available: boolean, status: 'connected' | 'disconnected' | 'needs_reauth') =>
  renderToStaticMarkup(createElement(EnterpriseModel, { state: { available, status }, onChanged() {} }));

test('enterprise authorization is opt-in and unavailable configuration has no activation button', () => {
  const unavailable = render(false, 'disconnected');
  expect(unavailable).toContain('未配置');
  expect(unavailable).not.toContain('<input');
  const inactive = render(true, 'disconnected');
  expect(inactive).toContain('未启用');
  expect(inactive).toContain('企业授权码');
  expect(inactive).toContain('验证并启用');
  expect(inactive).toContain('type="password"');
  expect(inactive).toContain('aria-describedby=');
  expect(inactive).toContain('所选资料');
  expect(inactive).not.toContain('停用企业模型');
});

test('fixed authorization explains its temporary limits and direct data destination', () => {
  const html = renderToStaticMarkup(createElement(EnterpriseModel, {
    state: { available: true, status: 'disconnected', mode: 'fixed' }, onChanged() {},
  }));
  expect(html).toContain('临时固定码模式');
  expect(html).toContain('直接发送');
  expect(html).not.toContain('会经过企业授权服务');
});

test('enterprise active and invalid states preserve personal model policy and recovery', () => {
  const active = render(true, 'connected');
  expect(active).toContain('已启用');
  expect(active).toContain('自行配置的模型优先');
  expect(active).toContain('停用企业模型');
  expect(active).not.toContain('<input');
  const invalid = render(true, 'needs_reauth');
  expect(invalid).toContain('授权已失效');
  expect(invalid).toContain('验证并启用');
});

test('模型服务通过设置分组名称和文字状态区分企业授权与重新验证', () => {
  const html = render(true, 'needs_reauth');
  const heading = html.match(/<section[^>]+aria-labelledby="([^"]+)"/u)?.[1];
  expect(heading).toBeTruthy();
  expect(html).toContain(`<h3 id="${heading}">企业授权</h3>`);
  expect(html).toMatch(/class="[^"]*settings-state-tag[^"]*needs_reauth[^"]*">授权已失效/u);
  expect(html.match(/data-slot="button"/gu)).toHaveLength(2);
});
