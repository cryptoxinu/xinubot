/** The little of the tree of a page that is used. The types of a browser would count for the whole daemon. */
export interface Node {
  nodeType: number;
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
  remove(): void;
}
export interface Document extends Parent {
  body: Element;
  cloneNode(deep: boolean): Document;
}
