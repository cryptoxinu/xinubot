/**
 * The parts of a page's document that `in-page.ts` reads. The daemon has no document, so its types are not loaded for
 * it, and what stands here is only what is used.
 */
export interface Dom {
  tagName: string;
  type?: string;
  value?: string;
  defaultValue?: string;
  checked?: boolean;
  multiple?: boolean;
  required?: boolean;
  disabled?: boolean;
  maxLength?: number;
  pattern?: string;
  accept?: string;
  name?: string;
  id: string;
  className: unknown;
  childElementCount: number;
  childNodes: ArrayLike<DomNode>;
  attributes: ArrayLike<{ name: string; value: string }>;
  shadowRoot: DomTree | null;
  style: { cssText: string; setProperty(name: string, value: string, priority: string): void };
  innerText?: string;
  textContent: string | null;
  href?: unknown;
  src?: string;
  action?: unknown;
  method?: string;
  formAction?: string;
  form?: Dom | null;
  labels?: ArrayLike<Dom> | null;
  options?: ArrayLike<Dom & { text: string; selected: boolean }>;
  files?: ArrayLike<{ name: string }> | null;
  noValidate?: boolean;
  validationMessage?: string;
  elements?: ArrayLike<Dom>;
  isContentEditable?: boolean;
  parentElement: Dom | null;
  ownerDocument: DomDocument;
  getRootNode(): { host?: Dom; querySelectorAll?: (selector: string) => ArrayLike<Dom> };
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  closest(selector: string): Dom | null;
  matches(selector: string): boolean;
  contains(other: Dom): boolean;
  cloneNode(deep: boolean): Dom;
  remove(): void;
  checkVisibility(o: { opacityProperty: boolean; visibilityProperty: boolean }): boolean;
  querySelectorAll(selector: string): ArrayLike<Dom>;
  getBoundingClientRect(): { width: number; height: number; top: number; left: number };
}
/** A text has the type 3, and only a text has data here. */
export interface DomNode {
  nodeType: number;
  data?: string;
}
/** A part of the page with a tree of its own. */
export interface DomTree {
  children: ArrayLike<Dom>;
  querySelectorAll(selector: string): ArrayLike<Dom>;
}
export interface DomDocument {
  title: string;
  documentElement: { prepend(el: Dom): void };
  head: { prepend(el: Dom): void } | null;
  createElement(tag: string): Dom & { setAttribute(name: string, value: string): void };
  body: Dom | null;
  activeElement: Dom | null;
  location: { origin: string; href: string };
  elementFromPoint(x: number, y: number): Dom | null;
  getElementById(id: string): Dom | null;
  querySelectorAll(selector: string): ArrayLike<Dom>;
}
export interface DomEvent {
  /** It comes from a person, or from what stands for one, and not from a script of the page. */
  isTrusted: boolean;
  preventDefault(): void;
  stopImmediatePropagation(): void;
}
/** Of the page, for a function that gets no element. */
declare global {
  var document: DomDocument;
  var scrollX: number;
  var scrollY: number;
  function getComputedStyle(el: Dom): { opacity: string };
  var customElements: { get(tag: string): { formAssociated?: boolean } | undefined };
  var MutationObserver: new (does: (all: ArrayLike<{ target: object }>) => void) => {
    observe(root: object, o: { characterData: true; subtree: true }): void;
    takeRecords(): ArrayLike<{ target: object }>;
  };
  function addEventListener(name: string, does: (e: DomEvent) => void, isFirst: boolean): void;
  function removeEventListener(name: string, does: (e: DomEvent) => void, isFirst: boolean): void;
}
