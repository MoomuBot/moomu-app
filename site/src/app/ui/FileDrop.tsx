import { useState } from 'react';
import { AttachmentUpload, type AttachmentUploadItem } from '@/components/motion/attachment-upload';

interface FileDropProps {
  label: string;
  title?: string;
  description: string;
  accept: string;
  maxFiles?: number;
  maxBytes?: number;
  disabled?: boolean;
  compact?: boolean;
  row?: AttachmentUploadItem;
  onFiles: (files: File[]) => void;
  onRetry?: (item: AttachmentUploadItem) => void;
  onRemove?: (item: AttachmentUploadItem) => void;
}

// The browser only checks "accept" in the file picker. Apply the same rules
// on drop, before handing off to the specific importer or media validator.
export function FileDrop({
  label, title, description, accept, maxFiles = 1, maxBytes, disabled,
  compact, row, onFiles, onRetry, onRemove,
}: FileDropProps) {
  const [issue, setIssue] = useState('');
  const choices = accept.toLowerCase().split(',').map(c => c.trim());
  const allowed = (file: File) => choices.some(choice =>
    choice.startsWith('.') ? file.name.toLowerCase().endsWith(choice) :
      choice.endsWith('/*') ? file.type.startsWith(choice.slice(0, -1)) : file.type === choice);
  return <div className="min-w-0 w-full" onDragOver={e => e.preventDefault()} onDrop={e => e.preventDefault()}>
    <AttachmentUpload
      value={row ? [row] : []}
      title={title ?? (maxFiles === 1 ? 'Drop a file or browse' : 'Drop files or browse')}
      description={description}
      labels={{ input: label }}
      attachmentsLabel={label}
      className="min-w-0 [&>section]:mt-2 [&>section>h3]:sr-only"
      classNames={{
        dropzone: compact ? 'min-h-32 px-5 py-4 [&>span:nth-child(2)]:mb-1.5 [&>span:nth-child(2)]:size-8' : 'min-h-44 px-5',
        list: 'mt-0',
      }}
      accept={accept}
      multiple={maxFiles !== 1}
      maxFiles={maxFiles + (row ? 1 : 0)}
      maxFileSize={maxBytes}
      disabled={disabled}
      onFilesRejected={(_, reason) => setIssue(reason === 'max-files'
        ? (maxFiles === 1 ? 'Choose one file at a time.' : `Choose up to ${maxFiles} files at a time.`)
        : 'This file exceeds the size limit. Choose a smaller file.')}
      onFilesAdded={(_, files) => {
        const invalid = files.find(f => !allowed(f));
        if (invalid) {
          setIssue(`Unsupported file type for ${invalid.name}. Choose one of the listed formats.`);
          return;
        }
        setIssue('');
        onFiles(files);
      }}
      onRetry={onRetry}
      onRemove={item => { setIssue(''); onRemove?.(item); }}
    />
    {issue && <p role="alert" className="mt-2 text-sm break-words text-destructive">{issue}</p>}
  </div>;
}
