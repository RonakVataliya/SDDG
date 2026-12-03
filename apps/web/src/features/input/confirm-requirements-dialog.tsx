import { CheckCircle2Icon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import { pastedPageCount, plural } from '@/lib/utils'

/**
 * The gate between the input box and the AI extractor. Text from a live meeting or a document is only a draft
 * until the user (and the client, if they are in the meeting) reads it and confirms it is what they need.
 */
export function ConfirmRequirementsDialog({
  open,
  onOpenChange,
  text,
  sources,
  onConfirm,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  text: string
  sources: string[]
  onConfirm: () => void
}) {
  const [checked, setChecked] = useState(false)
  useEffect(() => {
    if (open) setChecked(false) // confirm again every time: the text may have changed since
  }, [open])

  const lines = text.split('\n').filter((l) => l.trim()).length
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogTitle>Confirm the requirements</DialogTitle>
        <DialogDescription>
          Read this with your client. Only after you confirm is it sent to the AI extractor, which splits it into
          requirement statements. To change anything, choose Keep editing.
        </DialogDescription>
        <div className="mt-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2 text-[12px] text-slate">
          <span>
            {plural(lines, 'line')} · {text.length.toLocaleString()} characters · {plural(pastedPageCount(text), 'page')}
          </span>
          {sources.map((s) => (
            <Badge key={s} tone="neutral">
              {s}
            </Badge>
          ))}
        </div>
        <pre
          aria-label="Requirements to send"
          tabIndex={0}
          className="max-h-[45vh] overflow-auto rounded-lg border border-rule bg-field px-4 py-3 font-sans text-[13px] leading-6 whitespace-pre-wrap"
        >
          {text.trim()}
        </pre>
        <label className="flex items-start gap-2.5 text-[13px]">
          <Checkbox checked={checked} onCheckedChange={(v) => setChecked(v === true)} className="mt-0.5" />
          <span>My client and I have checked this text, and these are the requirements we need.</span>
        </label>
        </div>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="secondary">Keep editing</Button>
          </DialogClose>
          <Button disabled={!checked} onClick={onConfirm}>
            <CheckCircle2Icon /> Confirm and send to AI extractor
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
