import { memo, type ComponentProps } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { getPlatform } from '@/platform';

function ChangelogLink({ href, children, ...props }: ComponentProps<'a'>): JSX.Element {
  return (
    <a
      {...props}
      href={href}
      rel="noreferrer noopener"
      onClick={(event) => {
        if (href && /^https?:\/\//i.test(href)) {
          event.preventDefault();
          void getPlatform().files.openExternal(href);
        }
      }}
    >
      {children}
    </a>
  );
}

const COMPONENTS = {
  a: ChangelogLink,
};

const REMARK_PLUGINS = [remarkGfm];

export const ChangelogMarkdown = memo(function ChangelogMarkdown({
  content,
}: {
  content: string;
}): JSX.Element {
  return (
    <div className="markdown-body text-sm leading-relaxed text-text-secondary">
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={COMPONENTS}>
        {content}
      </ReactMarkdown>
    </div>
  );
});
