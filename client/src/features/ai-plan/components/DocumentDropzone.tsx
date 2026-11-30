import { useId, useState, type DragEvent } from 'react';
import { FileCode, FileText, FileUp, Presentation, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ProgressBar } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { ACCEPT_ATTRIBUTE, MAX_FILES, fileProblem, formatFileSize, formatMb, sameFile, totalSize } from '../lib/file';

interface DocumentDropzoneProps {
  files: File[];
  onChange: (files: File[]) => void;
  /** Total size the server accepts for all the documents together. */
  maxBytes: number;
  disabled?: boolean;
}

const iconFor = (name: string) => {
  const lower = name.toLowerCase();
  if (lower.endsWith('.pptx')) return Presentation;
  if (lower.endsWith('.md') || lower.endsWith('.markdown') || lower.endsWith('.txt')) return FileCode;
  return FileText;
};

/**
 * The documents of one plan: drop or pick several (and add more later), see each with its size and what is wrong
 * with it, and watch the total against the limit the server enforces on the whole upload.
 */
export const DocumentDropzone = ({ files, onChange, maxBytes, disabled = false }: DocumentDropzoneProps) => {
  const { t } = useTranslation('aiPlan');
  const inputId = useId();
  const [dragging, setDragging] = useState(false);
  const [notice, setNotice] = useState('');

  const total = totalSize(files);
  const over = total > maxBytes;

  const add = (incoming: File[]) => {
    const next = [...files];
    let skipped = 0;
    for (const file of incoming) {
      if (next.some(existing => sameFile(existing, file))) continue;
      if (next.length >= MAX_FILES) {
        skipped += 1;
        continue;
      }
      next.push(file);
    }
    setNotice(skipped > 0 ? t('upload.tooMany', { max: MAX_FILES }) : '');
    onChange(next);
  };

  const drop = (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    setDragging(false);
    if (disabled) return;
    add(Array.from(event.dataTransfer.files ?? []));
  };

  return (
    <div className="space-y-3">
      <label
        htmlFor={inputId}
        onDragOver={event => { event.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={drop}
        className={cn(
          'flex cursor-pointer flex-col items-center gap-1.5 rounded-2xl border-2 border-dashed border-border-strong bg-surface-sunken px-4 py-6 text-center transition-colors',
          'hover:border-primary hover:bg-info-bg has-focus-visible:border-primary has-focus-visible:ring-2 has-focus-visible:ring-primary has-focus-visible:ring-offset-2',
          dragging && 'border-primary bg-info-bg',
          disabled && 'pointer-events-none opacity-60',
        )}
      >
        <FileUp aria-hidden className="size-7 text-text-subtle" />
        <span className="text-sm font-medium text-text-strong">{files.length > 0 ? t('upload.addMore') : t('upload.dropTitle')}</span>
        <span className="text-xs text-text-subtle">{t('upload.dropHint', { size: formatMb(maxBytes), max: MAX_FILES })}</span>
        <input
          id={inputId}
          type="file"
          multiple
          accept={ACCEPT_ATTRIBUTE}
          disabled={disabled}
          className="sr-only"
          onChange={event => {
            add(Array.from(event.target.files ?? []));
            // The same file can be chosen again after a fix
            event.target.value = '';
          }}
        />
      </label>

      {notice && <p role="alert" className="text-xs font-medium text-danger-fg">{notice}</p>}

      {files.length > 0 && (
        <>
          <ul aria-label={t('upload.fileList')} className="space-y-2">
            {files.map(file => {
              const problem = fileProblem(file, maxBytes);
              const Icon = iconFor(file.name);
              return (
                <li
                  key={`${file.name}:${file.size}`}
                  className={cn('flex items-center gap-3 rounded-xl border bg-surface-raised px-3 py-2', problem ? 'border-danger-border' : 'border-border')}
                >
                  <Icon aria-hidden className="size-5 shrink-0 text-text-subtle" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-text-strong" dir="auto">{file.name}</span>
                    <span className="block text-xs tabular-nums text-text-subtle">{formatFileSize(file.size)}</span>
                    {problem && <span role="alert" className="block text-xs font-medium text-danger-fg">{t(`upload.fileProblem.${problem}`, { size: formatMb(maxBytes) })}</span>}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    disabled={disabled}
                    onClick={() => { setNotice(''); onChange(files.filter(item => item !== file)); }}
                    aria-label={t('upload.removeFile', { name: file.name })}
                    className="size-10 md:size-9"
                  >
                    <X aria-hidden />
                  </Button>
                </li>
              );
            })}
          </ul>

          <div className="space-y-1">
            <ProgressBar
              value={Math.min(100, (total / maxBytes) * 100)}
              label={t('upload.totalLabel')}
              className={cn(over && '[&_[role=progressbar]>div]:bg-danger-fg')}
            />
            <p role={over ? 'alert' : 'status'} className={cn('text-xs tabular-nums', over ? 'font-medium text-danger-fg' : 'text-text-subtle')}>
              {over
                ? t('upload.totalOver', { total: formatMb(total), max: formatMb(maxBytes) })
                : t('upload.total', { total: formatMb(total), max: formatMb(maxBytes) })}
            </p>
          </div>
        </>
      )}
    </div>
  );
};
