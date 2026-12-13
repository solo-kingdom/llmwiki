import * as React from "react"
import { KeyboardIcon } from "lucide-react"
import { Inline, ScrollRegion, Stack } from "@/components/blocks/surfaces"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Kbd, KbdGroup } from "@/components/ui/kbd"
import {
  SHORTCUT_GROUPS,
  formatShortcutKey,
  isMacPlatform,
} from "@/lib/shortcuts"

export function ShortcutsDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const isMac = React.useMemo(() => isMacPlatform(), [])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[82vh] flex-col sm:max-w-lg"
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>
            <Inline gap="sm">
              <KeyboardIcon className="size-4 llmwiki-tone-indigo" aria-hidden="true" />
              <span>快捷键速查</span>
            </Inline>
          </DialogTitle>
          <DialogDescription>
            在非输入状态下按 <Kbd>?</Kbd> 可随时唤起此面板；当前按键提示已按 {isMac ? "macOS" : "Windows / Linux"} 习惯适配。
          </DialogDescription>
        </DialogHeader>

        <ScrollRegion name="shortcuts" label="快捷键列表">
          <Stack gap="md">
            {SHORTCUT_GROUPS.map((group) => (
              <section key={group.id} aria-label={group.title} className="llmwiki-shortcuts-group">
                <h3 className="llmwiki-shortcuts-group-title">{group.title}</h3>
                <ul className="llmwiki-shortcuts-list">
                  {group.items.map((item) => (
                    <li key={item.id} className="llmwiki-shortcuts-row">
                      <div className="min-w-0 flex-1">
                        <div className="text-sm text-foreground">{item.label}</div>
                        {item.description ? (
                          <div className="text-xs text-muted-foreground">{item.description}</div>
                        ) : null}
                      </div>
                      <KbdGroup className="shrink-0">
                        {item.keys.map((token, idx) => (
                          <React.Fragment key={`${item.id}-${token}-${idx}`}>
                            {!isMac && idx > 0 ? <span className="text-[11px] text-muted-foreground">+</span> : null}
                            <Kbd>{formatShortcutKey(token, isMac)}</Kbd>
                          </React.Fragment>
                        ))}
                      </KbdGroup>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </Stack>
        </ScrollRegion>
      </DialogContent>
    </Dialog>
  )
}
