/** The little of the tree of a page that is used. The types of a browser would count for the whole daemon. */
export interface Node {
  nodeType: number;
  /** Writing it takes the place of everything inside. */
  textContent: string | null;
  childNodes: Iterable<Node>;
}
interface Parent {
  querySelector(s: string): Element | null;
  querySelectorAll(s: string): Iterable<Element>;
}
export interface Element extends Node, Parent {
  tagName: string;
  children: ArrayLike<Element> & Iterable<Element>;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  closest(s: string): Element | null;
  append(...nodes: (Node | string)[]): void;
  replaceWith(...nodes: (Node | string)[]): void;
  remove(): void;
}
export interface Document extends Parent {
  body: Element;
  createElement(name: string): Element;
  cloneNode(deep: boolean): Document;
}
