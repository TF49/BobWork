/**
 * Ambient module declaration for `@mixmark-io/domino`, whose bundled declaration names the module `domino` instead of
 * its package name. Only the document parser and the element operations the engine readers use are declared.
 */
declare module '@mixmark-io/domino' {
  /** An element or document of a parsed page. */
  export interface DominoNode {
    /** Concatenated text of the node and its descendants. */
    readonly textContent: string | null
    /** Value of an attribute, or null when the element has none. */
    getAttribute(name: string): string | null
    /** The first descendant matching a CSS selector list; undefined, not null, when none matches. */
    querySelector(selector: string): DominoNode | undefined
    /** Every descendant matching a CSS selector list, in document order. */
    querySelectorAll(selector: string): ArrayLike<DominoNode>
    /** Detach the node from its parent. */
    remove(): void
  }

  /** A parsed HTML document. */
  export interface DominoDocument extends DominoNode {
    /** Text of the document's `<title>`. */
    readonly title: string
  }

  /**
   * Parse an HTML document without running its scripts.
   * @param html - the serialized document.
   * @param force - parse an empty string as a document instead of creating a blank one.
   * @returns the parsed document.
   */
  export function createDocument(html?: string, force?: boolean): DominoDocument
}
