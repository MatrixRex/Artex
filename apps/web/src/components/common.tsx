import { useEffect, useState } from 'react'
import clsx from 'clsx'

/** Text input that saves on blur / Enter instead of on every keystroke. */
export function CommitInput({
  value,
  onCommit,
  multiline,
  className,
  placeholder,
  type,
}: {
  value: string | number
  onCommit: (v: string) => void
  multiline?: boolean
  className?: string
  placeholder?: string
  type?: string
}) {
  const [v, setV] = useState(String(value))
  useEffect(() => setV(String(value)), [value])
  const commit = () => v !== String(value) && onCommit(v)
  const common = {
    value: v,
    placeholder,
    className: clsx('field', className),
    onBlur: commit,
  }
  return multiline ? (
    <textarea {...common} rows={3} onChange={(e) => setV(e.target.value)} />
  ) : (
    <input
      {...common}
      type={type}
      onChange={(e) => setV(e.target.value)}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  )
}

/** A name shown as text that turns into an input to rename it (click when `clickToEdit`, or set `editing`).
 *  Enter or leaving the field saves; Escape cancels. */
export function InlineName({
  value,
  onRename,
  editing: editingProp,
  onEditingChange,
  clickToEdit,
  className,
  title,
}: {
  value: string
  onRename: (v: string) => void
  editing?: boolean
  onEditingChange?: (v: boolean) => void
  clickToEdit?: boolean
  className?: string
  title?: string
}) {
  const [own, setOwn] = useState(false)
  const editing = editingProp ?? own
  const setEditing = (v: boolean) => (onEditingChange ? onEditingChange(v) : setOwn(v))
  const [v, setV] = useState(value)
  useEffect(() => {
    if (editing) setV(value)
  }, [editing, value])
  if (!editing) {
    return (
      <span className={clsx('truncate', clickToEdit && 'cursor-text rounded-inner px-1 hover:bg-hover', className)} title={title} onClick={clickToEdit ? () => setEditing(true) : undefined}>
        {value}
      </span>
    )
  }
  const done = (save: boolean) => {
    setEditing(false)
    if (save && v.trim() && v.trim() !== value) onRename(v.trim())
  }
  return (
    <input
      autoFocus
      onFocus={(e) => e.target.select()}
      className={clsx('field px-1 py-0', className)}
      value={v}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => done(true)}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') done(true)
        if (e.key === 'Escape') done(false)
      }}
      onClick={(e) => e.stopPropagation()}
    />
  )
}
