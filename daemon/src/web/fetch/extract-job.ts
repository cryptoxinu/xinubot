import type { PageMedia } from './media.ts';

/** Text of a page that is longer than this is of no use to anybody here, and would fill the cache. */
export const MOST_TEXT = 2_000_000;

/** So many places of one page at most. */
export const MOST_PARTS = 5000;
/** So many feeds of one page at most. */
export const MOST_FEEDS = 12;

/** What is asked of the program that reads pages, as one line before the bytes, and what it says. */
export interface ExtractJob {
  /** Known to nobody before, and said again with the answer, so that no other line is taken for it. */
  id: string;
  kind: 'html' | 'pdf';
  /** How many bytes follow. */
  size: number;
  /** As the answer named it. The page itself may say another. */
  charset?: string;
  url: string;
  /** The places of an HTML page that are wanted by themselves, as a CSS selector. */
  select?: string;
}
/** What a caller says of a page. */
export type PageJob = Omit<ExtractJob, 'id' | 'size'>;
export interface Read {
  title: string;
  site: string;
  /** At most one sign more than `MOST_TEXT`, which says that there was more. */
  text: string;
  scripts: number;
  /** The page says that all of it is for those who pay. */
  payers: boolean;
  icon?: string;
  picture?: string;
  /** Of a PDF with more pages than are read. */
  pagesLeft?: number;
  publishedAt?: string;
  author?: string;
  /** What stands at the foot and at the side of the page: opening hours, a telephone number. */
  edge?: string;
  /** How many words the page hides, and how many stand beside the article that was found. */
  hidden?: number;
  beside?: number;
  /** It asks for a password. */
  signIn?: boolean;
  /** The text of each place that was wanted, in the order of the page. */
  parts?: string[];
  /** The addresses of feeds that the page names, those in its head first. */
  feeds?: string[];
  /** The captions and recordings that it offers. */
  media?: PageMedia[];
}
export type Unreadable = 'broken' | 'too_large' | 'too_slow' | 'no_reader' | 'no_selector';
export type ExtractAnswer = { read: Read } | { failed: Unreadable };
