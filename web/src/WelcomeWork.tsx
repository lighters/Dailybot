import { useState } from 'react';
import { Icon } from './icons';
import { SettingsButton } from './SettingsButton';
import { workExamples as examples } from './starters';
import type { WorkTask } from './work-setup';

type ExampleProps = { onPrepare: (draft: string) => void; hasDraft: boolean; onTask?: (task: WorkTask) => void };

/** Entirely local, fixed examples. Only the input material goes into the editable prompt. */
export function WorkPreview({ onPrepare, hasDraft, onTask }: ExampleProps) {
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
        {onTask ? <SettingsButton className="work-choose"
          onClick={() => onTask({ name: item.name, prompt: item.request, kind: item.kind })}>
          选应用资料
        </SettingsButton> : <span>发送前可改草稿</span>}
        <SettingsButton onClick={() => onPrepare(hasDraft ? item.request : `${item.request}\n\n${item.field}`)}>
          {hasDraft ? '只追加要求' : '用我的材料'}
        </SettingsButton>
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
