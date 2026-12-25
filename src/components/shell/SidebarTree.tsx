import {
  ChevronDown,
  ChevronRight,
  Copy,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ES } from "../../i18n/es";
import type { TreeNode } from "../../lib/types";

export interface SidebarTreeProps {
  nodes: TreeNode[];
  activeNoteId?: string | null;
  activeRelPath?: string | null;
  revealedFolderPath?: { relPath: string; seq: number } | null;
  onOpenNote: (node: TreeNode, options?: { newTab?: boolean }) => void;
  onCreateNote: (parentRelPath: string) => void;
  onCreateFolder?: (parentRelPath: string) => void;
  onRenameNode?: (node: TreeNode, newName: string) => void;
  onDuplicateNode?: (node: TreeNode) => void;
  onMoveToTrash?: (node: TreeNode) => void;
  onMoveNode?: (relPath: string, newParentRelPath: string) => void;
}

interface ContextMenuState {
  node: TreeNode;
  x: number;
  y: number;
}

export function SidebarTree({
  nodes,
  activeNoteId,
  activeRelPath,
  revealedFolderPath,
  onOpenNote,
  onCreateNote,
  onCreateFolder,
  onRenameNode,
  onDuplicateNode,
  onMoveToTrash,
  onMoveNode,
}: SidebarTreeProps) {
  const [collapsedPaths, setCollapsedPaths] = useState<Set<string>>(
    () => new Set()
  );
  const [menuState, setMenuState] = useState<ContextMenuState | null>(null);
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [draggedPath, setDraggedPath] = useState<string | null>(null);
  const [dropTargetPath, setDropTargetPath] = useState<string | null>(null);

  const menuRef = useRef<HTMLDivElement | null>(null);
  const draggedPathRef = useRef<string | null>(null);
  const renameHandledRef = useRef(false);

  useEffect(() => {
    if (!revealedFolderPath?.relPath) return;
    const segments = revealedFolderPath.relPath.split("/").filter(Boolean);
    const ancestors = segments.map((_, idx) =>
      segments.slice(0, idx + 1).join("/")
    );
    setCollapsedPaths((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const path of ancestors) {
        if (next.delete(path)) {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [revealedFolderPath]);

  useEffect(() => {
    if (!menuState) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuState(null);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenuState(null);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [menuState]);

  const toggleFolder = (relPath: string) => {
    setCollapsedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(relPath)) {
        next.delete(relPath);
      } else {
        next.add(relPath);
      }
      return next;
    });
  };

  const openContextMenu = (
    node: TreeNode,
    anchor: { x: number; y: number }
  ) => {
    setMenuState({ node, x: anchor.x, y: anchor.y });
  };

  const startRename = (node: TreeNode) => {
    renameHandledRef.current = false;
    setMenuState(null);
    setRenamingPath(node.relPath);
    setRenameDraft(node.name);
  };

  const commitRename = (node: TreeNode) => {
    if (renameHandledRef.current) return;
    renameHandledRef.current = true;
    const trimmed = renameDraft.trim();
    setRenamingPath(null);
    if (trimmed && trimmed !== node.name) {
      onRenameNode?.(node, trimmed);
    }
  };

  const cancelRename = () => {
    if (renameHandledRef.current) return;
    renameHandledRef.current = true;
    setRenamingPath(null);
  };

  const canDropInto = (sourceRelPath: string | null, targetRelPath: string) => {
    if (!sourceRelPath || !onMoveNode) return false;
    if (sourceRelPath === targetRelPath) return false;
    if (targetRelPath && targetRelPath.startsWith(`${sourceRelPath}/`)) {
      return false;
    }
    return true;
  };

  const renderNode = (node: TreeNode, depth: number) => {
    const isExpanded = !collapsedPaths.has(node.relPath);
    const isRenaming = renamingPath === node.relPath;
    const isActive =
      (!node.isFolder &&
        ((activeNoteId != null && node.id === activeNoteId) ||
          (activeRelPath != null && node.relPath === activeRelPath))) ||
      (node.isFolder && revealedFolderPath?.relPath === node.relPath);
    const isDropTarget = dropTargetPath === node.relPath;
    const paddingLeft = 8 + depth * 14;

    return (
      <div key={node.relPath}>
        <div
          data-tree-node={node.relPath}
          draggable={!isRenaming}
          onDragStart={(e) => {
            draggedPathRef.current = node.relPath;
            setDraggedPath(node.relPath);
            e.dataTransfer.setData("text/plain", node.relPath);
            e.dataTransfer.effectAllowed = "move";
          }}
          onDragEnd={() => {
            draggedPathRef.current = null;
            setDraggedPath(null);
            setDropTargetPath(null);
          }}
          onDragOver={(e) => {
            if (!node.isFolder) return;
            const source =
              draggedPathRef.current || e.dataTransfer.getData("text/plain");
            if (canDropInto(source, node.relPath)) {
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              if (dropTargetPath !== node.relPath) {
                setDropTargetPath(node.relPath);
              }
            }
          }}
          onDragLeave={() => {
            if (dropTargetPath === node.relPath) {
              setDropTargetPath(null);
            }
          }}
          onDrop={(e) => {
            if (!node.isFolder) return;
            e.preventDefault();
            const source =
              draggedPathRef.current || e.dataTransfer.getData("text/plain");
            setDropTargetPath(null);
            setDraggedPath(null);
            draggedPathRef.current = null;
            if (canDropInto(source, node.relPath)) {
              onMoveNode?.(source, node.relPath);
            }
          }}
          onClick={(e) => {
            if (isRenaming) return;
            if (node.isFolder) {
              toggleFolder(node.relPath);
            } else {
              onOpenNote(node, { newTab: e.metaKey || e.ctrlKey });
            }
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            openContextMenu(node, { x: e.clientX, y: e.clientY });
          }}
          style={{ paddingLeft: `${paddingLeft}px` }}
          className={`group flex h-[28px] cursor-pointer items-center gap-1 rounded-[5px] pr-1.5 text-[13px] transition-colors ${
            isDropTarget
              ? "bg-[var(--bg-hover)] ring-1 ring-[var(--accent-blue)]"
              : isActive
                ? "bg-[var(--bg-hover)] font-medium text-[var(--text-primary)]"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          }`}
        >
          {node.isFolder ? (
            <button
              type="button"
              aria-expanded={isExpanded}
              aria-label={`${isExpanded ? ES.sidebar.collapseFolder : ES.sidebar.expandFolder} ${node.name}`}
              onClick={(e) => {
                e.stopPropagation();
                toggleFolder(node.relPath);
              }}
              className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
            >
              {isExpanded ? (
                <ChevronDown className="h-3.5 w-3.5" strokeWidth={1.75} />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.75} />
              )}
            </button>
          ) : (
            <span className="w-4 shrink-0" />
          )}

          <span className="flex shrink-0 items-center justify-center text-[var(--text-secondary)]">
            {node.isFolder ? (
              isExpanded ? (
                <FolderOpen className="h-3.5 w-3.5" strokeWidth={1.75} />
              ) : (
                <Folder className="h-3.5 w-3.5" strokeWidth={1.75} />
              )
            ) : node.icon ? (
              <span className="text-xs leading-none">{node.icon}</span>
            ) : (
              <FileText className="h-3.5 w-3.5" strokeWidth={1.75} />
            )}
          </span>

          {isRenaming ? (
            <input
              type="text"
              value={renameDraft}
              autoFocus
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => setRenameDraft(e.target.value)}
              onBlur={() => commitRename(node)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitRename(node);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  cancelRename();
                }
              }}
              className="h-5 min-w-0 flex-1 rounded-[4px] border border-[var(--accent-blue)] bg-[var(--bg-canvas)] px-1 text-[13px] text-[var(--text-primary)] outline-none"
            />
          ) : (
            <span className="min-w-0 flex-1 truncate">
              {node.name || ES.editor.untitled}
            </span>
          )}

          {!isRenaming && (
            <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
              {node.isFolder && (
                <button
                  type="button"
                  aria-label={`${ES.sidebar.newSubpageIn} ${node.name}`}
                  title={ES.sidebar.newSubpage}
                  onClick={(e) => {
                    e.stopPropagation();
                    onCreateNote(node.relPath);
                  }}
                  className="flex h-5 w-5 items-center justify-center rounded-[4px] text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                >
                  <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
                </button>
              )}
              <button
                type="button"
                aria-label={`${ES.sidebar.nodeOptions} ${node.name}`}
                title={ES.topbar.moreOptions}
                onClick={(e) => {
                  e.stopPropagation();
                  const rect = e.currentTarget.getBoundingClientRect();
                  openContextMenu(node, { x: rect.left, y: rect.bottom + 4 });
                }}
                className="flex h-5 w-5 items-center justify-center rounded-[4px] text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
              >
                <MoreHorizontal className="h-3.5 w-3.5" strokeWidth={1.75} />
              </button>
            </div>
          )}
        </div>

        {node.isFolder && isExpanded && node.children.length > 0 && (
          <div>
            {node.children.map((child) => renderNode(child, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  if (nodes.length === 0) {
    return (
      <p className="px-2 py-2 text-[12px] text-[var(--text-muted)]">
        {ES.sidebar.emptyFolders}
      </p>
    );
  }

  return (
    <div className="relative space-y-0.5">
      {nodes.map((node) => renderNode(node, 0))}

      {draggedPath && onMoveNode && (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDropTargetPath("__root__");
          }}
          onDragLeave={() => {
            if (dropTargetPath === "__root__") setDropTargetPath(null);
          }}
          onDrop={(e) => {
            e.preventDefault();
            const source =
              draggedPathRef.current || e.dataTransfer.getData("text/plain");
            setDropTargetPath(null);
            setDraggedPath(null);
            draggedPathRef.current = null;
            if (source) {
              onMoveNode(source, "");
            }
          }}
          className={`mt-1 rounded-[5px] border border-dashed px-2 py-1.5 text-center text-[11.5px] transition-colors ${
            dropTargetPath === "__root__"
              ? "border-[var(--accent-blue)] bg-[var(--bg-hover)] text-[var(--text-primary)]"
              : "border-[var(--border-hairline)] text-[var(--text-muted)]"
          }`}
        >
          {ES.sidebar.moveToRoot}
        </div>
      )}

      {menuState && (() => {
        const clampedLeft = Math.max(8, Math.min(menuState.x, window.innerWidth - 200));
        const clampedTop = Math.max(8, Math.min(menuState.y, window.innerHeight - 240));
        const maxHeight = Math.max(120, window.innerHeight - clampedTop - 8);
        return (
        <div
          ref={menuRef}
          role="menu"
          style={{
            position: "fixed",
            left: `${clampedLeft}px`,
            top: `${clampedTop}px`,
            maxHeight: `${maxHeight}px`,
          }}
          className="z-50 min-w-[184px] overflow-y-auto rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] py-1 shadow-lg"
        >
          {menuState.node.isFolder && (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const target = menuState.node.relPath;
                  setMenuState(null);
                  onCreateNote(target);
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <FilePlus className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                <span>{ES.sidebar.newSubpage}</span>
              </button>
              {onCreateFolder && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const target = menuState.node.relPath;
                    setMenuState(null);
                    onCreateFolder(target);
                  }}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <FolderPlus className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                  <span>{ES.sidebar.newSubfolder}</span>
                </button>
              )}
            </>
          )}

          {onRenameNode && (
            <button
              type="button"
              role="menuitem"
              onClick={() => startRename(menuState.node)}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <Pencil className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
              <span>{ES.sidebar.rename}</span>
            </button>
          )}

          {!menuState.node.isFolder && onDuplicateNode && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const target = menuState.node;
                setMenuState(null);
                onDuplicateNode(target);
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <Copy className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
              <span>{ES.sidebar.duplicate}</span>
            </button>
          )}

          {onMoveToTrash && (
            <>
              <div className="my-1 h-px bg-[var(--border-hairline)]" />
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const target = menuState.node;
                  setMenuState(null);
                  onMoveToTrash(target);
                }}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] text-[var(--color-red-text)] hover:bg-[var(--bg-hover)]"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{ES.sidebar.moveToTrash}</span>
              </button>
            </>
          )}
        </div>
        );
      })()}
    </div>
  );
}
