import * as React from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { BookPlusIcon, FilePlusIcon, Loader2Icon, SearchIcon } from "lucide-react"
import { notify } from "@/components/blocks/notify"
import { useAppNavigate } from "@/components/blocks/router"
import { Inline, Stack } from "@/components/blocks/surfaces"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { useAuth } from "@/context/auth-context"
import { createTextIngestJob, getWikiTree, patchDocumentContent } from "@/lib/api"
import {
  buildDistillMarkdown,
  suggestDistillSlug,
  suggestDistillTitle,
  type ChatCitationChip,
} from "@/lib/chat-helpers"
import { buildWikiTargetUrl } from "@/lib/wiki-links"
import type { TextEdit } from "@/types"

const PAGE_TYPE_OPTIONS = [
  { value: "concept", label: "概念 (concept)" },
  { value: "entity", label: "实体 (entity)" },
  { value: "experience", label: "经验 (experience)" },
  { value: "ledger", label: "台账 (ledger)" },
  { value: "synthesis", label: "综合 (synthesis)" },
  { value: "comparison", label: "对比 (comparison)" },
  { value: "query", label: "问题 (query)" },
  { value: "page", label: "普通页面 (page)" },
] as const

const SLUG_SEGMENT_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export interface ChatDistillDialogProps {
  sessionId: string
  messageId: string
  content: string
  citations: readonly ChatCitationChip[]
  onClose: () => void
}

export function ChatDistillDialog({
  sessionId,
  messageId,
  content,
  citations,
  onClose,
}: ChatDistillDialogProps) {
  const { activeSpaceId } = useAuth()
  const navigate = useAppNavigate()
  const queryClient = useQueryClient()

  const treeQuery = useQuery({
    queryKey: ["wiki-tree", activeSpaceId, false],
    queryFn: () => getWikiTree({ exclude_hidden: true, archived: "exclude" }),
  })
  const folders = React.useMemo(() => treeQuery.data?.folders ?? [], [treeQuery.data])
  const documents = React.useMemo(() => treeQuery.data?.documents ?? [], [treeQuery.data])

  const defaultTitle = React.useMemo(() => suggestDistillTitle(content), [content])
  const defaultBody = React.useMemo(
    () => buildDistillMarkdown(content, citations),
    [content, citations],
  )

  const [mode, setMode] = React.useState<"create" | "append">("create")
  const [selectedFolder, setSelectedFolder] = React.useState<string>("")
  const [customFolder, setCustomFolder] = React.useState<string>("")
  const [title, setTitle] = React.useState<string>(defaultTitle)
  const [slug, setSlug] = React.useState<string>(() => suggestDistillSlug(defaultTitle))
  const [pageType, setPageType] = React.useState<string>("page")
  const [body, setBody] = React.useState<string>(defaultBody)

  const [docFilter, setDocFilter] = React.useState<string>("")
  const [targetDocId, setTargetDocId] = React.useState<string>(() => citations[0]?.documentId ?? "")
  const [sectionHeading, setSectionHeading] = React.useState<string>("")

  const effectiveFolder = (
    selectedFolder === "__custom__"
      ? customFolder
      : selectedFolder || folders[0]?.path || ""
  )
    .trim()
    .replace(/^\/+|\/+$/g, "")
    .replace(/^wiki\//i, "")

  const filteredDocs = React.useMemo(() => {
    const needle = docFilter.trim().toLowerCase()
    if (!needle) return documents.slice(0, 50)
    return documents
      .filter((doc) => {
        const t = (doc.title || "").toLowerCase()
        const rel = (doc.relative_path || doc.filename).toLowerCase()
        return t.includes(needle) || rel.includes(needle)
      })
      .slice(0, 50)
  }, [documents, docFilter])

  const invalidateWiki = React.useCallback(async (docId?: string) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["wiki-tree"] }),
      queryClient.invalidateQueries({ queryKey: ["wiki-overview"] }),
      queryClient.invalidateQueries({ queryKey: ["wiki-link-documents"] }),
      queryClient.invalidateQueries({ queryKey: ["documents"] }),
      queryClient.invalidateQueries({ queryKey: ["history"] }),
      ...(docId ? [queryClient.invalidateQueries({ queryKey: ["document", docId] })] : []),
    ])
  }, [queryClient])

  const submitMut = useMutation({
    mutationFn: async (): Promise<{ docId: string; kind: "create" | "append" }> => {
      const cleanBody = body.trim()
      if (!cleanBody) throw new Error("沉淀内容不能为空")

      if (mode === "create") {
        const cleanTitle = title.trim()
        if (!cleanTitle) throw new Error("请填写页面标题")
        const cleanSlug = slug.trim().replace(/\.md$/i, "")
        if (!SLUG_SEGMENT_RE.test(cleanSlug)) {
          throw new Error("文件名请使用英文小写 kebab-case（例如 hybrid-search-notes）")
        }
        if (effectiveFolder) {
          const validFolder = effectiveFolder.split("/").filter(Boolean).every((seg) => SLUG_SEGMENT_RE.test(seg))
          if (!validFolder) {
            throw new Error("目标目录每级需为英文小写 kebab-case（例如 engineering/search）")
          }
        }
        const targetPath = effectiveFolder
          ? `wiki/${effectiveFolder}/${cleanSlug}.md`
          : `wiki/${cleanSlug}.md`
        const res = await createTextIngestJob({
          mode: "direct",
          target_path: targetPath,
          title: cleanTitle,
          filename: `${cleanSlug}.md`,
          page_type: pageType,
          content: cleanBody,
          source_ref: `chat:${sessionId}:${messageId}`,
          on_conflict: "fail",
        })
        const createdId = res.document?.id ?? ""
        if (!createdId) throw new Error("页面已提交，但未返回文档 ID")
        return { docId: createdId, kind: "create" }
      }

      if (!targetDocId) throw new Error("请选择要追加的目标 Wiki 页面")
      const heading = sectionHeading.trim()
      const edits: TextEdit[] = heading
        ? [{ op: "append_section", heading, text: cleanBody, create_if_missing: true }]
        : [{ op: "append", text: `\n${cleanBody}\n` }]
      await patchDocumentContent(targetDocId, { edits })
      return { docId: targetDocId, kind: "append" }
    },
    onSuccess: async ({ docId, kind }) => {
      await invalidateWiki(docId)
      const destUrl = buildWikiTargetUrl(docId, { spaceId: activeSpaceId })
      notify.success(kind === "create" ? "已沉淀为新 Wiki 页面" : "已追加到目标 Wiki 页面", {
        action: {
          label: "打开页面",
          onClick: () => navigate(destUrl),
        },
        duration: 8000,
      })
      onClose()
    },
    onError: (err) => notify.error(err, "沉淀到 Wiki 失败"),
  })

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>沉淀到 Wiki</DialogTitle>
          <DialogDescription>
            将当前助手回答直接写入知识库，可新建独立页面或追加到已有页面的指定章节。
          </DialogDescription>
        </DialogHeader>

        <Stack gap="md">
          <div className="llmwiki-diff-mode-group w-fit" role="tablist" aria-label="沉淀方式">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "create"}
              className="llmwiki-diff-mode-btn"
              data-active={mode === "create" ? "true" : "false"}
              onClick={() => setMode("create")}
            >
              <FilePlusIcon className="size-3.5" />
              <span>新建 Wiki 页面</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "append"}
              className="llmwiki-diff-mode-btn"
              data-active={mode === "append" ? "true" : "false"}
              onClick={() => setMode("append")}
            >
              <BookPlusIcon className="size-3.5" />
              <span>追加到已有页面</span>
            </button>
          </div>

          {mode === "create" ? (
            <Stack gap="sm">
              <div className="llmwiki-meta-form-grid">
                <Stack gap="xs">
                  <Label htmlFor="distill-folder">目标目录</Label>
                  <Select
                    value={selectedFolder || folders[0]?.path || "__custom__"}
                    onValueChange={setSelectedFolder}
                  >
                    <SelectTrigger id="distill-folder" className="w-full">
                      <SelectValue placeholder="选择目录" />
                    </SelectTrigger>
                    <SelectContent>
                      {folders.map((folder) => (
                        <SelectItem key={folder.path} value={folder.path}>
                          {folder.display_name ? `${folder.path} (${folder.display_name})` : folder.path}
                        </SelectItem>
                      ))}
                      <SelectItem value="__custom__">自定义目录路径…</SelectItem>
                    </SelectContent>
                  </Select>
                </Stack>
                <Stack gap="xs">
                  <Label htmlFor="distill-page-type">页面类型</Label>
                  <Select value={pageType} onValueChange={setPageType}>
                    <SelectTrigger id="distill-page-type" className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {PAGE_TYPE_OPTIONS.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Stack>
              </div>

              {(selectedFolder === "__custom__" || folders.length === 0) ? (
                <Stack gap="xs">
                  <Label htmlFor="distill-custom-folder">自定义目录（英文小写 kebab-case，例如 notes/research）</Label>
                  <Input
                    id="distill-custom-folder"
                    placeholder="例如：engineering/search"
                    value={customFolder}
                    onChange={(e) => setCustomFolder(e.target.value)}
                  />
                </Stack>
              ) : null}

              <div className="llmwiki-meta-form-grid">
                <Stack gap="xs">
                  <Label htmlFor="distill-title">页面标题</Label>
                  <Input
                    id="distill-title"
                    value={title}
                    placeholder="输入页面标题"
                    onChange={(e) => setTitle(e.target.value)}
                  />
                </Stack>
                <Stack gap="xs">
                  <Label htmlFor="distill-slug">文件名（kebab-case，不含 .md）</Label>
                  <Input
                    id="distill-slug"
                    className="font-mono text-xs"
                    value={slug}
                    placeholder="例如：hybrid-search-summary"
                    onChange={(e) => setSlug(e.target.value)}
                  />
                </Stack>
              </div>
            </Stack>
          ) : (
            <Stack gap="sm">
              <Stack gap="xs">
                <Label htmlFor="distill-doc-filter">筛选已有页面</Label>
                <Inline gap="xs">
                  <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  <Input
                    id="distill-doc-filter"
                    placeholder="按标题或路径筛选…"
                    value={docFilter}
                    onChange={(e) => setDocFilter(e.target.value)}
                  />
                </Inline>
              </Stack>
              <Stack gap="xs">
                <Label htmlFor="distill-target-doc">目标 Wiki 页面</Label>
                <Select value={targetDocId} onValueChange={setTargetDocId}>
                  <SelectTrigger id="distill-target-doc" className="w-full">
                    <SelectValue placeholder={filteredDocs.length === 0 ? "没有可选页面" : "选择目标页面"} />
                  </SelectTrigger>
                  <SelectContent>
                    {filteredDocs.map((doc) => (
                      <SelectItem key={doc.id} value={doc.id}>
                        {doc.title || doc.filename} ({(doc.relative_path || doc.filename).replace(/^wiki\//i, "")})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Stack>
              <Stack gap="xs">
                <Label htmlFor="distill-section">追加到章节（可选，留空则追加至文末）</Label>
                <Input
                  id="distill-section"
                  placeholder="例如：补充记录（若章节不存在将自动新建）"
                  value={sectionHeading}
                  onChange={(e) => setSectionHeading(e.target.value)}
                />
              </Stack>
            </Stack>
          )}

          <Stack gap="xs">
            <Label htmlFor="distill-content">沉淀正文（Markdown，可编辑）</Label>
            <Textarea
              id="distill-content"
              rows={10}
              className="font-mono text-xs"
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
          </Stack>
        </Stack>

        <DialogFooter>
          <Button type="button" variant="outline" disabled={submitMut.isPending} onClick={onClose}>
            取消
          </Button>
          <Button type="button" disabled={submitMut.isPending} onClick={() => submitMut.mutate()}>
            {submitMut.isPending ? <Loader2Icon className="animate-spin" /> : null}
            <span>{mode === "create" ? "立即创建页面" : "追加到页面"}</span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
