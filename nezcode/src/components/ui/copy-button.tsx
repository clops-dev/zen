import { Copy, Check } from 'lucide-react';
import { useState } from 'react';
import { copyToClipboard } from '@/lib/copy';

export const CopyButton = ({ text, className = '' }: { text: string; className?: string }) => {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (!(await copyToClipboard(text))) return;
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };
  return (
    <button
      type="button"
      onClick={copy}
      aria-label={`Copy ${text}`}
      className={`shrink-0 inline-flex items-center gap-1.5 min-h-9 px-2.5 rounded-md text-sm font-medium text-white/70 hover:text-white hover:bg-white/10 ${className}`}
    >
      {copied ? <Check size={15} /> : <Copy size={15} />}
      <span aria-live="polite">{copied ? 'Copied' : 'Copy'}</span>
    </button>
  );
};

/** Text to copy: always on black, like a terminal. */
export const Code = ({ text }: { text: string }) => (
  <div className="flex items-start gap-2 rounded-lg bg-[#141417] text-white p-2 pl-4">
    <pre className="min-w-0 flex-1 overflow-x-auto py-1.5 text-[15px] leading-6 whitespace-pre">{text}</pre>
    <CopyButton text={text} />
  </div>
);
