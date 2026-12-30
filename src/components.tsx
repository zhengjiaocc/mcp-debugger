import { useState, useRef, useEffect, type ReactNode } from 'react';
import { publicMode } from './runtime';
import {
  Braces,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileJson2,
  X,
  Search,
  Command,
  ArrowUpRight,
  Terminal,
  ExternalLink,
} from 'lucide-react';
import { json } from './lib';
import type { Schema } from './types';

export function IconButton({
  label,
  children,
  onClick,
  className = '',
  disabled = false,
}: {
  label: string;
  children: ReactNode;
  onClick?: () => void;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className={`icon-button ${className}`}
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  );
}
export function CopyButton({ value, notify }: { value: string; notify: (text: string) => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <IconButton
      label="复制内容"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          notify('复制失败，请手动选择内容复制');
        }
      }}
    >
      {copied ? <Check size={14} /> : <Copy size={14} />}
    </IconButton>
  );
}
function tokens(line: string) {
  return line
    .split(/("(?:\\.|[^"\\])*"\s*:|"(?:\\.|[^"\\])*"|\b(?:true|false|null)\b|-?\b\d+(?:\.\d+)?\b)/g)
    .map((part, i) => (
      <span
        key={i}
        className={
          /^".*:\s*$/.test(part)
            ? 'json-key'
            : part.startsWith('"')
              ? 'json-string'
              : /^(true|false|null)$/.test(part)
                ? 'json-keyword'
                : /^-?\d/.test(part)
                  ? 'json-number'
                  : undefined
        }
      >
        {part}
      </span>
    ));
}
export function Code({
  value,
  editable = false,
  onChange,
  label = 'JSON 内容',
}: {
  value: string;
  editable?: boolean;
  onChange?: (value: string) => void;
  label?: string;
}) {
  const pre = useRef<HTMLPreElement>(null);
  const lines = value.split('\n');
  const gutter = useRef<HTMLDivElement>(null);
  return (
    <div className={`code-editor ${editable ? 'editable' : ''}`}>
      <div ref={gutter} className="line-numbers" aria-hidden="true">
        {lines.map((_, index) => (
          <div key={index}>{index + 1}</div>
        ))}
      </div>
      <div className="code-surface">
        <pre ref={pre} aria-hidden={editable}>
          {lines.map((line, i) => (
            <div key={i}>
              {tokens(line) || '\u00a0'}
              {line === '' ? '\u00a0' : ''}
            </div>
          ))}
        </pre>
        {editable && (
          <textarea
            aria-label={label}
            value={value}
            onChange={(event) => onChange?.(event.target.value)}
            spellCheck={false}
            onScroll={(event) => {
              if (gutter.current) gutter.current.scrollTop = event.currentTarget.scrollTop;
              if (pre.current) {
                pre.current.scrollTop = event.currentTarget.scrollTop;
                pre.current.scrollLeft = event.currentTarget.scrollLeft;
              }
            }}
            onKeyDown={(event) => {
              if (event.key === 'Tab') {
                event.preventDefault();
                const el = event.currentTarget;
                const start = el.selectionStart;
                onChange?.(value.slice(0, start) + '  ' + value.slice(el.selectionEnd));
                requestAnimationFrame(() => {
                  el.selectionStart = el.selectionEnd = start + 2;
                });
              }
            }}
          />
        )}
      </div>
    </div>
  );
}
export function Tree({
  value,
  name = 'response',
  depth = 0,
}: {
  value: unknown;
  name?: string;
  depth?: number;
}) {
  const [open, setOpen] = useState(depth < 3);
  const compound = value !== null && typeof value === 'object';
  const entries = compound ? Object.entries(value as object) : [];
  return (
    <div className="tree-node">
      <button
        className="tree-line"
        onClick={() => compound && setOpen(!open)}
        style={{ paddingLeft: 18 + depth * 18 }}
      >
        {compound ? (
          open ? (
            <ChevronDown size={13} />
          ) : (
            <ChevronRight size={13} />
          )
        ) : (
          <span className="tree-dot" />
        )}
        <span className="json-key">{name}</span>
        <span className="muted">:</span>
        {compound ? (
          <>
            <span className="muted">
              {Array.isArray(value) ? `Array(${entries.length})` : `{ ${entries.length} keys }`}
            </span>
          </>
        ) : (
          <span className={typeof value === 'string' ? 'json-string' : 'json-number'}>
            {json(value)}
          </span>
        )}
      </button>
      {compound &&
        open &&
        entries.map(([key, child]) => (
          <Tree key={key} value={child} name={key} depth={depth + 1} />
        ))}
    </div>
  );
}
export function Empty({
  kind = 'response',
  icon,
  title,
  children,
}: {
  kind?: 'response' | 'search' | 'history';
  icon?: ReactNode;
  title: string;
  children: ReactNode;
}) {
  return (
    <div className={`empty-state empty-${kind}`}>
      <div className="empty-illustration">
        <div className="empty-frame">
          {icon ? (
            icon
          ) : kind === 'search' ? (
            <Search size={27} strokeWidth={1.3} />
          ) : kind === 'history' ? (
            <Terminal size={27} strokeWidth={1.3} />
          ) : (
            <Braces size={31} strokeWidth={1.2} />
          )}
        </div>
        <span className="empty-spark spark-one" />
        <span className="empty-spark spark-two" />
      </div>
      <h3>{title}</h3>
      <p>{children}</p>
      {kind === 'response' && (
        <div className="shortcut">
          <kbd>Ctrl</kbd>
          <span>+</span>
          <kbd>Enter</kbd>
          <span>运行请求</span>
        </div>
      )}
    </div>
  );
}
export function Field({
  name,
  schema,
  required,
  value,
  onChange,
}: {
  name: string;
  schema: Schema;
  required: boolean;
  value: unknown;
  onChange: (value: unknown) => void;
}) {
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type || 'string';
  return (
    <div className="parameter-field">
      <label htmlFor={`param-${name}`}>
        <span>
          {name}
          {required && <span className="required">*</span>}
        </span>
        <span className="type-tag">{type}</span>
        {!required && <span className="optional">可选</span>}
      </label>
      {schema.enum ? (
        <select
          id={`param-${name}`}
          value={value === undefined ? '' : String(value)}
          onChange={(event) => onChange(schema.enum?.find((v) => String(v) === event.target.value))}
        >
          <option value="">选择一个值</option>
          {schema.enum.map((option) => (
            <option key={String(option)} value={String(option)}>
              {String(option)}
            </option>
          ))}
        </select>
      ) : type === 'boolean' ? (
        <select
          id={`param-${name}`}
          value={value === undefined ? '' : String(value)}
          onChange={(event) =>
            onChange(event.target.value === '' ? undefined : event.target.value === 'true')
          }
        >
          <option value="">未设置</option>
          <option value="true">true</option>
          <option value="false">false</option>
        </select>
      ) : ['object', 'array'].includes(type) ? (
        <JsonField
          name={name}
          value={value}
          onChange={onChange}
          placeholder={type === 'array' ? '[]' : '{}'}
        />
      ) : (
        <input
          id={`param-${name}`}
          type={['number', 'integer'].includes(type) ? 'number' : 'text'}
          step={type === 'integer' ? 1 : 'any'}
          min={schema.minimum}
          max={schema.maximum}
          value={value === undefined ? '' : String(value)}
          placeholder={schema.default !== undefined ? String(schema.default) : `输入 ${name}…`}
          onChange={(event) =>
            onChange(
              event.target.value === ''
                ? undefined
                : ['number', 'integer'].includes(type)
                  ? Number(event.target.value)
                  : event.target.value,
            )
          }
        />
      )}
      {schema.description && <p>{schema.description}</p>}
    </div>
  );
}
function JsonField({
  name,
  value,
  onChange,
  placeholder,
}: {
  name: string;
  value: unknown;
  onChange: (value: unknown) => void;
  placeholder: string;
}) {
  const [text, setText] = useState(value === undefined ? '' : json(value));
  const [error, setError] = useState(false);
  useEffect(() => {
    try {
      const parsed = text.trim() ? JSON.parse(text) : undefined;
      if (JSON.stringify(parsed) !== JSON.stringify(value)) {
        setText(value === undefined ? '' : json(value));
        setError(false);
      }
    } catch {
      /* Keep an invalid draft visible until the user repairs it. */
    }
  }, [value]);
  return (
    <>
      <textarea
        id={`param-${name}`}
        className={error ? 'invalid' : ''}
        placeholder={placeholder}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          try {
            onChange(event.target.value.trim() ? JSON.parse(event.target.value) : undefined);
            setError(false);
          } catch {
            setError(true);
            onChange(event.target.value);
          }
        }}
      />
      {error && <span className="field-error">请输入有效的 JSON</span>}
    </>
  );
}
export function Modal({
  title,
  children,
  onClose,
  wide = false,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  wide?: boolean;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose();
        if (event.key === 'Tab') {
          const focusables = dialog.current?.querySelectorAll<HTMLElement>(
            'button, a, input, textarea, select',
          );
          if (!focusables?.length) return;
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
        }
      }}
    >
      <div
        ref={dialog}
        className={`modal ${wide ? 'modal-wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="modal-heading">
          <h2>{title}</h2>
          <button autoFocus className="icon-button" aria-label="关闭弹窗" onClick={onClose}>
            <X size={17} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
export function Help({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="开始调试 MCP" onClose={onClose}>
      <div className="help-content">
        <div className="help-hero">
          <Command size={25} />
          <h3>从连接到结果，一目了然。</h3>
          <p>一个轻量的 Model Context Protocol 调试工作台。</p>
        </div>
        <div className="help-step">
          <span>01</span>
          <div>
            <h4>连接服务</h4>
            <p>
              {publicMode
                ? '添加公网 Streamable HTTP 或 SSE MCP 服务。远程连接由部署服务器发起，无法访问你电脑上的 localhost；公开模式已禁用 stdio 和内网地址。'
                : '用内置 Playground 快速体验，或添加自己的 Streamable HTTP、SSE、stdio 服务。stdio 命令和参数分开填写，参数使用 JSON 数组。'}
            </p>
          </div>
        </div>
        <div className="help-step">
          <span>02</span>
          <div>
            <h4>探索能力</h4>
            <p>切换工具、资源和提示词。参数表单来自服务的 JSON Schema，也可以直接编辑 JSON。</p>
          </div>
        </div>
        <div className="help-step">
          <span>03</span>
          <div>
            <h4>运行并检查</h4>
            <p>
              按 Ctrl / ⌘ + Enter 运行请求。检查内容、JSON 和树形响应，展开底部协议日志查看双向
              JSON-RPC 消息。Esc 取消运行。
            </p>
          </div>
        </div>
        <a
          className="help-link"
          href="https://modelcontextprotocol.io/docs/tools/inspector"
          target="_blank"
          rel="noreferrer"
        >
          阅读 MCP 协议与 Inspector 文档 <ExternalLink size={14} />
        </a>
        <div className="help-note">
          <FileJson2 size={15} />
          连接配置保存在当前浏览器。认证头、环境变量与响应历史只保留在本次会话。
        </div>
        <button className="primary-button full" onClick={onClose}>
          开始探索 <ArrowUpRight size={15} />
        </button>
      </div>
    </Modal>
  );
}
