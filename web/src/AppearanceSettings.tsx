import { useEffect, useRef, useState } from 'react';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { FileInput, FileInputDropzone, FileInputTrigger } from '@ui-sdk/react/file-input';
import { Textarea } from '@ui-sdk/react/textarea';
import { SegmentedControl, SegmentedControlItem } from '@ui-sdk/react/segmented-control';
import { Toggle } from '@ui-sdk/react/toggle';
import { Icon } from './icons';
import { SettingsButton } from './SettingsButton';
import { useSettingsHooks } from './settings-context';
import { appearancePalettes, readAppearance, selectedPalette, THEME_LABELS, THEMES, type AppearancePreferences } from './theme';
import { DEFAULT_PALETTE_ID, PALETTE_LIMITS, exportPalette, importPalette, type ThemePalette } from './theme-palettes';
import './appearance.css';

type Editor = { kind: 'create' | 'edit'; palette: ThemePalette } | { kind: 'import' };
const UNSAVED = '本次已应用，但浏览器未能保存；刷新后需要重新选择。';
const IMPORT_DESCRIPTION = '选择从 Dailybot 导出的 JSON 文件，或直接粘贴主题内容。文件只在当前设备读取。';
const MODES = ['light', 'dark'] as const;

function LayoutPreview({ mode }: { mode: 'system' | 'light' | 'dark' }) {
  return (
    <span className={`appearance-layout appearance-layout-${mode}`} aria-hidden="true">
      <span className="appearance-mini-rail"><i/><i/><i/></span>
      <span className="appearance-mini-chat"><i/><i/><i/><span className="appearance-mini-composer"><i/></span></span>
      <span className="appearance-mini-panel"><i/><i/><i/></span>
    </span>
  );
}

export function AppearanceSettings() {
  const hooks = useSettingsHooks();
  const [editor, setEditor] = useState<Editor>();
  const [notice, setNotice] = useState('');
  const [deleting, setDeleting] = useState<string>();
  const openerId = useRef<string | undefined>(undefined);
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (editor) content.current?.querySelector<HTMLElement>('h3')?.focus();
    else if (openerId.current) document.getElementById(openerId.current)?.focus();
  }, [editor]);
  const palettes = appearancePalettes(hooks.appearance);
  function update(next: AppearancePreferences, message: string) {
    setNotice(hooks.onAppearance(next) ? message : UNSAVED);
  }
  function openEditor(next: Editor) {
    openerId.current = next.kind === 'edit' ? `appearance-edit-${next.palette.id}` : `appearance-${next.kind}`;
    setNotice('');
    setEditor(next);
  }
  function save(palette: ThemePalette) {
    const existing = hooks.appearance.custom.some(item => item.id === palette.id);
    const latestCount = Math.max(hooks.appearance.custom.length, readAppearance().custom.length);
    if (!existing && latestCount >= PALETTE_LIMITS.customCount) {
      throw new Error(`最多保存 ${PALETTE_LIMITS.customCount} 个自定义主题，请先删除一个主题。`);
    }
    const custom = hooks.appearance.custom.filter(item => item.id !== palette.id);
    update({ light: palette.id, dark: palette.id, custom: [...custom, palette] }, `已应用「${palette.name}」的浅色与深色配色。`);
    setEditor(undefined);
  }
  function remove(palette: ThemePalette) {
    const next = { ...hooks.appearance, custom: hooks.appearance.custom.filter(item => item.id !== palette.id) };
    for (const mode of MODES) if (next[mode] === palette.id) next[mode] = DEFAULT_PALETTE_ID;
    update(next, `已删除「${palette.name}」，引用它的配色已恢复为 Dailybot。`);
    setDeleting(undefined);
    content.current?.querySelector<HTMLElement>('#appearance-themes-title')?.focus();
  }
  function download(palette: ThemePalette) {
    const url = URL.createObjectURL(new Blob([exportPalette(palette)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'dailybot-theme.json';
    link.click();
    URL.revokeObjectURL(url);
    setNotice(`已导出「${palette.name}」。`);
  }
  const full = hooks.appearance.custom.length >= PALETTE_LIMITS.customCount;
  return (
    <div className="appearance-settings" ref={content}>
      {editor ? (
        <>
          <SettingsButton className="appearance-back" onClick={() => setEditor(undefined)}>
            <Icon name="back"/>返回外观
          </SettingsButton>
          {editor.kind === 'import' ? (
            <ThemeImport onSave={save} onCancel={() => setEditor(undefined)}/>
          ) : (
            <ThemeEditor
              key={editor.palette.id}
              palette={editor.palette}
              editing={editor.kind === 'edit'}
              onSave={save}
              onCancel={() => setEditor(undefined)}
            />
          )}
        </>
      ) : (
        <>
          <section className="settings-group">
            <h3>配色模式</h3>
            <SegmentedControl
              className="appearance-modes"
              aria-label="配色模式"
              value={hooks.theme}
              onValueChange={value => {
                const theme = THEMES.find(item => item === value);
                if (theme) setNotice(hooks.onTheme(theme) ? `已切换为${THEME_LABELS[theme]}。` : UNSAVED);
              }}
            >
              {THEMES.map(theme => (
                <SegmentedControlItem key={theme} value={theme}>
                  <LayoutPreview mode={theme}/>
                  <span>{THEME_LABELS[theme]}</span>
                  <span className="appearance-mode-check" aria-hidden="true">✓</span>
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
          </section>
          <section className="settings-group">
            <div className="appearance-section-heading">
              <div>
                <h3 id="appearance-themes-title" tabIndex={-1}>主题</h3>
                <p>浅色和深色可以分别搭配。选择后即时生效，只保存在当前设备。</p>
              </div>
              <div className="appearance-actions">
                <SettingsButton id="appearance-create" disabled={full} onClick={() => openEditor({
                  kind: 'create',
                  palette: {
                    id: `custom-${crypto.randomUUID()}`,
                    name: '',
                    light: selectedPalette(hooks.appearance, 'light').light,
                    dark: selectedPalette(hooks.appearance, 'dark').dark,
                  },
                })}>
                  <Icon name="plus"/>创建主题
                </SettingsButton>
                <SettingsButton id="appearance-import" disabled={full} onClick={() => openEditor({ kind: 'import' })}>
                  <Icon name="download"/>导入主题
                </SettingsButton>
              </div>
            </div>
            {full && <p className="settings-note">最多保存 {PALETTE_LIMITS.customCount} 个自定义主题，删除一个后可以继续添加。</p>}
            <div className="appearance-theme-grid">
              {palettes.map(palette => {
                const custom = hooks.appearance.custom.some(item => item.id === palette.id);
                return (
                  <article className="appearance-theme-card" key={palette.id}>
                    <div className="appearance-swatches">
                      {MODES.map(mode => (
                        <Toggle
                          key={mode}
                          className="appearance-swatch"
                          aria-label={`${mode === 'light' ? '浅色' : '深色'}使用${palette.name}`}
                          pressed={hooks.appearance[mode] === palette.id}
                          onPressedChange={(pressed, details) => {
                            if (!pressed) { details.cancel(); return; }
                            update({ ...hooks.appearance, [mode]: palette.id },
                              `${mode === 'light' ? '浅色' : '深色'}已使用「${palette.name}」。`);
                          }}
                        >
                          <span
                            className="appearance-orb"
                            style={{
                              background: `radial-gradient(circle at 68% 28%,
                                ${palette[mode].accent}, ${palette[mode].background} 78%)`,
                            }}
                            aria-hidden="true"
                          />
                          <span className="appearance-swatch-label">{mode === 'light' ? '浅色' : '深色'}</span>
                          <span className="appearance-swatch-check" aria-hidden="true">✓</span>
                        </Toggle>
                      ))}
                    </div>
                    <div className="appearance-card-footer">
                      <SettingsButton
                        className="appearance-apply"
                        aria-label={`浅深都使用${palette.name}`}
                        onClick={() => update({ ...hooks.appearance, light: palette.id, dark: palette.id },
                          `浅色与深色都已使用「${palette.name}」。`)}
                      >
                        {palette.name}
                      </SettingsButton>
                      <SettingsButton className="appearance-icon" aria-label={`导出${palette.name}`} onClick={() => download(palette)}>
                        <Icon name="download"/>
                      </SettingsButton>
                    </div>
                    {custom && <div className="appearance-custom-actions">
                      <SettingsButton id={`appearance-edit-${palette.id}`} onClick={() => openEditor({ kind: 'edit', palette })}>
                        编辑{palette.name}
                      </SettingsButton>
                      <SettingsButton onClick={() => setDeleting(deleting === palette.id ? undefined : palette.id)}>
                        {deleting === palette.id ? '保留主题' : `删除${palette.name}`}
                      </SettingsButton>
                      {deleting === palette.id && (
                        <SettingsButton className="danger" onClick={() => remove(palette)}>确认删除{palette.name}</SettingsButton>
                      )}
                    </div>}
                  </article>
                );
              })}
            </div>
          </section>
        </>
      )}
      {notice && <p className="settings-note appearance-notice" role="status">{notice}</p>}
    </div>
  );
}

function ThemeEditor({ palette, editing, onSave, onCancel }: {
  palette: ThemePalette;
  editing: boolean;
  onSave: (palette: ThemePalette) => void;
  onCancel: () => void;
}) {
  const hooks = useSettingsHooks();
  const [draft, setDraft] = useState(palette);
  const [error, setError] = useState('');
  useEffect(() => {
    try {
      const preview = importPalette(JSON.stringify({ version: 1, ...draft, name: draft.name || '配色预览' }), draft.id);
      hooks.onPreview(preview);
    } catch {
      // An incomplete color stays in the draft; the saved palette continues to render.
      hooks.onPreview(undefined);
    }
    return () => hooks.onPreview(undefined);
  }, [draft, hooks.onPreview]);
  function submit() {
    try {
      onSave(importPalette(JSON.stringify({ version: 1, ...draft }), draft.id));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '主题配色无效，请检查后重试。');
    }
  }
  return (
    <form className="appearance-editor" onSubmit={event => { event.preventDefault(); submit(); }}>
      <h3 tabIndex={-1}>{editing ? '编辑主题' : '创建主题'}</h3>
      <p className="settings-note">从当前配色开始调整，修改会即时预览；保存后才会记住，取消恢复原主题。</p>
      <Field>
        <FieldLabel>主题名称</FieldLabel>
        <Input value={draft.name} maxLength={PALETTE_LIMITS.name} onValueChange={name => setDraft({ ...draft, name })}/>
      </Field>
      <div className="appearance-editor-colors">
        {MODES.map(mode => (
          <section key={mode} className="settings-card appearance-color-fields">
            <h4>{mode === 'light' ? '浅色配色' : '深色配色'}</h4>
            {(['background', 'accent'] as const).map(key => (
              <Field key={key}>
                <FieldLabel>{mode === 'light' ? '浅色' : '深色'}{key === 'background' ? '背景色' : '强调色'}</FieldLabel>
                <div className="appearance-color-input">
                  <span style={{ backgroundColor: /^#[\da-f]{6}$/iu.test(draft[mode][key]) ? draft[mode][key] : 'transparent' }}/>
                  <Input
                    value={draft[mode][key]}
                    maxLength={7}
                    spellCheck={false}
                    onValueChange={value => setDraft({ ...draft, [mode]: { ...draft[mode], [key]: value } })}
                  />
                </div>
                <FieldDescription>输入 # 开头的六位颜色值</FieldDescription>
              </Field>
            ))}
          </section>
        ))}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="appearance-editor-actions">
        <SettingsButton onClick={onCancel}>取消</SettingsButton>
        <SettingsButton type="submit" className="primary">保存并应用</SettingsButton>
      </div>
    </form>
  );
}

function ThemeImport({ onSave, onCancel }: { onSave: (palette: ThemePalette) => void; onCancel: () => void }) {
  const [json, setJson] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  const readVersion = useRef(0);
  const selectedReadVersion = useRef(0);
  const pendingRead = useRef(false);
  useEffect(() => {
    const file = files[0];
    if (!file) return;
    const version = selectedReadVersion.current;
    let active = true;
    const current = () => active && version === readVersion.current;
    void file.text().then(value => {
      if (current()) { setJson(value); setError(''); }
    }).catch(() => {
      if (current()) setError('没能读取主题文件，请重新选择或粘贴内容。');
    }).finally(() => {
      if (current()) { pendingRead.current = false; setReading(false); }
    });
    return () => { active = false; };
  }, [files]);
  function changeText(value: string) {
    readVersion.current += 1;
    pendingRead.current = false;
    setReading(false);
    setJson(value);
  }
  function submit() {
    if (pendingRead.current) { setError('正在读取主题文件，请稍候。'); return; }
    try {
      onSave(importPalette(json, `custom-${crypto.randomUUID()}`));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '没能导入主题，请检查内容。');
    }
  }
  return (
    <form className="appearance-editor" onSubmit={event => { event.preventDefault(); submit(); }}>
      <h3 tabIndex={-1}>导入主题</h3>
      <FileInput
        aria-label="主题文件"
        accept=".json"
        maxSize={PALETTE_LIMITS.importBytes}
        value={files}
        onValueChange={next => {
          readVersion.current += 1;
          selectedReadVersion.current = readVersion.current;
          pendingRead.current = next.length > 0;
          setReading(pendingRead.current);
          setJson('');
          setError('');
          setFiles(next);
        }}
        onReject={() => {
          readVersion.current += 1;
          pendingRead.current = false;
          setReading(false);
          setError('请选择不超过 16 KiB 的 JSON 主题文件。');
        }}
      >
        <FileInputDropzone className="appearance-file-dropzone">
          <FileInputTrigger className="settings-button">选择主题文件</FileInputTrigger>
          <span>{files[0]?.name ?? '也可以将文件拖到这里'}</span>
        </FileInputDropzone>
      </FileInput>
      <Field>
        <FieldLabel>主题 JSON</FieldLabel>
        <Textarea rows={12} value={json} maxLength={PALETTE_LIMITS.importBytes} onValueChange={changeText} spellCheck={false}/>
        <FieldDescription>{IMPORT_DESCRIPTION}</FieldDescription>
      </Field>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="appearance-editor-actions">
        <SettingsButton onClick={onCancel}>取消</SettingsButton>
        <SettingsButton type="submit" className="primary" disabled={reading} aria-busy={reading || undefined}>
          {reading ? '正在读取主题文件…' : '导入并应用'}
        </SettingsButton>
      </div>
    </form>
  );
}
