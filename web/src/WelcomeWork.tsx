import { useState } from 'react';
import { Icon } from './icons';
import { SettingsButton } from './SettingsButton';
import './app-mark.css';
import './welcome-work.css';

const examples = [
  {
    name: '会议纪要',
    material: '周五开放试用。小林周三前改完引导页，培训由谁负责还没定。',
    request: '请把会议记录整理成决定和行动项。写清负责人、截止时间和待核问题。',
    output: ['周五开放试用', '小林周三前改完引导页', '待核 · 谁负责培训？'],
  },
  {
    name: '研发周报',
    material: '搜索改版已合并，周四发布。导出功能还在等接口联调。',
    request: '请根据下面的进展起草研发周报，区分已完成、待发布和阻塞的工作。',
    output: ['搜索改版已合并', '计划周四发布', '阻塞 · 导出功能待联调'],
  },
  {
    name: '群聊摘要',
    material: '小周提议周一评审。大家最后定在周二，材料由小夏提前发。',
    request: '请提炼这段群聊的最终决定和待办，标明与早先提议的区别。',
    output: ['评审定在周二', '小夏提前发材料', '周一是提议，未采用'],
  },
] as const;

type ExampleProps = { onPrepare: (draft: string) => void; hasDraft: boolean };

/** Entirely local, fixed examples. Only the input material goes into the editable prompt. */
export function WorkPreview({ onPrepare, hasDraft }: ExampleProps) {
  const [current, setCurrent] = useState(0);
  const item = examples[current];
  return (
    <section className="work-preview" aria-label="第一份任务示例">
      <div className="work-examples" role="group" aria-label="选择示例">
        {examples.map((example, index) => (
          <button
            type="button"
            key={example.name}
            aria-pressed={index === current}
            onClick={() => setCurrent(index)}
          >{example.name}</button>
        ))}
      </div>
      <div className="work-sample" aria-live="polite">
        <div className="work-sample-input">
          <span>示例原文</span>
          <p>{item.material}</p>
        </div>
        <div className="work-sample-output">
          <span>整理示例</span>
          <ul>{item.output.map(line => <li key={line}><Icon name="check"/>{line}</li>)}</ul>
        </div>
      </div>
      <div className="work-prepare">
        <span>可先改草稿，发送前再连接模型</span>
        <SettingsButton
          onClick={() => onPrepare(`${item.request}\n\n示例材料\n${item.material}`)}
        >{hasDraft ? '追加示例' : '用示例起草'}</SettingsButton>
      </div>
    </section>
  );
}

const sources = [
  ['wecom', '企业微信'],
  ['feishu', '飞书'],
  ['gitee', 'Gitee'],
] as const;

export function WelcomeSources({ onOpen }: { onOpen: (id?: string) => void }) {
  return (
    <div className="welcome-sources" role="group" aria-label="从工作应用开始">
      {sources.map(([id, name]) => (
        <button key={id} type="button" data-welcome-app={id} onClick={() => onOpen(id)}>
          <span className="app-mark" data-app={id} aria-hidden="true"/>{name}
        </button>
      ))}
      <button type="button" className="welcome-market" onClick={() => onOpen()}>
        更多插件<Icon name="forward"/>
      </button>
    </div>
  );
}
