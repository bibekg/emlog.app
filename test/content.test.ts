import { getSchema } from "@tiptap/core";
import { Node as PMNode } from "@tiptap/pm/model";
import StarterKit from "@tiptap/starter-kit";
import { describe, expect, it } from "vitest";
import { editorExtensions } from "../src/shared/schema";
import {
  buildTextIndex,
  excerpt,
  findAnchor,
  imageIds,
  makeAnchor,
  posToTextOffset,
  readingMinutes,
  textOffsetToPos,
  toHtml,
  toMarkdown,
  toPlainText,
  type DocNode,
} from "../src/shared/content";

const t = (text: string, marks?: DocNode["marks"]): DocNode => ({ type: "text", text, ...(marks ? { marks } : {}) });
const p = (...c: DocNode[]): DocNode => ({ type: "paragraph", content: c });
const doc = (...c: DocNode[]): DocNode => ({ type: "doc", content: c });

const sample = doc(
  { type: "heading", attrs: { level: 2 }, content: [t("A title")] },
  p(t("Hello "), t("bold", [{ type: "bold" }]), t(" and "), t("a link", [{ type: "link", attrs: { href: "https://x.test" } }]), t(".")),
  { type: "bulletList", content: [{ type: "listItem", content: [p(t("one"))] }, { type: "listItem", content: [p(t("two"))] }] },
  { type: "blockquote", content: [p(t("quoted"))] },
  { type: "codeBlock", attrs: { language: null }, content: [t("let x = 1;\nx++")] },
  { type: "horizontalRule" },
  { type: "image", attrs: { id: "img1", alt: "A cat", caption: "The cat" } },
  { type: "image", attrs: { id: null, alt: "", caption: "", uploadKey: "u1" } },
  p(t("line one"), { type: "hardBreak" }, t("line two")),
);

describe("plain text", () => {
  it("joins blocks with newlines", () => {
    expect(toPlainText(sample)).toBe("A title\nHello bold and a link.\none\ntwo\nquoted\nlet x = 1;\nx++\nline one\nline two");
  });

  it("maps every character to the right ProseMirror position", () => {
    const schema = getSchema(editorExtensions());
    const pm = PMNode.fromJSON(schema, sample);
    const index = buildTextIndex(sample);
    expect(index.segments.length).toBeGreaterThan(0);
    for (const s of index.segments) {
      const chunk = index.text.slice(s.text, s.text + s.len);
      if (chunk === "\n" && s.len === 1 && pm.nodeAt(s.pos)?.type.name === "hardBreak") continue;
      expect(pm.textBetween(s.pos, s.pos + s.len)).toBe(chunk);
    }
    // Round trip a few offsets.
    for (const word of ["bold", "two", "quoted", "x++", "line two"]) {
      const start = index.text.indexOf(word);
      const from = textOffsetToPos(index, start, "start")!;
      const to = textOffsetToPos(index, start + word.length, "end")!;
      expect(pm.textBetween(from, to)).toBe(word);
      expect(posToTextOffset(index, from)).toBe(start);
    }
  });

  it("matches what StarterKit's schema accepts", () => {
    expect(() => PMNode.fromJSON(getSchema([StarterKit]), doc(p(t("x"))))).not.toThrow();
  });

  it("counts reading time and excerpts the first block", () => {
    expect(readingMinutes("word ".repeat(460))).toBe(2);
    expect(readingMinutes("")).toBe(1);
    expect(excerpt("\nFirst line\nSecond")).toBe("First line");
  });

  it("lists uploaded image ids only", () => {
    expect(imageIds(sample)).toEqual(["img1"]);
  });
});

describe("markdown", () => {
  it("serializes every supported node", () => {
    expect(toMarkdown(sample, (id) => `images/${id}.jpg`)).toBe(
      [
        "## A title",
        "Hello **bold** and [a link](https://x.test).",
        "- one\n- two",
        "> quoted",
        "```\nlet x = 1;\nx++\n```",
        "---",
        "![A cat](images/img1.jpg)\n_The cat_",
        "line one\\\nline two",
      ].join("\n\n") + "\n",
    );
  });

  it("escapes markdown syntax in text", () => {
    expect(toMarkdown(doc(p(t("# not a heading *or* _this_"))))).toBe("\\# not a heading \\*or\\* \\_this\\_\n");
  });

  it("nests lists", () => {
    const nested = doc({
      type: "orderedList",
      attrs: { start: 1 },
      content: [{ type: "listItem", content: [p(t("a")), { type: "bulletList", content: [{ type: "listItem", content: [p(t("b"))] }] }] }],
    });
    expect(toMarkdown(nested)).toBe("1. a\n   - b\n");
  });
});

describe("html", () => {
  it("escapes text and drops unsafe links", () => {
    const html = toHtml(doc(p(t("<script>"), t("x", [{ type: "link", attrs: { href: "javascript:alert(1)" } }]))), { imageUrl: (id) => `/img/${id}` });
    expect(html).toBe("<p>&lt;script&gt;x</p>");
  });

  it("renders images with captions and skips placeholders", () => {
    const html = toHtml(sample, { imageUrl: (id) => `/img/${id}` });
    expect(html).toContain('<img src="/img/img1" alt="A cat"');
    expect(html).toContain("<figcaption>The cat</figcaption>");
    expect(html.match(/<img/g)).toHaveLength(1);
  });
});

describe("comment anchoring", () => {
  const original =
    "The peach guy is back. He says the season is late this year. I bought peaches and a loaf of rye. The peaches were perfect.";
  const at = (text: string, quote: string, nth = 0) => {
    let i = -1;
    for (let k = 0; k <= nth; k++) i = text.indexOf(quote, i + 1);
    return makeAnchor(text, i, i + quote.length)!;
  };
  const found = (text: string, a: ReturnType<typeof at>) => {
    const r = findAnchor(text, a);
    return r && text.slice(r.start, r.end);
  };

  it("finds an unchanged passage", () => {
    const a = at(original, "the season is late");
    expect(findAnchor(original, a)).toEqual({ start: original.indexOf("the season is late"), end: original.indexOf("the season is late") + 18 });
  });

  it("trims whitespace from selections and rejects empty ones", () => {
    expect(makeAnchor("a  b", 1, 3)).toBeNull();
    expect(makeAnchor(" word ", 0, 6)!.quote).toBe("word");
  });

  it("follows a passage when text is added before it", () => {
    const a = at(original, "a loaf of rye");
    const edited = "Big news first. " + original;
    expect(found(edited, a)).toBe("a loaf of rye");
    expect(findAnchor(edited, a)!.start).toBe(edited.indexOf("a loaf of rye"));
  });

  it("follows a long passage that moved to a different paragraph", () => {
    const a = at(original, "He says the season is late this year.");
    const edited = "I bought peaches and a loaf of rye. The peaches were perfect.\nHe says the season is late this year. Anyway.";
    expect(found(edited, a)).toBe("He says the season is late this year.");
  });

  it("picks the right copy of a duplicated passage", () => {
    const a = at(original, "peaches", 1); // the second "peaches" ("The peaches were")
    const r = findAnchor(original, a)!;
    expect(original.slice(r.start - 4, r.end)).toBe("The peaches");
    // Duplicate the whole sentence elsewhere; context still picks the original spot.
    const edited = original + " Did I mention I bought peaches?";
    const r2 = findAnchor(edited, a)!;
    expect(edited.slice(r2.start - 4, r2.end + 5)).toBe("The peaches were");
  });

  it("breaks ties by closeness to the original position", () => {
    const text = "x same x. x same x. x same x.";
    const a = { quote: "same", prefix: "", suffix: "", pos_hint: text.lastIndexOf("same") };
    expect(findAnchor(text, a)!.start).toBe(text.lastIndexOf("same"));
  });

  it("orphans a reworded passage", () => {
    const a = at(original, "the season is late");
    expect(findAnchor(original.replace("the season is late", "the season is running behind"), a)).toBeNull();
  });

  it("orphans a deleted passage", () => {
    const a = at(original, "I bought peaches and a loaf of rye.");
    expect(findAnchor(original.replace("I bought peaches and a loaf of rye. ", ""), a)).toBeNull();
  });

  it("orphans a short quote whose surroundings were rewritten, instead of guessing", () => {
    const a = at(original, "rye");
    expect(findAnchor("Completely different text that mentions rye bread once.", a)).toBeNull();
  });
});
