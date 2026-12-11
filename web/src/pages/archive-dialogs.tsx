import * as React from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { notify } from "@/components/blocks/notify"
import { Actions, Stack } from "@/components/blocks/surfaces"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
  createArchiveFolder,
  deleteArchiveFolder,
  moveArchiveFolder,
  updateArchiveFileLocation,
  updateArchiveFolder,
} from "@/lib/api"
import { folderLabel, formatFolderPathLabel, type UiLang } from "@/lib/folder-labels"
import type { ArchiveFile, ArchiveFolder, FolderDeleteMode } from "@/types"

export type ArchiveDialogState =
  | { kind: "new-folder"; parentPath: string }
  | { kind: "rename-folder"; folder: ArchiveFolder }
  | { kind: "move-folder"; folder: ArchiveFolder }
  | { kind: "delete-folder"; folder: ArchiveFolder }
  | { kind: "move-file"; file: ArchiveFile }
  | null

export function ArchiveTreeDialogs({
  state,
  folders,
  lang,
  onClose,
}: {
  state: ArchiveDialogState
  folders: ArchiveFolder[]
  lang: UiLang
  onClose: () => void
}) {
  if (!state) return null
  const dialogKey =
    state.kind === "new-folder"
      ? `new:${state.parentPath}`
      : state.kind === "move-file"
        ? `file:${state.file.id}`
        : `${state.kind}:${state.folder.path}`
  return <ArchiveTreeDialogInner key={dialogKey} state={state} folders={folders} lang={lang} onClose={onClose} />
}

const ARCHIVE_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

function isCanonicalArchivePathInput(raw: string): boolean {
  const clean = raw.trim().replace(/^\/+|\/+$/g, "")
  if (!clean) return false
  const parts = clean.split("/").filter(Boolean)
  return parts.length <= 4 && parts.every((seg) => ARCHIVE_SLUG_RE.test(seg))
}

function ArchiveTreeDialogInner({
  state,
  folders,
  lang,
  onClose,
}: {
  state: NonNullable<ArchiveDialogState>
  folders: ArchiveFolder[]
  lang: UiLang
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const folderMap = React.useMemo(() => new Map(folders.map((f) => [f.path, f])), [folders])
  const [name, setName] = React.useState(() => {
    if (state.kind === "rename-folder") {
      const seg = state.folder.path.split("/").pop() || state.folder.path
      return folderLabel(seg, lang, state.folder)
    }
    if (state.kind === "move-file") return state.file.filename
    return ""
  })
  const [targetFolder, setTargetFolder] = React.useState(() => {
    if (state.kind === "new-folder") return state.parentPath
    if (state.kind === "move-folder") return state.folder.path
    if (state.kind === "move-file") return state.file.folder_path || "__root__"
    return ""
  })
  const [deleteMode, setDeleteMode] = React.useState<FolderDeleteMode>("empty")
  const [displayName, setDisplayName] = React.useState("")
  const [description, setDescription] = React.useState("")
  const [syncPolicy, setSyncPolicy] = React.useState<string>(() => {
    if (state.kind === "rename-folder") return state.folder.sync_policy ?? "inherit"
    return "inherit"
  })

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["archive-tree"] })

  const createFolderMut = useMutation({
    mutationFn: () => {
      const clean = name.trim().replace(/^\/+|\/+$/g, "")
      const fullPath = targetFolder ? `${targetFolder}/${clean}` : clean
      if (!isCanonicalArchivePathInput(fullPath)) {
        throw new Error("目录路径须为全英文小写 kebab-case（最多 4 级），中文请填显示名称")
      }
      return createArchiveFolder({
        path: fullPath,
        ...(displayName.trim() ? { display_name: displayName.trim() } : {}),
        ...(description.trim() ? { description: description.trim() } : {}),
        sync_policy: syncPolicy,
      })
    },
    onSuccess: async () => {
      notify.success("目录已创建")
      await invalidate()
      onClose()
    },
    onError: (err: Error) => notify.error(err, "创建目录失败"),
  })

  const renameFolderMut = useMutation({
    mutationFn: () => {
      if (state?.kind !== "rename-folder") throw new Error("invalid state")
      return updateArchiveFolder({
        path: state.folder.path,
        display_name: name.trim(),
        sync_policy: syncPolicy,
      })
    },
    onSuccess: async () => {
      notify.success("目录已更新")
      await invalidate()
      onClose()
    },
    onError: (err: Error) => notify.error(err, "更新目录失败"),
  })

  const moveFolderMut = useMutation({
    mutationFn: () => {
      if (state?.kind !== "move-folder") throw new Error("invalid state")
      const next = targetFolder.trim().replace(/^\/+|\/+$/g, "")
      if (!isCanonicalArchivePathInput(next)) {
        throw new Error("目标路径须为全英文小写 kebab-case（最多 4 级）")
      }
      return moveArchiveFolder(state.folder.path, next)
    },
    onSuccess: async () => {
      notify.success("目录已移动")
      await invalidate()
      onClose()
    },
    onError: (err: Error) => notify.error(err, "移动目录失败"),
  })

  const deleteFolderMut = useMutation({
    mutationFn: () => {
      if (state?.kind !== "delete-folder") throw new Error("invalid state")
      return deleteArchiveFolder(state.folder.path, deleteMode)
    },
    onSuccess: async () => {
      notify.success("目录已删除")
      await invalidate()
      onClose()
    },
    onError: (err: Error) => notify.error(err, "删除目录失败"),
  })

  const moveFileMut = useMutation({
    mutationFn: () => {
      if (state?.kind !== "move-file") throw new Error("invalid state")
      const nextFolder = targetFolder === "__root__" ? "" : targetFolder
      return updateArchiveFileLocation(state.file.id, {
        folder_path: nextFolder,
        filename: name.trim(),
      })
    },
    onSuccess: async (updated) => {
      notify.success("文件位置已更新")
      await invalidate()
      await queryClient.invalidateQueries({ queryKey: ["archive-file", updated.id] })
      onClose()
    },
    onError: (err: Error) => notify.error(err, "移动/重命名文件失败"),
  })

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
        {state.kind === "new-folder" && (
          <>
            <DialogHeader>
              <DialogTitle>新建档案目录</DialogTitle>
              <DialogDescription>
                {state.parentPath ? `父目录：${state.parentPath}/` : "创建在根目录"}
              </DialogDescription>
            </DialogHeader>
            <Stack gap="xs">
              <Label htmlFor="archive-new-folder-name">目录路径（必填，英文 kebab-case）</Label>
              <Input
                id="archive-new-folder-name"
                autoFocus
                placeholder="例如：docs/specs 或 experience"
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && name.trim()) createFolderMut.mutate()
                }}
              />
              <p className="text-xs text-muted-foreground">
                仅允许英文小写字母、数字与连字符，支持 / 多级（最多 4 级），例如 docs/2026。
              </p>
            </Stack>
            <Stack gap="xs">
              <Label htmlFor="archive-new-folder-display">显示名称（可选，中文）</Label>
              <Input
                id="archive-new-folder-display"
                placeholder="例如：架构规格"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
              />
            </Stack>
            <Stack gap="xs">
              <Label htmlFor="archive-new-folder-desc">目录说明（可选）</Label>
              <Input
                id="archive-new-folder-desc"
                placeholder="例如：存放设计文档与接口规范"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </Stack>
            <Stack gap="xs">
              <Label htmlFor="archive-new-folder-sync">同步策略</Label>
              <Select value={syncPolicy} onValueChange={setSyncPolicy}>
                <SelectTrigger id="archive-new-folder-sync" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="inherit">继承上级（inherit）</SelectItem>
                  <SelectItem value="auto">自动同步（auto）</SelectItem>
                  <SelectItem value="manual">手动触发（manual）</SelectItem>
                  <SelectItem value="ignore">忽略（ignore）</SelectItem>
                </SelectContent>
              </Select>
            </Stack>
            <DialogFooter>
              <Actions align="end">
                <Button variant="ghost" onClick={onClose}>取消</Button>
                <Button disabled={!name.trim() || createFolderMut.isPending} onClick={() => createFolderMut.mutate()}>
                  创建
                </Button>
              </Actions>
            </DialogFooter>
          </>
        )}

        {state.kind === "rename-folder" && (
          <>
            <DialogHeader>
              <DialogTitle>重命名目录显示名</DialogTitle>
              <DialogDescription>{state.folder.path}</DialogDescription>
            </DialogHeader>
            <Stack gap="xs">
              <Label htmlFor="archive-rename-folder-name">目录显示名</Label>
              <Input
                id="archive-rename-folder-name"
                autoFocus
                placeholder="输入显示名称"
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && name.trim()) renameFolderMut.mutate()
                }}
              />
              <p className="text-xs text-muted-foreground">
                仅修改侧栏展示名，不改变实际路径。
              </p>
            </Stack>
            <Stack gap="xs">
              <Label htmlFor="archive-rename-folder-sync">同步策略</Label>
              <Select value={syncPolicy} onValueChange={setSyncPolicy}>
                <SelectTrigger id="archive-rename-folder-sync" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="inherit">继承上级（inherit）</SelectItem>
                  <SelectItem value="auto">自动同步（auto）</SelectItem>
                  <SelectItem value="manual">手动触发（manual）</SelectItem>
                  <SelectItem value="ignore">忽略（ignore）</SelectItem>
                </SelectContent>
              </Select>
            </Stack>
            <DialogFooter>
              <Actions align="end">
                <Button variant="ghost" onClick={onClose}>取消</Button>
                <Button disabled={!name.trim() || renameFolderMut.isPending} onClick={() => renameFolderMut.mutate()}>
                  保存
                </Button>
              </Actions>
            </DialogFooter>
          </>
        )}

        {state.kind === "move-folder" && (
          <>
            <DialogHeader>
              <DialogTitle>移动 / 重命名目录路径</DialogTitle>
              <DialogDescription>原路径：{state.folder.path}</DialogDescription>
            </DialogHeader>
            <Stack gap="xs">
              <Label htmlFor="archive-move-folder-path">目标路径</Label>
              <Input
                id="archive-move-folder-path"
                autoFocus
                value={targetFolder}
                onChange={(e) => setTargetFolder(e.target.value)}
                placeholder="输入新路径，如 docs/archive"
              />
              <p className="text-xs text-muted-foreground">
                输入移动或重命名后的完整相对路径，目录下文件将一并迁移。
              </p>
            </Stack>
            <DialogFooter>
              <Actions align="end">
                <Button variant="ghost" onClick={onClose}>取消</Button>
                <Button disabled={!targetFolder.trim() || moveFolderMut.isPending} onClick={() => moveFolderMut.mutate()}>
                  移动
                </Button>
              </Actions>
            </DialogFooter>
          </>
        )}

        {state.kind === "delete-folder" && (
          <>
            <DialogHeader>
              <DialogTitle>删除目录「{state.folder.path}」</DialogTitle>
              <DialogDescription>选择目录下已有文件的处理方式：</DialogDescription>
            </DialogHeader>
            <Stack gap="xs">
              <Label htmlFor="archive-delete-folder-mode">文件处理方式</Label>
              <Select value={deleteMode} onValueChange={(v) => setDeleteMode(v as FolderDeleteMode)}>
                <SelectTrigger id="archive-delete-folder-mode" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="empty">仅当目录为空时删除</SelectItem>
                  <SelectItem value="move_to_parent">将文件移到上级目录后删除</SelectItem>
                  <SelectItem value="cascade">级联删除目录及所有文件</SelectItem>
                </SelectContent>
              </Select>
            </Stack>
            <DialogFooter>
              <Actions align="end">
                <Button variant="ghost" onClick={onClose}>取消</Button>
                <Button variant="destructive" disabled={deleteFolderMut.isPending} onClick={() => deleteFolderMut.mutate()}>
                  确认删除
                </Button>
              </Actions>
            </DialogFooter>
          </>
        )}

        {state.kind === "move-file" && (
          <>
            <DialogHeader>
              <DialogTitle>重命名 / 移动文件</DialogTitle>
              <DialogDescription>{state.file.relative_path}</DialogDescription>
            </DialogHeader>
            <Stack gap="md">
              <Stack gap="xs">
                <Label htmlFor="archive-move-file-name">文件名</Label>
                <Input
                  id="archive-move-file-name"
                  autoFocus
                  placeholder="文件名"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </Stack>
              <Stack gap="xs">
                <Label htmlFor="archive-move-file-folder">目标目录</Label>
                <Select value={targetFolder} onValueChange={setTargetFolder}>
                  <SelectTrigger id="archive-move-file-folder" className="w-full"><SelectValue placeholder="选择目标目录" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__root__">（根目录）</SelectItem>
                    {folders.map((f) => {
                      const display = formatFolderPathLabel(f.path, lang, folderMap)
                      return (
                        <SelectItem key={f.path} value={f.path}>
                          {display && display !== f.path ? `${display} (${f.path})` : f.path}
                        </SelectItem>
                      )
                    })}
                  </SelectContent>
                </Select>
              </Stack>
            </Stack>
            <DialogFooter>
              <Actions align="end">
                <Button variant="ghost" onClick={onClose}>取消</Button>
                <Button disabled={!name.trim() || moveFileMut.isPending} onClick={() => moveFileMut.mutate()}>
                  保存
                </Button>
              </Actions>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
