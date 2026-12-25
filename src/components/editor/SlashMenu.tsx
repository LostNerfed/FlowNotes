import { Extension, type Editor, type Range } from "@tiptap/core";
import Suggestion, { exitSuggestion } from "@tiptap/suggestion";
import { PluginKey } from "@tiptap/pm/state";
import {
  CalendarCheck,
  CalendarPlus,
  CheckSquare,
  ChevronRight,
  Code,
  Heading1,
  Heading2,
  Heading3,
  Image as ImageIcon,
  Lightbulb,
  List,
  ListOrdered,
  Minus,
  Quote,
  Type,
  type LucideIcon,
} from "lucide-react";
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { ES } from "../../i18n/es";

export interface SlashCommandHelpers {
  onPickImage: () => void;
  onScheduleTask?: (editor: Editor, range: Range) => void;
  onInsertEvent?: (editor: Editor, range: Range) => void;
}

export interface SlashCommandItem {
  id: string;
  title: string;
  description: string;
  keywords: string[];
  icon: LucideIcon;
  requiresCalendarBlocks?: boolean;
  action: (
    editor: Editor,
    range: Range,
    helpers: SlashCommandHelpers
  ) => void;
}

export interface SlashMenuState {
  editor: Editor;
  range: Range;
  query: string;
  items: SlashCommandItem[];
  coords: { top: number; left: number };
}

export interface SlashMenuHandle {
  onKeyDown: (event: KeyboardEvent) => boolean;
}

export const SLASH_MENU_ITEMS: SlashCommandItem[] = [
  {
    id: "text",
    title: ES.editor.slash.textTitle,
    description: ES.editor.slash.textDesc,
    keywords: ["texto", "text", "parrafo", "paragraph", "p", "normal"],
    icon: Type,
    action: (editor, range) => {
      editor.chain().focus().deleteRange(range).setParagraph().run();
    },
  },
  {
    id: "h1",
    title: ES.editor.slash.h1Title,
    description: ES.editor.slash.h1Desc,
    keywords: ["encabezado 1", "titulo 1", "h1", "heading 1", "title"],
    icon: Heading1,
    action: (editor, range) => {
      editor
        .chain()
        .focus()
        .deleteRange(range)
        .setNode("heading", { level: 1 })
        .run();
    },
  },
  {
    id: "h2",
    title: ES.editor.slash.h2Title,
    description: ES.editor.slash.h2Desc,
    keywords: ["encabezado 2", "titulo 2", "h2", "heading 2", "subtitulo"],
    icon: Heading2,
    action: (editor, range) => {
      editor
        .chain()
        .focus()
        .deleteRange(range)
        .setNode("heading", { level: 2 })
        .run();
    },
  },
  {
    id: "h3",
    title: ES.editor.slash.h3Title,
    description: ES.editor.slash.h3Desc,
    keywords: ["encabezado 3", "titulo 3", "h3", "heading 3"],
    icon: Heading3,
    action: (editor, range) => {
      editor
        .chain()
        .focus()
        .deleteRange(range)
        .setNode("heading", { level: 3 })
        .run();
    },
  },
  {
    id: "bulletList",
    title: ES.editor.slash.bulletTitle,
    description: ES.editor.slash.bulletDesc,
    keywords: ["lista", "vinetas", "bullet", "list", "ul"],
    icon: List,
    action: (editor, range) => {
      editor.chain().focus().deleteRange(range).toggleBulletList().run();
    },
  },
  {
    id: "orderedList",
    title: ES.editor.slash.orderedTitle,
    description: ES.editor.slash.orderedDesc,
    keywords: ["lista numerada", "numerada", "numeros", "numbered", "ordered", "ol"],
    icon: ListOrdered,
    action: (editor, range) => {
      editor.chain().focus().deleteRange(range).toggleOrderedList().run();
    },
  },
  {
    id: "taskList",
    title: ES.editor.slash.taskTitle,
    description: ES.editor.slash.taskDesc,
    keywords: [
      "checklist",
      "tareas",
      "tarea",
      "casillas",
      "todo",
      "to-do",
      "checkbox",
      "task",
    ],
    icon: CheckSquare,
    action: (editor, range) => {
      editor.chain().focus().deleteRange(range).toggleTaskList().run();
    },
  },
  {
    id: "toggle",
    title: ES.editor.slash.toggleTitle,
    description: ES.editor.slash.toggleDesc,
    keywords: [
      "toggle",
      "desplegable",
      "acordeon",
      "details",
      "collapsible",
    ],
    icon: ChevronRight,
    action: (editor, range) => {
      editor.chain().focus().deleteRange(range).insertToggle().run();
    },
  },
  {
    id: "callout",
    title: ES.editor.slash.calloutTitle,
    description: ES.editor.slash.calloutDesc,
    keywords: ["callout", "aviso", "nota", "destacado", "alerta", "info"],
    icon: Lightbulb,
    action: (editor, range) => {
      editor.chain().focus().deleteRange(range).insertCallout().run();
    },
  },
  {
    id: "codeBlock",
    title: ES.editor.slash.codeTitle,
    description: ES.editor.slash.codeDesc,
    keywords: ["codigo", "code", "bloque", "snippet", "pre"],
    icon: Code,
    action: (editor, range) => {
      editor.chain().focus().deleteRange(range).toggleCodeBlock().run();
    },
  },
  {
    id: "blockquote",
    title: ES.editor.slash.quoteTitle,
    description: ES.editor.slash.quoteDesc,
    keywords: ["cita", "quote", "blockquote", "comillas"],
    icon: Quote,
    action: (editor, range) => {
      editor.chain().focus().deleteRange(range).toggleBlockquote().run();
    },
  },
  {
    id: "horizontalRule",
    title: ES.editor.slash.dividerTitle,
    description: ES.editor.slash.dividerDesc,
    keywords: ["divisor", "separador", "linea", "divider", "hr", "rule", "horizontal"],
    icon: Minus,
    action: (editor, range) => {
      editor.chain().focus().deleteRange(range).setHorizontalRule().run();
    },
  },
  {
    id: "image",
    title: ES.editor.slash.imageTitle,
    description: ES.editor.slash.imageDesc,
    keywords: ["imagen", "image", "foto", "archivo", "picture", "img", "upload"],
    icon: ImageIcon,
    action: (editor, range, helpers) => {
      editor.chain().focus().deleteRange(range).run();
      helpers.onPickImage();
    },
  },
  {
    id: "calendarTask",
    title: ES.editor.slash.calendarTaskTitle,
    description: ES.editor.slash.calendarTaskDesc,
    keywords: [
      "tarea",
      "calendario",
      "programar",
      "vtodo",
      "recordatorio",
      "schedule",
      "task",
      "calendar",
    ],
    icon: CalendarCheck,
    requiresCalendarBlocks: true,
    action: (editor, range, helpers) => {
      helpers.onScheduleTask?.(editor, range);
    },
  },
  {
    id: "calendarEvent",
    title: ES.editor.slash.calendarEventTitle,
    description: ES.editor.slash.calendarEventDesc,
    keywords: [
      "evento",
      "calendario",
      "reunion",
      "vevent",
      "embed",
      "event",
      "calendar",
    ],
    icon: CalendarPlus,
    requiresCalendarBlocks: true,
    action: (editor, range, helpers) => {
      helpers.onInsertEvent?.(editor, range);
    },
  },
];

function normalizeSearch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

export function filterSlashItems(
  query: string,
  options?: { allowCalendarBlocks?: boolean }
): SlashCommandItem[] {
  const allowCalendarBlocks = options?.allowCalendarBlocks ?? true;
  const pool = allowCalendarBlocks
    ? SLASH_MENU_ITEMS
    : SLASH_MENU_ITEMS.filter((item) => !item.requiresCalendarBlocks);
  const needle = normalizeSearch(query);
  if (!needle) return pool;
  return pool.filter((item) => {
    const titleMatch = normalizeSearch(item.title).includes(needle);
    const descMatch = normalizeSearch(item.description).includes(needle);
    const keywordMatch = item.keywords.some((kw) =>
      normalizeSearch(kw).includes(needle)
    );
    return titleMatch || descMatch || keywordMatch;
  });
}

function getSafeCoords(
  clientRect?: (() => DOMRect | null) | null
): { top: number; left: number } {
  try {
    const rect = clientRect?.();
    if (!rect) return { top: 0, left: 0 };
    const top = Math.min(rect.bottom + 6, Math.max(8, window.innerHeight - 320));
    const left = Math.min(rect.left, Math.max(8, window.innerWidth - 300));
    return { top: Math.max(8, top), left: Math.max(8, left) };
  } catch {
    return { top: 0, left: 0 };
  }
}

export const SLASH_PLUGIN_KEY = new PluginKey("flownotes-slash-command");

export interface CreateSlashExtensionOptions {
  onStateChange: (state: SlashMenuState | null) => void;
  getKeyDownHandler: () => ((event: KeyboardEvent) => boolean) | null;
  allowCalendarBlocks?: boolean;
}

export function createSlashCommandExtension(
  options: CreateSlashExtensionOptions
) {
  const allowCalendarBlocks = options.allowCalendarBlocks ?? true;
  return Extension.create({
    name: "slashCommand",

    addProseMirrorPlugins() {
      return [
        Suggestion<SlashCommandItem>({
          editor: this.editor,
          pluginKey: SLASH_PLUGIN_KEY,
          char: "/",
          allowSpaces: false,
          startOfLine: false,
          allowedPrefixes: [" "],
          items: ({ query }) =>
            filterSlashItems(query, { allowCalendarBlocks }),
          allow: ({ state, range }) => {
            const $from = state.doc.resolve(range.from);
            if ($from.parent.type.name === "codeBlock") return false;
            return true;
          },
          render: () => {
            return {
              onStart: (props) => {
                options.onStateChange({
                  editor: props.editor,
                  range: props.range,
                  query: props.query,
                  items: props.items,
                  coords: getSafeCoords(props.clientRect),
                });
              },
              onUpdate: (props) => {
                options.onStateChange({
                  editor: props.editor,
                  range: props.range,
                  query: props.query,
                  items: props.items,
                  coords: getSafeCoords(props.clientRect),
                });
              },
              onKeyDown: (props) => {
                if (props.event.key === "Escape") {
                  exitSuggestion(props.view, SLASH_PLUGIN_KEY);
                  options.onStateChange(null);
                  return true;
                }
                const handler = options.getKeyDownHandler();
                return handler ? handler(props.event) : false;
              },
              onExit: () => {
                options.onStateChange(null);
              },
            };
          },
        }),
      ];
    },
  });
}

export interface SlashMenuProps {
  state: SlashMenuState | null;
  onSelect: (item: SlashCommandItem) => void;
  onDismiss: () => void;
}

export const SlashMenu = forwardRef<SlashMenuHandle, SlashMenuProps>(
  function SlashMenu({ state, onSelect, onDismiss }, ref) {
    const [selectedIndex, setSelectedIndex] = useState(0);
    const listRef = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
      setSelectedIndex(0);
    }, [state?.query, state?.items.length]);

    useEffect(() => {
      if (!state) return;
      const activeEl = listRef.current?.querySelector<HTMLElement>(
        `[data-slash-index="${selectedIndex}"]`
      );
      activeEl?.scrollIntoView?.({ block: "nearest" });
    }, [selectedIndex, state]);

    useEffect(() => {
      if (!state) return;
      const handleMouseDown = (event: MouseEvent) => {
        const target = event.target as Node | null;
        if (listRef.current && target && !listRef.current.contains(target)) {
          onDismiss();
        }
      };
      document.addEventListener("mousedown", handleMouseDown);
      return () => document.removeEventListener("mousedown", handleMouseDown);
    }, [state, onDismiss]);

    useImperativeHandle(
      ref,
      () => ({
        onKeyDown(event: KeyboardEvent) {
          if (!state) return false;
          const count = state.items.length;
          if (event.key === "ArrowDown") {
            event.preventDefault();
            if (count > 0) {
              setSelectedIndex((prev) => (prev + 1) % count);
            }
            return true;
          }
          if (event.key === "ArrowUp") {
            event.preventDefault();
            if (count > 0) {
              setSelectedIndex((prev) => (prev - 1 + count) % count);
            }
            return true;
          }
          if (event.key === "Enter") {
            event.preventDefault();
            const target = state.items[selectedIndex];
            if (target) {
              onSelect(target);
            }
            return true;
          }
          if (event.key === "Escape") {
            event.preventDefault();
            onDismiss();
            return true;
          }
          return false;
        },
      }),
      [state, selectedIndex, onSelect, onDismiss]
    );

    if (!state) return null;

    return (
      <div
        ref={listRef}
        role="listbox"
        aria-label={ES.editor.slashMenuLabel}
        style={{
          top: `${state.coords.top}px`,
          left: `${state.coords.left}px`,
          maxHeight: `${Math.min(300, Math.max(120, (typeof window !== "undefined" ? window.innerHeight : 768) - state.coords.top - 12))}px`,
        }}
        className="fixed z-50 max-h-[300px] w-[280px] overflow-y-auto rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1.5 shadow-xl"
      >
        {state.items.length === 0 ? (
          <div className="px-2.5 py-2 text-[12.5px] text-[var(--text-muted)]">
            {ES.editor.slashEmpty}
          </div>
        ) : (
          state.items.map((item, index) => {
            const Icon = item.icon;
            const isSelected = index === selectedIndex;
            return (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={isSelected}
                data-slash-index={index}
                onMouseEnter={() => setSelectedIndex(index)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onSelect(item)}
                className={`flex w-full items-center gap-2.5 rounded-[6px] px-2 py-1.5 text-left transition-colors ${
                  isSelected
                    ? "bg-[var(--bg-hover)] text-[var(--text-primary)]"
                    : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]">
                  <Icon className="h-4 w-4" strokeWidth={1.75} />
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-[13px] font-medium leading-tight">
                    {item.title}
                  </span>
                  <span className="block truncate text-[11.5px] text-[var(--text-muted)]">
                    {item.description}
                  </span>
                </span>
              </button>
            );
          })
        )}
      </div>
    );
  }
);
