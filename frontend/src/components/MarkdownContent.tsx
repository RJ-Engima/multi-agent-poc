import { Check, Copy } from 'lucide-react';
import { isValidElement, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

function extractText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractText).join('');
  if (isValidElement(node)) {
    const props = node.props as { children?: ReactNode };
    return extractText(props.children);
  }
  return '';
}

function FramedCodeBlock({ children }: { children?: ReactNode }) {
  const [copied, setCopied] = useState(false);

  let lang = '';
  let codeText = '';

  if (isValidElement(children)) {
    const props = children.props as { className?: string; children?: ReactNode };
    const match = /language-([\w-]+)/.exec(props.className || '');
    lang = match ? match[1] : '';
    codeText = extractText(props.children).replace(/\n$/, '');
  } else {
    codeText = extractText(children).replace(/\n$/, '');
  }

  return (
    <div className="my-4 overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-muted)]">
      <div className="flex items-center justify-between border-b border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3.5 py-2 text-[12px] text-[var(--ink-muted)]">
        <span className="font-mono-code uppercase tracking-wider">{lang || 'code'}</span>
        <button
          type="button"
          onClick={() => {
            navigator.clipboard?.writeText(codeText).catch(() => {});
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1400);
          }}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-0.5 text-[12px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
        >
          {copied ? (
            <Check className="h-3.5 w-3.5 text-[var(--status-ok)]" />
          ) : (
            <Copy className="h-3.5 w-3.5" />
          )}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="font-mono-code m-0 overflow-x-auto p-4 text-[14px] leading-[1.65] text-[var(--ink-primary)]">
        <code>{codeText}</code>
      </pre>
    </div>
  );
}

export function MarkdownContent({ content }: { content: string }) {
  if (!content) return null;

  return (
    <div className="space-y-3 break-words text-[16px] leading-[1.75] text-[var(--ink-primary)]">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: ({ children }) => (
            <h1 className="mt-6 mb-2 text-[24px] leading-[1.35] font-semibold text-[var(--ink-primary)] first:mt-0">
              {children}
            </h1>
          ),
          h2: ({ children }) => (
            <h2 className="mt-5 mb-2 text-[20px] leading-[1.4] font-semibold text-[var(--ink-primary)] first:mt-0">
              {children}
            </h2>
          ),
          h3: ({ children }) => (
            <h3 className="mt-4 mb-1.5 text-[18px] leading-[1.45] font-semibold text-[var(--ink-primary)] first:mt-0">
              {children}
            </h3>
          ),
          h4: ({ children }) => (
            <h4 className="mt-4 mb-1.5 text-[16px] leading-[1.5] font-semibold text-[var(--ink-primary)] first:mt-0">
              {children}
            </h4>
          ),
          p: ({ children }) => (
            <p className="my-3 text-[16px] leading-[1.75] text-[var(--ink-primary)] first:mt-0 last:mb-0">
              {children}
            </p>
          ),
          ul: ({ children }) => (
            <ul className="my-3 list-disc space-y-1.5 pl-6 text-[16px] leading-[1.75] text-[var(--ink-primary)]">
              {children}
            </ul>
          ),
          ol: ({ children }) => (
            <ol className="my-3 list-decimal space-y-1.5 pl-6 text-[16px] leading-[1.75] text-[var(--ink-primary)]">
              {children}
            </ol>
          ),
          li: ({ children }) => (
            <li className="pl-1 leading-[1.75] text-[var(--ink-primary)]">{children}</li>
          ),
          blockquote: ({ children }) => (
            <blockquote className="my-4 rounded-r-xl border-l-2 border-[var(--accent)] bg-[var(--bg-surface-muted)]/60 py-2.5 pr-4 pl-4 text-[14px] leading-[1.7] text-[var(--ink-secondary)]">
              {children}
            </blockquote>
          ),
          hr: () => <hr className="my-6 border-0 border-t border-[var(--border-hairline)]" />,
          a: ({ href, children }) => (
            <a
              href={href}
              target="_blank"
              rel="noreferrer"
              className="text-[var(--accent)] underline decoration-[var(--accent)]/40 underline-offset-4 hover:decoration-[var(--accent)]"
            >
              {children}
            </a>
          ),
          strong: ({ children }) => (
            <strong className="font-semibold text-[var(--ink-primary)]">{children}</strong>
          ),
          table: ({ children }) => (
            <div className="my-4 overflow-x-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]">
              <table className="w-full border-collapse text-left text-[14px] leading-[1.6]">
                {children}
              </table>
            </div>
          ),
          thead: ({ children }) => (
            <thead className="border-b border-[var(--border-hairline)] bg-[var(--bg-surface-muted)]">
              {children}
            </thead>
          ),
          tbody: ({ children }) => (
            <tbody className="divide-y divide-[var(--border-hairline)]">{children}</tbody>
          ),
          tr: ({ children }) => (
            <tr className="transition-colors hover:bg-[var(--bg-hover)]">{children}</tr>
          ),
          th: ({ children }) => (
            <th className="px-4 py-2.5 text-[14px] font-semibold whitespace-nowrap text-[var(--ink-primary)]">
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className="px-4 py-2.5 align-top text-[14px] leading-[1.6] text-[var(--ink-primary)]">
              {children}
            </td>
          ),
          pre: ({ children }) => <FramedCodeBlock>{children}</FramedCodeBlock>,
          code: ({ children }) => (
            <code className="font-mono-code rounded border border-[var(--border-hairline)] bg-[var(--bg-surface-muted)] px-1.5 py-0.5 text-[14px] text-[var(--ink-primary)]">
              {children}
            </code>
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
