import { describe, expect, it } from "vitest";
import { markdownToTipTapDoc, tipTapDocToMarkdown } from "../markdownCodec";

describe("markdownCodec", () => {
  it("round-trips a toggle block (<details><summary>...</summary>)", () => {
    const md = "<details><summary>Demostración</summary>\n\nPaso 1\n\n</details>";
    const doc = markdownToTipTapDoc(md);

    expect(doc.type).toBe("doc");
    expect(doc.content).toHaveLength(1);
    expect(doc.content?.[0]).toMatchObject({
      type: "toggle",
      attrs: {
        summary: "Demostración",
        open: false,
      },
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Paso 1" }],
        },
      ],
    });

    expect(tipTapDocToMarkdown(doc)).toBe(md);
  });

  it("round-trips an open toggle block with nested content", () => {
    const md = [
      "<details open><summary>Pasos avanzados</summary>",
      "",
      "- [x] Preparar entorno",
      "- [ ] Ejecutar pruebas",
      "",
      "</details>",
    ].join("\n");

    const doc = markdownToTipTapDoc(md);
    expect(doc.content?.[0]).toMatchObject({
      type: "toggle",
      attrs: { summary: "Pasos avanzados", open: true },
    });
    expect(doc.content?.[0]?.content?.[0]?.type).toBe("taskList");
    expect(tipTapDocToMarkdown(doc)).toBe(md);
  });

  it("round-trips a callout block with color and icon", () => {
    const md = "> [!callout|blue|💡]\n> Entregar guía el jueves";
    const doc = markdownToTipTapDoc(md);

    expect(doc.content).toHaveLength(1);
    expect(doc.content?.[0]).toMatchObject({
      type: "callout",
      attrs: {
        color: "blue",
        icon: "💡",
      },
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Entregar guía el jueves" }],
        },
      ],
    });

    expect(tipTapDocToMarkdown(doc)).toBe(md);
  });

  it("defaults callout color and icon when omitted and handles multi-paragraph callouts", () => {
    const doc = markdownToTipTapDoc("> [!callout]\n> Primera línea\n>\n> Segunda línea");
    expect(doc.content?.[0]).toMatchObject({
      type: "callout",
      attrs: { color: "blue", icon: "💡" },
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Primera línea" }] },
        { type: "paragraph", content: [{ type: "text", text: "Segunda línea" }] },
      ],
    });
    expect(tipTapDocToMarkdown(doc)).toBe(
      "> [!callout|blue|💡]\n> Primera línea\n>\n> Segunda línea"
    );
  });

  it("round-trips a checklist (taskList/taskItem)", () => {
    const md = "- [x] Revisar rúbrica\n- [ ] Subir notas";
    const doc = markdownToTipTapDoc(md);

    expect(doc.content).toHaveLength(1);
    expect(doc.content?.[0]).toMatchObject({
      type: "taskList",
      content: [
        {
          type: "taskItem",
          attrs: { checked: true },
          content: [{ type: "paragraph", content: [{ type: "text", text: "Revisar rúbrica" }] }],
        },
        {
          type: "taskItem",
          attrs: { checked: false },
          content: [{ type: "paragraph", content: [{ type: "text", text: "Subir notas" }] }],
        },
      ],
    });

    expect(tipTapDocToMarkdown(doc)).toBe(md);
  });

  it("round-trips WikiLinks with and without aliases", () => {
    const md = "Ver [[Clase 04 - Derivadas|Clase 04: Derivadas]] y [[Plan Semestre]]";
    const doc = markdownToTipTapDoc(md);

    expect(doc.content).toEqual([
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Ver " },
          {
            type: "wikiLink",
            attrs: { target: "Clase 04 - Derivadas", alias: "Clase 04: Derivadas" },
          },
          { type: "text", text: " y " },
          {
            type: "wikiLink",
            attrs: { target: "Plan Semestre", alias: null },
          },
        ],
      },
    ]);

    expect(tipTapDocToMarkdown(doc)).toBe(md);
  });

  it("round-trips fenced code blocks and relative .flownotes/assets image paths", () => {
    const md = [
      "```ts",
      "const link = '[[NoEsEnlace]]';",
      "console.log(link);",
      "```",
      "",
      "![Diagrama de flujo](.flownotes/assets/img.png)",
    ].join("\n");

    const doc = markdownToTipTapDoc(md);
    expect(doc.content).toHaveLength(2);
    expect(doc.content?.[0]).toMatchObject({
      type: "codeBlock",
      attrs: { language: "ts" },
      content: [
        {
          type: "text",
          text: "const link = '[[NoEsEnlace]]';\nconsole.log(link);",
        },
      ],
    });
    expect(doc.content?.[1]).toMatchObject({
      type: "image",
      attrs: {
        src: ".flownotes/assets/img.png",
        alt: "Diagrama de flujo",
      },
    });

    expect(tipTapDocToMarkdown(doc)).toBe(md);
  });

  it("does not parse wikilinks inside inline code spans", () => {
    const md = "Literal `[[NoEsEnlace]]` y enlace [[Real]]";
    const doc = markdownToTipTapDoc(md);
    expect(doc.content?.[0]?.content).toEqual([
      { type: "text", text: "Literal " },
      { type: "text", text: "[[NoEsEnlace]]", marks: [{ type: "code" }] },
      { type: "text", text: " y enlace " },
      { type: "wikiLink", attrs: { target: "Real", alias: null } },
    ]);
    expect(tipTapDocToMarkdown(doc)).toBe(md);
  });

  it("round-trips headings, lists, blockquotes, horizontal rules and inline marks", () => {
    const md = [
      "# Título principal",
      "",
      "## Subtítulo",
      "",
      "### Sección",
      "",
      "Texto **negrita**, *cursiva*, `código`, ~~tachado~~, <u>subrayado</u> y [FlowNotes](https://example.com).",
      "",
      "- Uno",
      "- Dos",
      "",
      "1. Primero",
      "2. Segundo",
      "",
      "> Una cita normal",
      "",
      "---",
    ].join("\n");

    const doc = markdownToTipTapDoc(md);
    expect(doc.content?.map((node) => node.type)).toEqual([
      "heading",
      "heading",
      "heading",
      "paragraph",
      "bulletList",
      "orderedList",
      "blockquote",
      "horizontalRule",
    ]);
    expect(tipTapDocToMarkdown(doc)).toBe(md);
  });

  it("round-trips textStyle color and highlight marks", () => {
    const md =
      'Texto <span style="color: #0B6E99">azul</span> y <mark>resaltado</mark> y <mark data-color="#FBF3DB">amarillo</mark>.';
    const doc = markdownToTipTapDoc(md);
    expect(tipTapDocToMarkdown(doc)).toBe(md);
  });

  it("handles empty input and CRLF line endings cleanly", () => {
    const emptyDoc = markdownToTipTapDoc("");
    expect(emptyDoc).toEqual({
      type: "doc",
      content: [{ type: "paragraph" }],
    });
    expect(tipTapDocToMarkdown(emptyDoc)).toBe("");

    const crlfDoc = markdownToTipTapDoc("# Hola\r\n\r\nMundo\r\n");
    expect(tipTapDocToMarkdown(crlfDoc)).toBe("# Hola\n\nMundo");
  });

  it("ignores nested markdown syntax inside fenced code blocks and handles nested toggles", () => {
    const md = [
      "````md",
      "<details><summary>Falso</summary>",
      "> [!callout|red|⚠️]",
      "```js",
      "const x = 1;",
      "```",
      "````",
      "",
      "<details><summary>Externo</summary>",
      "",
      "<details><summary>Interno</summary>",
      "",
      "Contenido interno",
      "",
      "</details>",
      "",
      "</details>",
    ].join("\n");

    const doc = markdownToTipTapDoc(md);
    expect(doc.content).toHaveLength(2);
    expect(doc.content?.[0]?.type).toBe("codeBlock");
    expect(doc.content?.[1]?.type).toBe("toggle");
    expect(doc.content?.[1]?.content?.[0]?.type).toBe("toggle");
    expect(tipTapDocToMarkdown(doc)).toBe(md);
  });

  it("round-trips overlapping bold and italic idempotently without adding stray asterisks", () => {
    const cases = [
      "**bold *italic***",
      "*italic **bold***",
      "**bold *italic* more**",
      "*italic **bold** more*",
    ];

    for (const input of cases) {
      const doc1 = markdownToTipTapDoc(input);
      const md1 = tipTapDocToMarkdown(doc1);
      const doc2 = markdownToTipTapDoc(md1);
      const md2 = tipTapDocToMarkdown(doc2);

      expect(md2).toBe(md1);
      expect(doc2).toEqual(doc1);
    }

    const boldThenBothDoc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "bold ", marks: [{ type: "bold" }] },
            {
              type: "text",
              text: "italic",
              marks: [{ type: "bold" }, { type: "italic" }],
            },
          ],
        },
      ],
    };
    const serialized = tipTapDocToMarkdown(boldThenBothDoc);
    expect(serialized).toBe("**bold *italic***");
    const reparsed = markdownToTipTapDoc(serialized);
    expect(tipTapDocToMarkdown(reparsed)).toBe(serialized);
    expect(reparsed.content?.[0]?.content).toEqual([
      { type: "text", text: "bold ", marks: [{ type: "bold" }] },
      {
        type: "text",
        text: "italic",
        marks: expect.arrayContaining([
          { type: "bold" },
          { type: "italic" },
        ]),
      },
    ]);
    expect(reparsed.content?.[0]?.content?.[1]?.marks).toHaveLength(2);

    const overlapDocs = [
      [
        { type: "text", text: "a", marks: [{ type: "bold" }] },
        { type: "text", text: "b", marks: [{ type: "bold" }, { type: "italic" }] },
        { type: "text", text: "c", marks: [{ type: "italic" }] },
      ],
      [
        { type: "text", text: "a", marks: [{ type: "bold" }, { type: "italic" }] },
        { type: "text", text: "b", marks: [{ type: "bold" }] },
      ],
      [
        { type: "text", text: "a", marks: [{ type: "bold" }, { type: "italic" }] },
        { type: "text", text: "b", marks: [{ type: "italic" }] },
      ],
      [
        { type: "text", text: "a", marks: [{ type: "italic" }] },
        { type: "text", text: "b", marks: [{ type: "bold" }] },
      ],
      [
        { type: "text", text: "a", marks: [{ type: "bold" }] },
        { type: "text", text: "b", marks: [{ type: "italic" }] },
      ],
      [
        { type: "text", text: "x" },
        { type: "text", text: "y", marks: [{ type: "italic" }] },
        { type: "text", text: "z", marks: [{ type: "bold" }] },
      ],
      [
        { type: "text", text: "x", marks: [{ type: "bold" }] },
        { type: "text", text: "y", marks: [{ type: "italic" }] },
        { type: "text", text: "z" },
      ],
      [
        { type: "text", text: "a", marks: [{ type: "bold" }] },
        { type: "text", text: "b", marks: [{ type: "bold" }, { type: "italic" }] },
        { type: "text", text: "c", marks: [{ type: "italic" }] },
        { type: "text", text: "d" },
      ],
      [
        { type: "text", text: "a", marks: [{ type: "bold" }, { type: "italic" }] },
        { type: "text", text: "b", marks: [{ type: "bold" }] },
        { type: "text", text: "c", marks: [{ type: "bold" }, { type: "italic" }] },
      ],
    ];

    for (const content of overlapDocs) {
      const doc = { type: "doc", content: [{ type: "paragraph", content }] };
      const md1 = tipTapDocToMarkdown(doc);
      const doc2 = markdownToTipTapDoc(md1);
      const md2 = tipTapDocToMarkdown(doc2);
      expect(md2).toBe(md1);
      expect(doc2.content?.[0]?.content?.map((n) => n.text)).toEqual(
        content.map((n) => n.text)
      );
      for (let i = 0; i < content.length; i += 1) {
        const expectedMarks = new Set((content[i].marks ?? []).map((m) => m.type));
        const actualMarks = new Set(
          (doc2.content?.[0]?.content?.[i]?.marks ?? []).map((m) => m.type)
        );
        expect(actualMarks).toEqual(expectedMarks);
      }
    }
  });

  it("splits inline images out of paragraphs and headings into block-level image nodes", () => {
    const md = "Texto ![alt](.flownotes/assets/pic.png) más texto";
    const doc = markdownToTipTapDoc(md);
    expect(doc.content).toEqual([
      { type: "paragraph", content: [{ type: "text", text: "Texto" }] },
      {
        type: "image",
        attrs: { src: ".flownotes/assets/pic.png", alt: "alt" },
      },
      { type: "paragraph", content: [{ type: "text", text: "más texto" }] },
    ]);

    const headingDoc = markdownToTipTapDoc("# Título ![img](a.png) resto");
    expect(headingDoc.content).toEqual([
      {
        type: "heading",
        attrs: { level: 1 },
        content: [{ type: "text", text: "Título" }],
      },
      { type: "image", attrs: { src: "a.png", alt: "img" } },
      { type: "paragraph", content: [{ type: "text", text: "resto" }] },
    ]);

    const leadingImageHeading = markdownToTipTapDoc("# ![alt](a.png) Título");
    expect(leadingImageHeading.content).toEqual([
      { type: "image", attrs: { src: "a.png", alt: "alt" } },
      {
        type: "heading",
        attrs: { level: 1 },
        content: [{ type: "text", text: "Título" }],
      },
    ]);

    const sandwichedHeading = markdownToTipTapDoc(
      "## ![a](a.png) Título ![b](b.png) resto"
    );
    expect(sandwichedHeading.content).toEqual([
      { type: "image", attrs: { src: "a.png", alt: "a" } },
      {
        type: "heading",
        attrs: { level: 2 },
        content: [{ type: "text", text: "Título" }],
      },
      { type: "image", attrs: { src: "b.png", alt: "b" } },
      { type: "paragraph", content: [{ type: "text", text: "resto" }] },
    ]);
  });
});
