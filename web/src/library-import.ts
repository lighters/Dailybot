import { LIBRARY_DOCUMENT_BYTES, LIBRARY_DOCUMENT_CHARACTERS } from '../../src/contracts/library-context';
import type { LibraryDocument } from '../../src/contracts/domain';

export const DOCUMENT_KINDS: Record<LibraryDocument['kind'], string> = { pdf: 'PDF', docx: 'Word' };
export function documentSummary(document: LibraryDocument): string {
  const parts = [DOCUMENT_KINDS[document.kind]];
  if (document.pages !== undefined) parts.push(`${document.pages} 页`);
  parts.push(`${document.characters.toLocaleString('en-US')} 字`);
  if (document.truncated) parts.push(`只保留前 ${LIBRARY_DOCUMENT_CHARACTERS.toLocaleString('en-US')} 字`);
  return parts.join(' · ');
}

const LIBRARY_FILE_BYTES = 64 * 1024;
const LIBRARY_FILE_CHARACTERS = 12000;
type LibraryTextImport = { fileName: string; content: string };
/** PDF and Word files are parsed by the server; the browser only checks the type and size. */
export type LibraryDocumentImport = { fileName: string; kind: 'pdf' | 'docx'; bytes: string };
export type LibraryImport = LibraryTextImport | LibraryDocumentImport;

function documentKind(fileName: string): 'pdf' | 'docx' | undefined {
  const match = /\.(pdf|docx)$/i.exec(fileName);
  return match ? (match[1].toLowerCase() as 'pdf' | 'docx') : undefined;
}

export function validateLibraryFile(fileName: string, size: number): void {
  if (documentKind(fileName)) {
    if (size > LIBRARY_DOCUMENT_BYTES) throw new Error('文件超过 8 MiB，请拆分后再导入');
    return;
  }
  if (!/\.(txt|md|csv)$/i.test(fileName)) throw new Error('请选择 .txt、.md、.csv 文本文件，或 .pdf、.docx 文档');
  if (size > LIBRARY_FILE_BYTES) throw new Error('文件超过 64 KiB，请缩小后再导入');
}

function base64(bytes: ArrayBuffer): string {
  const view = new Uint8Array(bytes);
  let binary = '';
  // 32 KiB chunks keep the call-stack small on large files.
  for (let offset = 0; offset < view.length; offset += 0x8000) {
    binary += String.fromCharCode(...view.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

export function decodeLibraryFile(fileName: string, bytes: ArrayBuffer): LibraryTextImport {
  validateLibraryFile(fileName, bytes.byteLength);
  let content: string;
  try {
    content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error('文件不是有效的 UTF-8 文本，请转换编码后再导入');
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(content)) throw new Error('文件包含二进制或不支持的控制字符');
  if (!content.trim()) throw new Error('文件没有可导入的文本内容');
  if (content.length > LIBRARY_FILE_CHARACTERS) throw new Error('文本超过 12,000 字，请缩短后再导入');
  return { fileName, content };
}

export async function readLibraryFile(file: File): Promise<LibraryImport> {
  validateLibraryFile(file.name, file.size);
  const bytes =
    typeof file.arrayBuffer === 'function'
      ? await file.arrayBuffer()
      : await new Promise<ArrayBuffer>((resolve, reject) => {
          const reader = new FileReader();
          reader.onerror = () => reject(new Error('无法读取文件，请重新选择'));
          reader.onload = () =>
            reader.result instanceof ArrayBuffer ? resolve(reader.result) : reject(new Error('无法读取文件，请重新选择'));
          reader.readAsArrayBuffer(file);
        });
  const kind = documentKind(file.name);
  if (kind) return { fileName: file.name, kind, bytes: base64(bytes) };
  return decodeLibraryFile(file.name, bytes);
}

export const ACCEPTED_FILES =
  '.txt,.md,.csv,.pdf,.docx,text/plain,text/markdown,text/csv,application/pdf,' +
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
