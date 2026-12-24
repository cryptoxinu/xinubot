/** What is asked of the worker that reads pages, and what it says. */
export interface ExtractJob {
  id: number;
  kind: 'html' | 'pdf';
  bytes: Uint8Array;
  /** As the answer named it. The page itself may say another. */
  charset?: string;
  url: string;
}
export interface Read {
  title: string;
  site: string;
  text: string;
  scripts: number;
  /** The page says that all of it is for those who pay. */
  payers: boolean;
  icon?: string;
  picture?: string;
  /** Of a PDF with more pages than are read. */
  pagesLeft?: number;
}
export type ExtractAnswer = { id: number; read: Read } | { id: number; failed: string };
