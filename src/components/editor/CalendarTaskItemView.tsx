import TaskItem, { type TaskItemOptions } from "@tiptap/extension-task-item";
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type ReactNodeViewProps,
} from "@tiptap/react";
import { Calendar, Link2, Repeat } from "lucide-react";
import { type ChangeEvent, type MouseEvent } from "react";
import { ES } from "../../i18n/es";
import {
  useCalendarStore,
  type CachedCalendarItem,
} from "../../stores/calendarStore";
import { useTabsStore } from "../../stores/tabsStore";
import {
  formatCompactDate,
  getLocalTodayIso,
  isDateOnlyString,
} from "../calendar/layoutUtils";

export interface ScheduleTaskRequest {
  pos: number;
  text: string;
  checked: boolean;
  anchorRect: DOMRect | null;
}

export interface CalendarTaskItemOptions extends TaskItemOptions {
  allowCalendarBlocks: boolean;
  onRequestSchedule?: (request: ScheduleTaskRequest) => void;
}

function isTaskOverdue(item: CachedCalendarItem): boolean {
  if (item.status.toUpperCase() === "COMPLETED") return false;
  if (item.overdueOccurrenceStart) return true;
  if ((item.missedCount ?? 0) > 0) return true;
  const target = item.due ?? item.dtstart;
  if (!target) return false;
  if (isDateOnlyString(target)) {
    return target.trim() < getLocalTodayIso();
  }
  const parsed = new Date(target);
  if (Number.isNaN(parsed.getTime())) return false;
  return parsed.getTime() < Date.now();
}

export function CalendarTaskItemView({
  node,
  updateAttributes,
  getPos,
  extension,
}: ReactNodeViewProps) {
  const checked = Boolean(node.attrs.checked);
  const calUid =
    typeof node.attrs.calUid === "string" && node.attrs.calUid.trim().length > 0
      ? node.attrs.calUid.trim()
      : null;

  const opts = extension.options as CalendarTaskItemOptions;
  const allowCalendarBlocks = opts.allowCalendarBlocks !== false;

  const cachedItem = useCalendarStore((s) =>
    calUid ? s.itemsByUidCache[calUid] : undefined
  );

  const handleToggleCheck = (event: ChangeEvent<HTMLInputElement>) => {
    updateAttributes({ checked: event.target.checked });
  };

  const handleScheduleClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const pos = typeof getPos === "function" ? getPos() : undefined;
    if (typeof pos !== "number") return;
    opts.onRequestSchedule?.({
      pos,
      text: node.textContent.trim(),
      checked,
      anchorRect: event.currentTarget.getBoundingClientRect(),
    });
  };

  const handleOpenChip = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (!calUid) return;
    useTabsStore.getState().openCalendarSidePeek(calUid, {
      ...(cachedItem?.summary ? { title: cachedItem.summary } : {}),
    });
  };

  const overdue = cachedItem ? isTaskOverdue(cachedItem) : false;
  const dateLabel = cachedItem
    ? formatCompactDate(cachedItem.due ?? cachedItem.dtstart) ||
      ES.calendar.tasksPanel.unscheduled
    : ES.calendar.editor.scheduleTask;
  const chipAriaLabel = cachedItem
    ? `${cachedItem.summary || ES.sidePeek.calendar.taskTitle}: ${dateLabel}`
    : `${ES.sidePeek.calendar.taskTitle} (${calUid ?? ""})`;

  return (
    <NodeViewWrapper
      as="li"
      data-type="taskItem"
      data-checked={String(checked)}
      {...(calUid ? { "data-cal-uid": calUid } : {})}
      className="group/cal-task flex items-start gap-2"
    >
      <label
        contentEditable={false}
        data-stop-pm-event="true"
        className="h-[1.65em] flex shrink-0 select-none items-center"
      >
        <input
          type="checkbox"
          checked={checked}
          onChange={handleToggleCheck}
          className="h-[15px] w-[15px] cursor-pointer accent-[var(--accent-blue)]"
        />
      </label>

      <NodeViewContent as="div" className="min-w-0 flex-1" />

      <span
        contentEditable={false}
        data-stop-pm-event="true"
        className="h-[1.65em] flex shrink-0 items-center gap-1"
      >
        {calUid ? (
          <button
            type="button"
            data-cal-chip={calUid}
            data-overdue={overdue ? "true" : "false"}
            aria-label={chipAriaLabel}
            title={chipAriaLabel}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={handleOpenChip}
            className={`inline-flex max-w-[200px] items-center gap-1 rounded-[4px] border px-1.5 py-0.5 text-[11px] font-medium leading-tight transition-colors ${
              overdue
                ? "border-[var(--color-red-tag-bg)] bg-[var(--color-red-surface-bg)] text-[var(--color-red-text)] hover:opacity-90"
                : "border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Calendar className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={1.75} aria-hidden="true" />
            <span className="truncate">{dateLabel}</span>
            {cachedItem?.isRecurring && (
              <Repeat
                className="h-3 w-3 shrink-0"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            )}
            {cachedItem?.relatedToUid && (
              <Link2
                className="h-3 w-3 shrink-0"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            )}
          </button>
        ) : (
          allowCalendarBlocks && (
            <button
              type="button"
              aria-label={ES.calendar.editor.scheduleButtonLabel}
              title={ES.calendar.editor.scheduleTask}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={handleScheduleClick}
              className="flex h-6 w-6 items-center justify-center rounded-[4px] text-[12px] leading-none opacity-0 transition-opacity hover:bg-[var(--bg-hover)] focus-visible:opacity-100 group-hover/cal-task:opacity-100"
            >
              <Calendar className="h-3.5 w-3.5 text-[var(--text-secondary)]" strokeWidth={1.75} aria-hidden="true" />
            </button>
          )
        )}
      </span>
    </NodeViewWrapper>
  );
}

/**
 * TipTap `TaskItem` extension supporting `calUid` (`<!-- fn-cal:<uid> -->`),
 * discrete hover scheduling trigger, and live calendar status chips.
 */
export const CalendarTaskItem = TaskItem.extend<CalendarTaskItemOptions>({
  addOptions() {
    const parentOptions = this.parent?.();
    return {
      HTMLAttributes: {},
      taskListTypeName: "taskList",
      ...parentOptions,
      nested: true,
      allowCalendarBlocks: true,
      onRequestSchedule: undefined,
    };
  },

  addAttributes() {
    return {
      ...this.parent?.(),
      calUid: {
        default: null,
        parseHTML: (element: HTMLElement) => {
          const raw = element.getAttribute("data-cal-uid")?.trim() ?? "";
          return raw.length > 0 ? raw : null;
        },
        renderHTML: (attributes: { calUid?: string | null }) => {
          const raw =
            typeof attributes.calUid === "string"
              ? attributes.calUid.trim()
              : "";
          return raw.length > 0 ? { "data-cal-uid": raw } : {};
        },
      },
    };
  },

  addNodeView() {
    return ReactNodeViewRenderer(CalendarTaskItemView, {
      stopEvent: ({ event }) => {
        const target = event.target;
        if (target instanceof Element) {
          return Boolean(target.closest("[data-stop-pm-event]"));
        }
        return false;
      },
    });
  },
});
