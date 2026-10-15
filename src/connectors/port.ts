import type { CapabilityResult, ReadFileInput, WorkContext } from '../contracts/work.js';
export interface FilesPort {
  read(input: ReadFileInput, context: WorkContext): Promise<CapabilityResult>;
}
export interface LocalFileValue {
  sourceId: string;
  relativePath: string;
  content: string;
  hash: string;
}
