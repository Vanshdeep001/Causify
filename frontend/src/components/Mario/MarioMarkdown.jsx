/* -------------------------------------------------------
 * MarioMarkdown.jsx — an answer, with its file names made clickable
 *
 * Raw HTML is not rendered, and images are dropped: loading one would let text
 * hidden in a project file send data to a server of its choosing.
 * ------------------------------------------------------- */

import React, { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { findPath, openAt } from '../../services/mario/project';

const CodeBlock = ({ children }) => {
  const [copied, setCopied] = useState(false);
  const code = String(children?.props?.children ?? '').replace(/\n$/, '');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch { /* the text can still be selected by hand */ }
  };
  return (
    <div className="mp-code">
      <button type="button" className="mp-copy" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
      <pre>{children}</pre>
    </div>
  );
};

const InlineCode = ({ className, children }) => {
  const text = String(children);
  const at = !className && /^([^\s:]*[./][^\s:]*)(?::(\d+))?(?:-\d+)?$/.exec(text);
  const path = at && findPath(at[1]);
  if (!path) return <code className={className}>{children}</code>;
  return (
    <button type="button" className="mp-file" title={`Open ${path}`} onClick={() => openAt(path, Number(at[2]) || 0)}>
      {text}
    </button>
  );
};

const components = {
  pre: CodeBlock,
  code: InlineCode,
  img: ({ alt }) => (alt ? <em>{alt}</em> : null),
  a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>,
  table: ({ children }) => <div className="mp-table"><table>{children}</table></div>,
};

const plugins = [remarkGfm];

const MarioMarkdown = React.memo(({ text }) => (
  <div className="mp-md">
    <ReactMarkdown remarkPlugins={plugins} components={components}>{text}</ReactMarkdown>
  </div>
));

export default MarioMarkdown;
