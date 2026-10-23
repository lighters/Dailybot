import { renderToStaticMarkup } from 'react-dom/server';
import { MessageContent } from './MessageContent';

const DOCUMENT_STYLE = `
body{font:16px/1.75 system-ui,sans-serif;color:#202b34;max-width:880px;margin:48px auto;padding:0 24px}
header{border-bottom:1px solid #b9c5cc;margin-bottom:24px}h1,h2,h3{line-height:1.35}
table{border-collapse:collapse;width:100%}th,td{border:1px solid #b9c5cc;padding:8px;text-align:left}
pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f4f6f8;padding:16px}blockquote{border-left:3px solid #627c89;padding-left:16px}
a{color:#185d88}p,td{overflow-wrap:anywhere}.notice{border:1px solid #b9c5cc;padding:12px}
@media print{body{margin:0;max-width:none;font-size:11pt}table,pre{break-inside:avoid}a{color:inherit}}
`;

/** The same escaped Markdown as the chat; this fragment keeps headings, tables and sources when pasted. */
export function resultClipboardHtml(content: string): string {
  return renderToStaticMarkup(<MessageContent content={content}/>);
}

type DocumentInput = { title: string; version: number; savedAt: string; content: string; simulated: boolean };

/** Reuse the chat's escaped Markdown renderer; downloaded documents never contain executable model HTML. */
export function resultDocument(input: DocumentInput): string {
  const date = new Date(input.savedAt).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' });
  return '<!doctype html>' + renderToStaticMarkup(
    <html lang="zh-CN">
      <head><meta charSet="utf-8"/><title>{input.title}</title><style>{DOCUMENT_STYLE}</style></head>
      <body>
        <header><h1>{input.title}</h1><p>第 {input.version} 版 · {date}</p></header>
        {input.simulated && <p className="notice">模拟 Provider：未进行真实专业分析</p>}
        <MessageContent content={input.content}/>
      </body>
    </html>,
  );
}
