import mammoth from 'mammoth';
import { extractText, getDocumentProxy } from 'unpdf';
import { AppError } from '../contracts/domain.js';

export type ExtractedDocument = { kind: 'pdf' | 'docx'; text: string; pages?: number };

const CONTROL_CHARACTERS = /[\u0000-\u0008\u000b\u000e-\u001f\u007f-\u009f]/g;

function cleaned(text: string): string {
  return text.replace(/\f/g, '\n').replace(CONTROL_CHARACTERS, '').replace(/\r\n?/g, '\n').trim();
}

async function pdfText(bytes: Buffer): Promise<ExtractedDocument> {
  let text: string;
  let pages: number;
  try {
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    const result = await extractText(pdf, { mergePages: true });
    text = result.text;
    pages = result.totalPages;
  } catch (error) {
    if (error instanceof Error && error.name === 'PasswordException') throw new AppError('这个 PDF 已加密，请先去掉密码再导入');
    throw new AppError('无法读取这个 PDF，文件可能已损坏');
  }
  return { kind: 'pdf', text: cleaned(text), pages };
}

async function docxText(bytes: Buffer): Promise<ExtractedDocument> {
  let text: string;
  try {
    text = (await mammoth.extractRawText({ buffer: bytes })).value;
  } catch {
    throw new AppError('无法读取这个 Word 文档，请确认是 .docx 格式且未损坏');
  }
  return { kind: 'docx', text: cleaned(text) };
}

/** Text of an uploaded document; a document without any text (a scan, an empty file) is refused rather than saved empty. */
export async function extractDocument(kind: 'pdf' | 'docx', bytes: Buffer): Promise<ExtractedDocument> {
  const result = kind === 'pdf' ? await pdfText(bytes) : await docxText(bytes);
  if (!result.text) {
    throw new AppError(kind === 'pdf' ? '这个 PDF 没有可提取的文字，可能是扫描件；暂不支持识别图片中的文字' : '这个文档没有可提取的文字');
  }
  return result;
}
