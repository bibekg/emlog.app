import { Node, mergeAttributes, type AnyExtension } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";

type FigureLike = {
  dataset: Record<string, string | undefined>;
  querySelector(sel: string): { getAttribute(name: string): string | null; textContent: string | null } | null;
};

/**
 * Image node: a permanent image id, alt text and an optional caption.
 * While uploading, id is null and uploadKey links the node to the in-browser
 * preview; the post still saves (with the placeholder) and the id is filled
 * in when the upload finishes.
 */
export const ImageNode = Node.create({
  name: "image",
  group: "block",
  atom: true,
  draggable: true,
  selectable: true,

  addAttributes() {
    return {
      id: { default: null },
      alt: { default: "" },
      caption: { default: "" },
      width: { default: null },
      height: { default: null },
      uploadKey: { default: null, rendered: false },
    };
  },

  parseHTML() {
    return [
      {
        tag: "figure[data-image-id]",
        getAttrs: (node) => {
          // Structural type: this file also compiles for the Worker, which has no DOM types.
          const el = node as unknown as FigureLike;
          return {
            id: el.dataset.imageId,
            alt: el.querySelector("img")?.getAttribute("alt") ?? "",
            caption: el.querySelector("figcaption")?.textContent ?? "",
          };
        },
      },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    const { id, alt, caption } = node.attrs as { id: string | null; alt: string; caption: string };
    const img = ["img", { src: id ? `/img/${id}` : "", alt }];
    return [
      "figure",
      mergeAttributes({ "data-image-id": id ?? "" }, HTMLAttributes),
      img,
      ...(caption ? [["figcaption", {}, caption]] : []),
    ];
  },
});

/**
 * Everything the editor offers: only formatting that round-trips to Markdown.
 * (No underline, no inline code, no tables; headings are H2/H3 under the title.)
 */
export function editorExtensions(): AnyExtension[] {
  return [
    StarterKit.configure({
      underline: false,
      code: false,
      heading: { levels: [2, 3] },
      link: { openOnClick: false, autolink: true, defaultProtocol: "https", protocols: ["mailto"] },
    }),
    ImageNode,
  ];
}
