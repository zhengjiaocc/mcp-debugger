import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import Ajv from 'ajv';
import Ajv2020 from 'ajv/dist/2020.js';
import { publicMode } from './runtime';
import {
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  Braces,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ChevronRight,
  CircleHelp,
  CircleStop,
  Clock3,
  Download,
  FileCode2,
  FileJson2,
  FolderOpen,
  History,
  Loader2,
  Moon,
  Pencil,
  Play,
  Plug,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Server,
  Settings2,
  Upload,
  ShieldCheck,
  Sun,
  Terminal,
  Trash2,
  Workflow,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import { Code, CopyButton, Empty, Field, Help, IconButton, Modal, Tree } from './components';
import { ToolDefinition } from './ToolDefinition';
import {
  api,
  demoConfig,
  download,
  initialValues,
  json,
  loadConfigs,
  message,
  saveConfigs,
  time,
} from './lib';
import type {
  Config,
  Connection,
  OAuthPending,
  Item,
  Prompt,
  ProtocolEvent,
  Resource,
  Run,
  Schema,
  Section,
  Tool,
} from './types';

const ajv = new Ajv({ strict: false, allErrors: true, validateFormats: false });
const ajv2020 = new Ajv2020({ strict: false, allErrors: true, validateFormats: false });
const sectionInfo = {
  tools: { title: '工具', english: 'TOOLS', icon: Wrench },
  resources: { title: '资源', english: 'RESOURCES', icon: FolderOpen },
  prompts: { title: '提示词', english: 'PROMPTS', icon: FileCode2 },
};
const transports = { demo: 'STDIO', http: 'HTTP', sse: 'SSE', stdio: 'STDIO' };
const emptyItems = { tools: [] as Tool[], resources: [] as Resource[], prompts: [] as Prompt[] };

export default function App() {
  const [configs, setConfigs] = useState<Config[]>(loadConfigs);
  const [active, setActive] = useState(
    () => localStorage.getItem('mcp-debug:active') || demoConfig.id,
  );
  const [connection, setConnection] = useState<Connection | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState('');
  const [oauthPrompt, setOAuthPrompt] = useState<OAuthPending | null>(null);
  const oauthPromptRef = useRef<OAuthPending | null>(null);
  const [items, setItems] = useState(emptyItems);
  const [section, setSection] = useState<Section>('tools');
  const [selectedName, setSelectedName] = useState('');
  const [search, setSearch] = useState('');
  const [editorMode, setEditorMode] = useState<'form' | 'json' | 'schema'>('form');
  const [raw, setRaw] = useState('{}');
  const [inputError, setInputError] = useState('');
  const [responseMode, setResponseMode] = useState<'content' | 'json' | 'tree'>('content');
  const [running, setRunning] = useState(false);
  const [currentRun, setCurrentRun] = useState<Run | null>(null);
  // 响应与当前 MCP 会话内的具体能力绑定；切换工具或能力类型时保留各自结果。
  const [runCache, setRunCache] = useState<Map<string, Run>>(() => new Map());
  const [history, setHistory] = useState<Run[]>([]);
  const [events, setEvents] = useState<ProtocolEvent[]>([]);
  const [logsOpen, setLogsOpen] = useState(
    () => localStorage.getItem('mcp-debug:logsOpen') === '1',
  );
  const [logTab, setLogTab] = useState<'protocol' | 'history'>(() =>
    localStorage.getItem('mcp-debug:logTab') === 'history' ? 'history' : 'protocol',
  );
  const [eventFilter, setEventFilter] = useState('');
  const [expandedEvent, setExpandedEvent] = useState<number | null>(null);
  const [modal, setModal] = useState<'help' | 'connection' | 'servers' | null>(null);
  const [editingConfig, setEditingConfig] = useState<Config | null>(null);
  const [toast, setToast] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [dark, setDark] = useState(() => localStorage.getItem('mcp-debug:theme') === 'dark');
  const [split, setSplit] = useState(47);
  const [logHeight, setLogHeight] = useState(() => {
    const saved = Number(localStorage.getItem('mcp-debug:logHeight'));
    return Number.isFinite(saved) && saved >= 120 ? saved : 240;
  });
  const connectionRef = useRef<Connection | null>(null);
  const requestRef = useRef<{ id: string; session: string } | null>(null);
  const generation = useRef(0);
  // 只记住普通连接的重连意图；OAuth 必须由用户点击头部登录按钮。
  const intent = useRef(localStorage.getItem('mcp-debug:connected') === '1');
  const pollAfter = useRef(0);
  const importer = useRef<HTMLInputElement>(null);
  const runRef = useRef<() => void>(() => {});
  const cancelRef = useRef<() => void>(() => {});
  const logsRef = useRef<() => void>(() => {});
  const config =
    configs.find((entry) => entry.id === active) ||
    (publicMode
      ? { ...demoConfig, id: '', name: '未连接服务', transport: 'http' as const }
      : demoConfig);
  const selected = items[section].find((item) => item.name === selectedName);
  const runCacheKey = (sessionId: string, method: string, name: string) =>
    JSON.stringify([sessionId, method, name]);
  const responseKey =
    connection && selected
      ? runCacheKey(
          connection.sessionId,
          section === 'tools'
            ? 'tools/call'
            : section === 'resources'
              ? 'resources/read'
              : 'prompts/get',
          selected.name,
        )
      : null;
  const visibleItems = items[section].filter((item) =>
    `${item.name} ${item.title || ''} ${item.description || ''}`
      .toLowerCase()
      .includes(search.toLowerCase()),
  );
  const notify = useCallback((text: string) => setToast(text), []);
  const schema: Schema = selected
    ? section === 'tools'
      ? (selected as Tool).inputSchema
      : section === 'prompts'
        ? {
            type: 'object',
            properties: Object.fromEntries(
              ((selected as Prompt).arguments || []).map((arg) => [
                arg.name,
                { type: 'string', description: arg.description },
              ]),
            ),
            required: ((selected as Prompt).arguments || [])
              .filter((arg) => arg.required)
              .map((arg) => arg.name),
          }
        : { type: 'object', properties: {} }
    : { type: 'object', properties: {} };
  let values: Record<string, unknown> = {};
  let validObject = true;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) validObject = false;
    else values = parsed;
  } catch {
    validObject = false;
  }

  useEffect(() => {
    localStorage.setItem('mcp-debug:active', active);
  }, [active]);
  useEffect(() => {
    localStorage.setItem('mcp-debug:logsOpen', logsOpen ? '1' : '0');
  }, [logsOpen]);
  useEffect(() => {
    localStorage.setItem('mcp-debug:logTab', logTab);
  }, [logTab]);
  useEffect(() => {
    localStorage.setItem('mcp-debug:logHeight', String(Math.round(logHeight)));
  }, [logHeight]);
  useEffect(() => {
    const el = document.documentElement;
    el.classList.toggle('dark', dark);
    localStorage.setItem('mcp-debug:theme', dark ? 'dark' : 'light');
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', dark ? '#1e1f22' : '#ffffff');
  }, [dark]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(''), 3500);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        runRef.current();
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'l') {
        event.preventDefault();
        logsRef.current();
      }
      if (event.key === 'Escape') {
        cancelRef.current();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);
  useEffect(() => {
    if (!connection) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const data = await api<{ events: ProtocolEvent[]; closed: boolean }>(
          `/sessions/${connection.sessionId}/events?after=${pollAfter.current}`,
          undefined,
          'GET',
        );
        if (stopped) return;
        if (data.events.length) {
          pollAfter.current = data.events.at(-1)!.seq;
          setEvents((previous) => [...previous, ...data.events].slice(-400));
        }
        if (data.closed) {
          connectionRef.current = null;
          setConnection(null);
          setConnectError('服务连接已关闭，请重新连接');
          return;
        }
      } catch (error) {
        if (!stopped) {
          connectionRef.current = null;
          setConnection(null);
          setConnectError(message(error));
        }
        return;
      }
      if (!stopped) timer = setTimeout(poll, 1200);
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [connection]);

  async function discover(conn: Connection) {
    const result = { ...emptyItems };
    const errors: string[] = [];
    await Promise.all(
      (Object.keys(sectionInfo) as Section[]).map(async (category) => {
        if (!conn.capabilities[category]) return;
        try {
          const collected: Item[] = [];
          let cursor: string | undefined;
          const seen = new Set<string>();
          do {
            const response = await api<{ result: Record<string, unknown> }>(
              `/sessions/${conn.sessionId}/request`,
              { method: `${category}/list`, params: cursor ? { cursor } : {} },
            );
            collected.push(...((response.result[category] as Item[]) || []));
            cursor = response.result.nextCursor as string | undefined;
            if (cursor && seen.has(cursor)) throw new Error('服务返回了重复的分页游标');
            if (cursor) seen.add(cursor);
          } while (cursor && collected.length < 10000);
          (result[category] as Item[]) = collected;
        } catch (error) {
          errors.push(`${sectionInfo[category].title}：${message(error)}`);
        }
      }),
    );
    return { result, errors };
  }

  async function connectServer(target: Config, { explicitLogin = false } = {}) {
    if (publicMode && (!target.id || !['http', 'sse'].includes(target.transport))) {
      newConfig();
      return;
    }
    if (connecting) return;
    // Selecting, saving or restoring OAuth configs must never initiate login.
    // Only the header's login button opts in; callback completion stays in that flow.
    if (target.authMode === 'oauth' && target.transport !== 'stdio' && !explicitLogin) {
      setActive(target.id);
      setConnectError('');
      setEvents([]);
      setExpandedEvent(null);
      pollAfter.current = 0;
      await disconnect();
      return;
    }
    const gen = ++generation.current;
    requestRef.current = null;
    setActive(target.id);
    setConnecting(true);
    setConnectError('');
    setConnection(null);
    setItems(emptyItems);
    setSelectedName('');
    setCurrentRun(null);
    setRunning(false);
    setEvents([]);
    setExpandedEvent(null);
    pollAfter.current = 0;
    const old = connectionRef.current;
    connectionRef.current = null;
    if (old) await api(`/sessions/${old.sessionId}`, undefined, 'DELETE').catch(() => {});
    let conn: Connection | null = null;
    try {
      const parsed = {
        ...target,
        args: JSON.parse(target.args),
        env: JSON.parse(target.env),
        headers: JSON.parse(target.headers),
      };
      let response = await api<Connection | OAuthPending>('/connect', parsed);
      if (gen !== generation.current && 'authRequired' in response) {
        await api(`/oauth/${response.authorizationId}`, undefined, 'DELETE').catch(() => {});
        return;
      }
      if ('authRequired' in response) {
        const pending = response;
        oauthPromptRef.current = pending;
        setOAuthPrompt(pending);
        const deadline = Date.now() + 10 * 60 * 1000;
        while (true) {
          await new Promise((resolve) => setTimeout(resolve, 1200));
          if (gen !== generation.current) return;
          if (Date.now() >= deadline) throw new Error('授权等待已超时，请重新连接');
          const status = await api<{ status: string }>(
            `/oauth/${pending.authorizationId}`,
            undefined,
            'GET',
          );
          if (status.status === 'authorized') break;
          if (status.status === 'failed')
            throw new Error('授权未完成，请检查客户端注册和回调地址，清除授权后重试');
        }
        setOAuthPrompt(null);
        oauthPromptRef.current = null;
        response = await api<Connection | OAuthPending>('/connect', parsed);
        if ('authRequired' in response) throw new Error('服务未接受授权，请清除授权后重新连接');
      }
      conn = response;
      if (gen !== generation.current) {
        await api(`/sessions/${conn.sessionId}`, undefined, 'DELETE');
        return;
      }
      connectionRef.current = conn;
      setConnection(conn);
      intent.current = target.authMode !== 'oauth';
      localStorage.setItem('mcp-debug:connected', intent.current ? '1' : '0');
      const { result, errors } = await discover(conn);
      if (gen !== generation.current) return;
      setItems(result);
      const firstSection =
        (['tools', 'resources', 'prompts'] as Section[]).find(
          (category) => result[category].length,
        ) || 'tools';
      setSection(firstSection);
      setSearch('');
      if (result[firstSection][0]) selectItem(result[firstSection][0], firstSection);
      if (errors.length) notify(errors.join('；'));
    } catch (error) {
      if (gen === generation.current) {
        setConnectError(message(error));
        setConnection(null);
        connectionRef.current = null;
        intent.current = false;
        localStorage.setItem('mcp-debug:connected', '0');
      }
      if (conn) await api(`/sessions/${conn.sessionId}`, undefined, 'DELETE').catch(() => {});
    } finally {
      if (gen === generation.current) {
        setConnecting(false);
        setOAuthPrompt(null);
        oauthPromptRef.current = null;
      }
    }
  }
  useEffect(() => {
    // 释放会话：卸载、刷新、关闭标签页都要走这一条，否则服务端名额会被旧页面占死
    const release = () => {
      ++generation.current;
      const conn = connectionRef.current;
      connectionRef.current = null;
      const pending = oauthPromptRef.current;
      if (pending)
        void fetch(`/api/oauth/${pending.authorizationId}`, {
          method: 'DELETE',
          headers: { 'X-MCP-Debug': '1' },
          keepalive: true,
        }).catch(() => {});
      if (conn)
        void fetch(`/api/sessions/${conn.sessionId}/close`, {
          method: 'POST',
          headers: { 'X-MCP-Debug': '1' },
          keepalive: true,
        }).catch(() => {});
    };
    window.addEventListener('pagehide', release);
    // 沿用上次选中的服务；OAuth 只恢复选择，必须点击头部按钮才连接。
    const saved = configs.find((entry) => entry.id === active && entry.id !== demoConfig.id);
    const target = saved ?? (publicMode ? { ...demoConfig, id: '' } : demoConfig);
    setActive(target.id);
    if (saved && intent.current) void connectServer(target);
    else if (!saved && !publicMode) void connectServer(demoConfig);
    return () => {
      window.removeEventListener('pagehide', release);
      release();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // 只跑一次

  function selectItem(item: Item, category = section) {
    if (running) return;
    setSelectedName(item.name);
    setEditorMode('form');
    setInputError('');
    const method =
      category === 'tools'
        ? 'tools/call'
        : category === 'resources'
          ? 'resources/read'
          : 'prompts/get';
    setCurrentRun(
      connection
        ? (runCache.get(runCacheKey(connection.sessionId, method, item.name)) ?? null)
        : null,
    );
    const defaults = category === 'tools' ? initialValues((item as Tool).inputSchema) : {};
    if (config.transport === 'demo' && category === 'tools' && item.name === 'search_docs')
      Object.assign(defaults, { query: 'MCP', limit: 5 });
    setRaw(json(defaults));
  }
  function changeSection(category: Section) {
    if (running) return;
    setSection(category);
    setSearch('');
    setInputError('');
    setSelectedName('');
    const first = items[category][0];
    if (first) selectItem(first, category);
  }
  async function disconnect() {
    ++generation.current;
    requestRef.current = null;
    intent.current = false;
    localStorage.setItem('mcp-debug:connected', '0');
    const conn = connectionRef.current;
    connectionRef.current = null;
    setConnection(null);
    setConnecting(false);
    setRunning(false);
    setItems(emptyItems);
    setSelectedName('');
    setCurrentRun(null);
    const pending = oauthPromptRef.current;
    oauthPromptRef.current = null;
    setOAuthPrompt(null);
    if (pending)
      await api(`/oauth/${pending.authorizationId}`, undefined, 'DELETE').catch(() => {});
    if (conn)
      try {
        await api(`/sessions/${conn.sessionId}`, undefined, 'DELETE');
      } catch (error) {
        notify(message(error));
      }
  }
  async function refresh() {
    if (!connection || refreshing) return;
    setRefreshing(true);
    try {
      const { result, errors } = await discover(connection);
      if (connectionRef.current?.sessionId !== connection.sessionId) return;
      setItems(result);
      if (!result[section].some((item) => item.name === selectedName)) {
        if (result[section][0]) selectItem(result[section][0]);
        else {
          setSelectedName('');
          setCurrentRun(null);
        }
      }
      notify(errors.length ? errors.join('；') : '服务能力已刷新');
    } catch (error) {
      notify(message(error));
    } finally {
      setRefreshing(false);
    }
  }
  async function run() {
    if (!connection || !selected || running) return;
    setInputError('');
    let args: Record<string, unknown>;
    try {
      args = JSON.parse(raw);
      if (!args || typeof args !== 'object' || Array.isArray(args))
        throw new Error('参数必须是 JSON 对象');
      if (section !== 'resources') {
        const validator = String(schema.$schema || '').includes('2020-12') ? ajv2020 : ajv;
        const validate = validator.compile(schema);
        if (!validate(args))
          throw new Error(
            validate.errors
              ?.map(
                (error) =>
                  `${error.instancePath || (error.params.missingProperty as string) || '参数'} ${error.message}`,
              )
              .join('；') || '参数验证失败',
          );
      }
    } catch (error) {
      setInputError(message(error));
      return;
    }
    const method =
      section === 'tools'
        ? 'tools/call'
        : section === 'resources'
          ? 'resources/read'
          : 'prompts/get';
    const params =
      section === 'resources'
        ? { uri: (selected as Resource).uri }
        : { name: selected.name, arguments: args };
    const id = crypto.randomUUID();
    const session = connection.sessionId;
    requestRef.current = { id, session };
    setRunning(true);
    const start = performance.now();
    let entry: Run = {
      id,
      sessionId: session,
      time: new Date().toISOString(),
      method,
      name: selected.name,
      params,
      duration: 0,
      failed: false,
    };
    try {
      const response = await api<{ result: Record<string, unknown>; duration: number }>(
        `/sessions/${session}/request`,
        { method, params, requestId: id },
      );
      entry = {
        ...entry,
        result: response.result,
        duration: response.duration,
        failed: response.result.isError === true,
      };
    } catch (error) {
      const cancelled = /abort|cancel/i.test(message(error));
      entry = {
        ...entry,
        error: cancelled ? '请求已取消' : message(error),
        failed: !cancelled,
        cancelled,
        duration: Math.round(performance.now() - start),
      };
    }
    if (requestRef.current?.id !== id) return;
    requestRef.current = null;
    setRunning(false);
    if (connectionRef.current?.sessionId !== session) return;
    setCurrentRun(entry);
    const key = runCacheKey(session, method, entry.name);
    setRunCache((previous) => {
      const next = new Map(previous);
      next.delete(key);
      next.set(key, entry);
      // Keep the response cache bounded for long-running debug sessions.
      while (next.size > 256) next.delete(next.keys().next().value!);
      return next;
    });
    setHistory((previous) => [entry, ...previous].slice(0, 100));
  }
  async function cancel() {
    const req = requestRef.current;
    if (!req) return;
    try {
      await api(`/sessions/${req.session}/cancel`, { requestId: req.id });
    } catch (error) {
      notify(message(error));
    }
  }
  runRef.current = () => {
    if (!modal) void run();
  };
  cancelRef.current = () => {
    void cancel();
  };
  function updateValue(name: string, value: unknown) {
    setRaw(json({ ...values, [name]: value }));
    setInputError('');
  }
  function newConfig() {
    setEditingConfig(null);
    setModal('connection');
  }
  function saveConfig(next: Config) {
    const nextConfigs = configs.some((item) => item.id === next.id)
      ? configs.map((item) => (item.id === next.id ? next : item))
      : [...configs, next];
    setConfigs(nextConfigs);
    saveConfigs(nextConfigs);
    setModal(null);
    void connectServer(next);
  }
  async function importConfig(file: File) {
    try {
      const data = JSON.parse(await file.text());
      const entries = data.mcpServers
        ? Object.entries(data.mcpServers).map(([name, value]) => ({ name, ...(value as object) }))
        : Array.isArray(data)
          ? data
          : [data];
      const imported: Config[] = entries.map((entry: Record<string, unknown>, index: number) => {
        const transport = entry.transport || (entry.command ? 'stdio' : 'http');
        if (publicMode && !['http', 'sse'].includes(String(transport)))
          throw new Error('公开模式仅支持远程 HTTP / SSE 服务');
        if (!['stdio', 'http', 'sse'].includes(String(transport)))
          throw new Error('配置中包含不支持的传输类型');
        if (transport === 'stdio' && !entry.command) throw new Error('stdio 配置缺少 command');
        if (transport !== 'stdio' && !entry.url) throw new Error('远程服务配置缺少 url');
        return {
          ...demoConfig,
          ...entry,
          id: crypto.randomUUID(),
          name: String(entry.name || `导入的服务 ${index + 1}`),
          transport,
          args: typeof entry.args === 'string' ? entry.args : json(entry.args || []),
          env: typeof entry.env === 'string' ? entry.env : json(entry.env || {}),
          headers: typeof entry.headers === 'string' ? entry.headers : json(entry.headers || {}),
        } as Config;
      });
      const next = [...configs, ...imported];
      setConfigs(next);
      saveConfigs(next);
      notify(`已导入 ${imported.length} 个服务，选择服务后可连接`);
    } catch (error) {
      notify(`导入失败：${message(error)}`);
    }
  }
  function resize(event: React.PointerEvent, kind: 'split' | 'logs') {
    const target = event.currentTarget as HTMLElement;
    const parent = target.parentElement!.getBoundingClientRect();
    target.setPointerCapture(event.pointerId);
    const move = (e: PointerEvent) =>
      kind === 'split'
        ? setSplit(Math.min(70, Math.max(30, ((e.clientX - parent.left) / parent.width) * 100)))
        : setLogHeight(
            Math.min(window.innerHeight * 0.55, Math.max(150, window.innerHeight - e.clientY - 28)),
          );
    const stop = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', stop);
      target.removeEventListener('pointercancel', stop);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', stop);
    target.addEventListener('pointercancel', stop);
  }
  const resultText = currentRun
    ? json(currentRun.error ? { error: currentRun.error } : currentRun.result)
    : '';
  const previewArgs = (() => {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  })();
  const requestMethod =
    section === 'tools' ? 'tools/call' : section === 'resources' ? 'resources/read' : 'prompts/get';
  const previewPayload = selected
    ? {
        jsonrpc: '2.0',
        id: '<request-id>',
        method: requestMethod,
        params:
          section === 'resources'
            ? { uri: (selected as Resource).uri }
            : { name: selected.name, arguments: previewArgs },
      }
    : null;
  logsRef.current = () => setLogsOpen((open) => !open);
  const CurrentSectionIcon = sectionInfo[section].icon;
  const filteredEvents = events.filter((event) =>
    json(event.message).toLowerCase().includes(eventFilter.toLowerCase()),
  );

  return (
    <div className="app-shell">
      <div className="app-body">
        <main className="workspace">
          <header className="workbench-header">
            <div className="capability-tabs" role="tablist" aria-label="MCP 能力">
              {(Object.keys(sectionInfo) as Section[]).map((category) => {
                const Icon = sectionInfo[category].icon;
                return (
                  <button
                    role="tab"
                    aria-selected={section === category}
                    key={category}
                    disabled={running}
                    className={section === category ? 'active' : ''}
                    onClick={() => changeSection(category)}
                  >
                    <Icon size={15} />
                    <span>{sectionInfo[category].title}</span>
                    <span className="tab-count">{items[category].length}</span>
                  </button>
                );
              })}
            </div>
            <div className="header-connection" aria-label="当前 MCP 连接">
              <button
                className="header-server"
                aria-label={`选择 MCP 服务：${config.name}`}
                title={endpointLabel(config)}
                onClick={() => setModal('servers')}
              >
                {connecting ? (
                  <Loader2 className="spin" size={13} />
                ) : (
                  <span className={`dot ${connection ? 'green' : 'gray'}`} />
                )}
                <strong>{config.name}</strong>
                <span className="header-endpoint">
                  {config.id ? endpointLabel(config) : '添加远程 MCP 服务'}
                </span>
                <ChevronDown size={12} />
              </button>
              <span className="transport-tag">{transports[config.transport]}</span>
              <span
                className={`header-connection-state ${connection ? 'connected-text' : 'muted'}`}
                role="status"
              >
                {oauthPrompt
                  ? '等待授权…'
                  : connecting
                    ? '正在连接…'
                    : connection
                      ? '已连接'
                      : '未连接'}
              </span>
              <button
                className="header-connect-action"
                disabled={connecting || running}
                onClick={() =>
                  connection
                    ? void disconnect()
                    : void connectServer(config, { explicitLogin: true })
                }
              >
                {connection
                  ? '断开'
                  : connecting
                    ? '连接中'
                    : config.authMode === 'oauth'
                      ? '登录并连接'
                      : '连接'}
              </button>
            </div>
            <div className="header-service-actions">
              <IconButton label="添加服务" onClick={newConfig}>
                <Plus size={16} />
              </IconButton>
              <IconButton label="全部 MCP 服务" onClick={() => setModal('servers')}>
                <Server size={16} />
              </IconButton>
            </div>
            <button
              className="refresh-capabilities"
              onClick={() => void refresh()}
              disabled={!connection || refreshing}
            >
              <RefreshCw size={13} className={refreshing ? 'spin' : ''} />
              <span>刷新能力</span>
            </button>
          </header>
          {connectError && (
            <div className="connection-error" role="alert">
              <XCircle size={14} />
              <span title={connectError}>{connectError}</span>
              <button
                onClick={() => {
                  setEditingConfig(config);
                  setModal('connection');
                }}
                disabled={config.transport === 'demo'}
              >
                检查配置
              </button>
              <IconButton label="关闭连接错误" onClick={() => setConnectError('')}>
                <X size={13} />
              </IconButton>
            </div>
          )}
          <div className="workbench">
            <section className="capability-list" aria-label={`${sectionInfo[section].title}列表`}>
              <div className="search-box">
                <Search size={14} />
                <input
                  aria-label={`搜索${sectionInfo[section].title}`}
                  placeholder={`搜索${sectionInfo[section].title}…`}
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
                {search && (
                  <IconButton label="清空搜索" onClick={() => setSearch('')}>
                    <X size={12} />
                  </IconButton>
                )}
              </div>
              <div className="capability-list-scroll">
                {connecting ? (
                  <div className="list-loading">
                    <Loader2 className="spin" size={18} />
                    <span>发现服务能力…</span>
                  </div>
                ) : visibleItems.length ? (
                  visibleItems.map((item) => {
                    // 序号取在完整列表中的位置，筛选后编号不变
                    const order = items[section].indexOf(item as never) + 1;
                    const annotations =
                      section === 'tools' ? (item as Tool).annotations : undefined;
                    const writes =
                      section === 'tools' &&
                      (annotations?.readOnlyHint === false ||
                        annotations?.destructiveHint === true);
                    return (
                      <button
                        className={`capability-item ${selectedName === item.name ? 'active' : ''}`}
                        key={item.name}
                        disabled={running}
                        onClick={() => selectItem(item)}
                      >
                        <span className="cap-index">{order}</span>
                        <strong className="cap-name">{item.name}</strong>
                        <span className="cap-chevron">
                          {selectedName === item.name && <ChevronRight size={13} />}
                        </span>
                        <span
                          className={`cap-access ${writes ? 'write' : 'read'}`}
                          title={writes ? '可能修改数据' : '只读'}
                        >
                          {writes ? '写' : '读'}
                        </span>
                        <p className="cap-desc">
                          {item.description || item.title || ('uri' in item ? item.uri : '无描述')}
                        </p>
                      </button>
                    );
                  })
                ) : (
                  <div className="list-empty">
                    {search ? (
                      <Search size={22} />
                    ) : (
                      <CurrentSectionIcon size={22} strokeWidth={1.4} />
                    )}
                    <p>
                      {search
                        ? '没有匹配结果'
                        : connection
                          ? `此服务未提供${sectionInfo[section].title}`
                          : '连接服务后查看能力'}
                    </p>
                    {search && <button onClick={() => setSearch('')}>清空筛选</button>}
                  </div>
                )}
              </div>
              <div className="list-footer">
                <span className={`dot ${connection ? 'green' : 'gray'}`} />
                <span>{connection ? `${items[section].length} 项能力` : '未连接服务'}</span>
              </div>
            </section>
            <div className="detail-workspace">
              {selected ? (
                <>
                  <div className="detail-heading">
                    <div>
                      <div className="detail-title">
                        <h1>{selected.name}</h1>
                        {section === 'tools' && (selected as Tool).annotations?.readOnlyHint && (
                          <span className="readonly-badge">
                            <ShieldCheck size={12} />
                            只读工具
                          </span>
                        )}
                        {section === 'tools' && (selected as Tool).annotations?.destructiveHint && (
                          <span className="danger-badge">具有修改能力</span>
                        )}
                      </div>
                      <p>{selected.description || selected.title || '服务未提供描述'}</p>
                    </div>
                  </div>
                  <div
                    className="wb-bar"
                    style={{ '--request-width': `${split}%` } as CSSProperties}
                  >
                    <div className="wb-cell">
                      <span className="wb-label">{section === 'resources' ? '资源' : '请求'}</span>
                      <div className="segmented">
                        <button
                          className={editorMode === 'form' ? 'active' : ''}
                          onClick={() => {
                            if (!validObject) {
                              setInputError('请先修正 JSON，再切换到表单');
                              return;
                            }
                            setEditorMode('form');
                          }}
                        >
                          表单
                        </button>
                        <button
                          className={editorMode === 'json' ? 'active' : ''}
                          onClick={() => setEditorMode('json')}
                        >
                          JSON
                        </button>
                      </div>
                      <span className="wb-spacer" />
                      <IconButton
                        label={section === 'tools' ? '查看工具原始定义' : '查看能力定义'}
                        onClick={() => setEditorMode(editorMode === 'schema' ? 'form' : 'schema')}
                      >
                        <Braces size={14} />
                      </IconButton>
                      <button
                        className="reset-button"
                        title="重置参数"
                        disabled={running}
                        onClick={() => {
                          setRaw(json(initialValues(schema)));
                          setInputError('');
                        }}
                      >
                        <RefreshCw size={13} />
                      </button>
                      <button
                        className={`run-button ${running ? 'is-running' : ''}`}
                        disabled={!connection}
                        onClick={() => (running ? void cancel() : void run())}
                      >
                        {running ? (
                          <>
                            <CircleStop size={14} />
                            取消
                          </>
                        ) : (
                          <>
                            <Play size={13} fill="currentColor" />
                            {section === 'tools'
                              ? '运行工具'
                              : section === 'resources'
                                ? '读取资源'
                                : '获取提示词'}
                            <kbd>⌘↵</kbd>
                          </>
                        )}
                      </button>
                    </div>
                    <div className="wb-cell wb-second">
                      <span className="wb-label">响应</span>
                      <div className="response-tabs" role="tablist" aria-label="响应视图">
                        {(['content', 'json', 'tree'] as const).map((mode) => (
                          <button
                            key={mode}
                            role="tab"
                            aria-selected={responseMode === mode}
                            className={responseMode === mode ? 'active' : ''}
                            onClick={() => setResponseMode(mode)}
                          >
                            {mode === 'content' ? '内容' : mode === 'json' ? 'JSON' : '树形'}
                          </button>
                        ))}
                      </div>
                      <span className="wb-spacer" />
                      {running ? (
                        <span className="running-label">
                          <Loader2 className="spin" size={11} />
                          运行中
                        </span>
                      ) : (
                        currentRun && (
                          <span
                            className={
                              currentRun.failed ? 'response-error-label' : 'response-ok-label'
                            }
                          >
                            {currentRun.cancelled
                              ? 'CANCELLED'
                              : currentRun.failed
                                ? 'ERROR'
                                : 'SUCCESS'}
                          </span>
                        )
                      )}
                      <CopyButton value={resultText} notify={notify} />
                      <IconButton
                        label="下载响应"
                        disabled={!currentRun}
                        onClick={() =>
                          download(
                            currentRun?.result || { error: currentRun?.error },
                            `${selected.name}-response.json`,
                          )
                        }
                      >
                        <Download size={14} />
                      </IconButton>
                      <IconButton
                        label="清空响应"
                        disabled={!currentRun}
                        onClick={() => {
                          setCurrentRun(null);
                          if (responseKey) {
                            setRunCache((previous) => {
                              const next = new Map(previous);
                              next.delete(responseKey);
                              return next;
                            });
                          }
                        }}
                      >
                        <Trash2 size={14} />
                      </IconButton>
                    </div>
                  </div>
                  <div
                    className="request-response"
                    style={{ '--request-width': `${split}%` } as CSSProperties}
                  >
                    <section className="request-pane">
                      <div className="request-body">
                        {editorMode === 'schema' ? (
                          section === 'tools' ? (
                            <ToolDefinition
                              key={selected.name}
                              tool={selected as Tool}
                              notify={notify}
                              onBack={() => setEditorMode('form')}
                            />
                          ) : (
                            <>
                              <div className="schema-caption">
                                <Braces size={13} />
                                能力定义
                                <button onClick={() => setEditorMode('form')}>
                                  返回表单 <ArrowRight size={12} />
                                </button>
                              </div>
                              <Code value={json(selected)} />
                            </>
                          )
                        ) : editorMode === 'json' ? (
                          <>
                            <div className="json-toolbar">
                              <span>arguments.json</span>
                              <button
                                onClick={() => {
                                  try {
                                    setRaw(json(JSON.parse(raw)));
                                    setInputError('');
                                  } catch (error) {
                                    setInputError(message(error));
                                  }
                                }}
                              >
                                格式化
                              </button>
                              <CopyButton value={raw} notify={notify} />
                            </div>
                            <Code
                              value={raw}
                              editable
                              onChange={(value) => {
                                setRaw(value);
                                setInputError('');
                              }}
                              label="请求参数 JSON"
                            />
                          </>
                        ) : section === 'resources' ? (
                          <div className="resource-info">
                            <span className="resource-visual">
                              <FileJson2 size={28} />
                            </span>
                            <h3>{selected.title || selected.name}</h3>
                            <label>资源 URI</label>
                            <code>{(selected as Resource).uri}</code>
                            <label>内容类型</label>
                            <span className="subtle-tag">
                              {(selected as Resource).mimeType || '未指定'}
                            </span>
                          </div>
                        ) : (
                          <div className="form-fields">
                            <div className="form-hint">
                              {Object.keys(schema.properties || {}).length ? (
                                <>
                                  <span className="hint-legend">
                                    <b>*</b> 必填
                                  </span>
                                </>
                              ) : (
                                <>
                                  <Settings2 size={12} />
                                  无需填写参数
                                </>
                              )}
                            </div>
                            {Object.entries(schema.properties || {}).map(([name, prop]) => (
                              <Field
                                key={`${selected.name}-${name}-${json(prop.default)}`}
                                name={name}
                                schema={prop}
                                required={schema.required?.includes(name) || false}
                                value={values[name]}
                                onChange={(value) => updateValue(name, value)}
                              />
                            ))}
                            {!Object.keys(schema.properties || {}).length && (
                              <div className="no-params">
                                <CheckCircle2 size={23} />
                                <p>准备就绪，直接运行即可。</p>
                              </div>
                            )}
                            <div className="schema-link">
                              <button onClick={() => setEditorMode('schema')}>
                                <Braces size={13} />
                                查看 {section === 'tools' ? '工具原始定义' : '提示词定义'}
                                <ArrowUpRight size={12} />
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                      {inputError && (
                        <div className="input-error" role="alert">
                          <XCircle size={14} />
                          <span>{inputError}</span>
                        </div>
                      )}
                    </section>
                    <div
                      className="pane-resizer"
                      role="separator"
                      aria-label="调整请求与响应宽度"
                      aria-valuenow={Math.round(split)}
                      aria-valuemin={30}
                      aria-valuemax={70}
                      aria-orientation="vertical"
                      tabIndex={0}
                      onPointerDown={(event) => resize(event, 'split')}
                      onKeyDown={(event) => {
                        if (event.key === 'ArrowLeft') setSplit((value) => Math.max(30, value - 2));
                        if (event.key === 'ArrowRight')
                          setSplit((value) => Math.min(70, value + 2));
                      }}
                    >
                      <span />
                    </div>
                    <section className="response-pane">
                      <div className="response-body" aria-live="polite">
                        {running ? (
                          <div className="loading-response">
                            <div className="loading-orbit">
                              <Loader2 className="spin" size={28} strokeWidth={1.3} />
                            </div>
                            <h3>正在等待服务响应</h3>
                            <p>请求已发送，结果即将出现在这里。</p>
                            <button onClick={() => void cancel()}>
                              取消请求 <span>Esc</span>
                            </button>
                          </div>
                        ) : !currentRun ? (
                          <div className="request-preview">
                            <div className="preview-caption">
                              <ArrowUpRight size={12} />
                              <span className="preview-title">即将发送的请求</span>
                              <span className="wb-spacer" />
                              <span className="preview-method">{requestMethod}</span>
                            </div>
                            <Code value={json(previewPayload)} />
                          </div>
                        ) : responseMode === 'json' ? (
                          <Code value={resultText} />
                        ) : responseMode === 'tree' ? (
                          <div className="tree-view">
                            <Tree
                              value={
                                currentRun.error ? { error: currentRun.error } : currentRun.result
                              }
                            />
                          </div>
                        ) : currentRun.error ? (
                          <div className="result-error">
                            <XCircle size={23} />
                            <h3>{currentRun.cancelled ? '请求已取消' : '请求未能完成'}</h3>
                            <p>{currentRun.error}</p>
                            <button className="small-button" onClick={() => void run()}>
                              <RefreshCw size={13} />
                              重试请求
                            </button>
                          </div>
                        ) : (
                          <ContentResult result={currentRun.result} />
                        )}
                      </div>
                    </section>
                  </div>
                  <div
                    className="wb-foot"
                    style={{ '--request-width': `${split}%` } as CSSProperties}
                  >
                    <div className="wb-cell">
                      <span className="method-pill">{requestMethod}</span>
                    </div>
                    <div className="wb-cell wb-second">
                      <span className="foot-state">
                        <span
                          className={`dot ${currentRun ? (currentRun.failed ? 'red' : 'green') : 'gray'}`}
                        />
                        {currentRun
                          ? currentRun.cancelled
                            ? '请求已取消'
                            : currentRun.failed
                              ? '请求返回错误'
                              : '请求已完成'
                          : '等待运行'}
                      </span>
                      <span className="wb-spacer" />
                      {currentRun && (
                        <span className="response-time">
                          <Clock3 size={11} />
                          {currentRun.duration} ms
                        </span>
                      )}
                      <span className="foot-bytes">
                        {currentRun
                          ? `${new TextEncoder().encode(resultText).length.toLocaleString()} bytes`
                          : 'JSON-RPC 2.0'}
                      </span>
                    </div>
                  </div>
                </>
              ) : (
                <div className="workspace-empty">
                  <Empty
                    icon={<Server size={27} strokeWidth={1.2} />}
                    title={
                      connecting
                        ? '正在连接你的 MCP 服务'
                        : connection
                          ? `选择一个${sectionInfo[section].title}`
                          : '连接你的第一个 MCP 服务'
                    }
                  >
                    {connecting
                      ? '正在协商协议并发现服务能力。'
                      : connection
                        ? '在左侧列表中选择一项，开始探索。'
                        : '添加远程或本地服务，开始一次调试。'}
                  </Empty>
                  {!connection && !connecting && (
                    <button className="primary-button" onClick={newConfig}>
                      <Plus size={15} />
                      添加 MCP 服务
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
          <section className={`console-panel ${logsOpen ? 'open' : ''}`} aria-label="调试控制台">
            <div className="console-bar">
              <div className="console-switch" role="tablist" aria-label="日志类型">
                <button
                  role="tab"
                  aria-selected={logTab === 'protocol'}
                  className={logTab === 'protocol' && logsOpen ? 'active' : ''}
                  aria-expanded={logsOpen}
                  onClick={() => {
                    if (logTab === 'protocol') setLogsOpen(!logsOpen);
                    else {
                      setLogTab('protocol');
                      setLogsOpen(true);
                    }
                  }}
                >
                  <Terminal size={13} />
                  协议日志
                  <span className="console-count">{events.length}</span>
                </button>
                <button
                  role="tab"
                  aria-selected={logTab === 'history'}
                  className={logTab === 'history' && logsOpen ? 'active' : ''}
                  aria-expanded={logsOpen}
                  onClick={() => {
                    if (logTab === 'history') setLogsOpen(!logsOpen);
                    else {
                      setLogTab('history');
                      setLogsOpen(true);
                    }
                  }}
                >
                  <History size={13} />
                  调用历史
                  <span className="console-count">{history.length}</span>
                </button>
              </div>
              <div className="console-spacer" />
              <div className="console-search">
                <Search size={12} />
                <input
                  aria-label="筛选日志"
                  placeholder="筛选日志…"
                  value={eventFilter}
                  onChange={(event) => setEventFilter(event.target.value)}
                />
              </div>
              <div className="console-tools">
                <IconButton
                  label="导出日志"
                  onClick={() =>
                    download(logTab === 'protocol' ? events : history, `mcp-${logTab}.json`)
                  }
                >
                  <Download size={13} />
                </IconButton>
                <IconButton
                  label="清空日志"
                  onClick={() => (logTab === 'protocol' ? setEvents([]) : setHistory([]))}
                >
                  <Trash2 size={13} />
                </IconButton>
                <IconButton
                  label={logsOpen ? '收起日志' : '展开日志'}
                  onClick={() => setLogsOpen(!logsOpen)}
                >
                  {logsOpen ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
                </IconButton>
                <span className="console-divider" aria-hidden="true" />
                <IconButton
                  label={dark ? '切换浅色主题' : '切换深色主题'}
                  onClick={() => setDark(!dark)}
                >
                  {dark ? <Sun size={14} /> : <Moon size={14} />}
                </IconButton>
                <IconButton label="使用帮助" onClick={() => setModal('help')}>
                  <CircleHelp size={14} />
                </IconButton>
              </div>
            </div>
            {logsOpen && (
              <div className="console-float" style={{ height: logHeight }}>
                <div
                  className="console-resizer"
                  role="separator"
                  aria-label="调整日志高度"
                  aria-orientation="horizontal"
                  tabIndex={0}
                  onPointerDown={(event) => resize(event, 'logs')}
                  onKeyDown={(event) => {
                    if (event.key === 'ArrowUp')
                      setLogHeight((value) => Math.min(window.innerHeight * 0.6, value + 20));
                    if (event.key === 'ArrowDown')
                      setLogHeight((value) => Math.max(120, value - 20));
                  }}
                />
                <div className="console-body">
                  {logTab === 'protocol' ? (
                    filteredEvents.length ? (
                      filteredEvents.map((event) => (
                        <div className="protocol-event" key={event.seq}>
                          <button
                            className="event-row"
                            onClick={() =>
                              setExpandedEvent(expandedEvent === event.seq ? null : event.seq)
                            }
                          >
                            <ChevronRight
                              size={11}
                              className={expandedEvent === event.seq ? 'rotated' : ''}
                            />
                            <span className="event-time">{time(event.time)}</span>
                            <span className={`event-direction ${event.direction}`}>
                              {event.direction === 'out' ? (
                                <ArrowUpRight size={12} />
                              ) : (
                                <ArrowDownLeft size={12} />
                              )}
                              {event.direction === 'out'
                                ? 'SEND'
                                : event.direction === 'in'
                                  ? 'RECV'
                                  : event.direction.toUpperCase()}
                            </span>
                            <strong>
                              {String(
                                event.message.method ||
                                  (event.message.error
                                    ? 'error'
                                    : event.message.result
                                      ? 'response'
                                      : 'message'),
                              )}
                            </strong>
                            <span className="event-summary">
                              {event.message.id !== undefined
                                ? `#${String(event.message.id)}`
                                : String(event.message.message || 'notification')}
                            </span>
                          </button>
                          {expandedEvent === event.seq && (
                            <div className="event-detail">
                              <Code value={json(event.message)} />
                              <CopyButton value={json(event.message)} notify={notify} />
                            </div>
                          )}
                        </div>
                      ))
                    ) : (
                      <div className="console-empty">
                        {eventFilter ? '没有匹配的日志' : '连接服务后，JSON-RPC 消息会显示在这里。'}
                      </div>
                    )
                  ) : history.filter((entry) =>
                      `${entry.name} ${entry.method}`
                        .toLowerCase()
                        .includes(eventFilter.toLowerCase()),
                    ).length ? (
                    history
                      .filter((entry) =>
                        `${entry.name} ${entry.method}`
                          .toLowerCase()
                          .includes(eventFilter.toLowerCase()),
                      )
                      .map((entry) => (
                        <button
                          key={entry.id}
                          disabled={running}
                          className={`history-row ${currentRun?.id === entry.id ? 'active' : ''}`}
                          onClick={() => {
                            const category: Section = entry.method.startsWith('tools')
                              ? 'tools'
                              : entry.method.startsWith('resources')
                                ? 'resources'
                                : 'prompts';
                            const item = items[category].find((item) => item.name === entry.name);
                            if (!item || entry.sessionId !== connection?.sessionId) {
                              notify('此调用来自其他服务，已导出响应便于查看');
                              download(entry, `${entry.name}-run.json`);
                              return;
                            }
                            setSection(category);
                            setSelectedName(entry.name);
                            setRaw(json(entry.params.arguments || {}));
                            setCurrentRun(entry);
                            setRunCache((previous) => {
                              const next = new Map(previous);
                              const key = runCacheKey(entry.sessionId, entry.method, entry.name);
                              next.delete(key);
                              next.set(key, entry);
                              while (next.size > 256) next.delete(next.keys().next().value!);
                              return next;
                            });
                            setEditorMode('form');
                            setInputError('');
                          }}
                        >
                          <span className="event-time">{time(entry.time)}</span>
                          {entry.failed ? (
                            <XCircle size={13} className="red-text" />
                          ) : (
                            <CheckCircle2 size={13} className="green-text" />
                          )}
                          <strong>{entry.name}</strong>
                          <span className="muted">{entry.method}</span>
                          <span>{entry.duration} ms</span>
                          <ArrowUpRight size={12} />
                        </button>
                      ))
                  ) : (
                    <div className="console-empty">
                      {eventFilter
                        ? '没有匹配的调用记录'
                        : '还没有调用记录。运行一次请求，结果会保留在这里。'}
                    </div>
                  )}
                </div>
              </div>
            )}
          </section>
        </main>
      </div>
      {modal === 'servers' && (
        <Modal title="MCP 服务" onClose={() => setModal(null)}>
          <div className="server-modal">
            {configs.map((entry) => {
              const isActive = entry.id === active;
              const online = isActive && !!connection;
              return (
                <div className={`server-row ${isActive ? 'active' : ''}`} key={entry.id}>
                  <button
                    className="server-row-main"
                    disabled={connecting || running}
                    onClick={() => {
                      setModal(null);
                      if (!running && (!isActive || !connection)) void connectServer(entry);
                    }}
                  >
                    <span className={`dot ${online ? 'green' : 'gray'}`} />
                    <strong>{entry.name}</strong>
                    <span className="server-row-endpoint">{endpointLabel(entry)}</span>
                    {isActive && connection && <span className="server-row-tag">当前</span>}
                  </button>
                  {entry.transport !== 'demo' && (
                    <div className="server-row-actions">
                      <IconButton
                        label={`编辑 ${entry.name}`}
                        disabled={connecting || running}
                        onClick={() => {
                          setEditingConfig(entry);
                          setModal('connection');
                        }}
                      >
                        <Pencil size={13} />
                      </IconButton>
                      <IconButton
                        label={`移除 ${entry.name}`}
                        disabled={connecting || running}
                        onClick={() => {
                          if (isActive) {
                            void disconnect();
                            setActive(demoConfig.id);
                          }
                          const next = configs.filter((item) => item.id !== entry.id);
                          setConfigs(next);
                          saveConfigs(next);
                        }}
                      >
                        <Trash2 size={13} />
                      </IconButton>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <div className="server-modal-footer">
            <button className="modal-button primary" onClick={newConfig}>
              <Plus size={14} />
              添加服务
            </button>
            <button className="modal-button" onClick={() => importer.current?.click()}>
              <Upload size={14} />
              导入配置
            </button>
            <button
              className="modal-button"
              onClick={() =>
                download(
                  configs
                    .filter((item) => item.transport !== 'demo')
                    .map((item) => ({ ...item, env: '{}', headers: '{}' })),
                  'mcp-connections.json',
                )
              }
            >
              <Download size={14} />
              导出配置
            </button>
          </div>
        </Modal>
      )}
      {modal === 'help' && <Help onClose={() => setModal(null)} />}
      {oauthPrompt && (
        <Modal title="授权连接 MCP" onClose={() => void disconnect()}>
          <div className="oauth-prompt">
            <p>在服务商页面登录并授权，完成后此处会自动继续连接。</p>
            <p className="field-description">
              授权站点：{new URL(oauthPrompt.authorizationUrl).host}
            </p>
            <p className="field-description" role="status">
              <Loader2 size={13} className="spin" /> 等待授权回调…
            </p>
            <div className="modal-buttons">
              <button className="secondary-button" onClick={() => void disconnect()}>
                取消授权
              </button>
              <a
                className="primary-button"
                href={oauthPrompt.authorizationUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                打开授权页面 <ArrowUpRight size={14} />
              </a>
            </div>
          </div>
        </Modal>
      )}
      {modal === 'connection' && (
        <ConnectionModal
          config={editingConfig}
          onClose={() => setModal(null)}
          onSave={saveConfig}
          onClearAuthorization={async (target) => {
            await api('/oauth/clear', target);
            if (target.id === active) await disconnect();
            notify('已清除本调试器保存的授权；服务商侧授权可在其账号设置中撤销');
          }}
        />
      )}
      {toast && (
        <div className="toast" role="status">
          <CheckCircle2 size={16} />
          <span>{toast}</span>
          <button aria-label="关闭提示" onClick={() => setToast('')}>
            <X size={13} />
          </button>
        </div>
      )}
      <input
        ref={importer}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void importConfig(file);
          event.target.value = '';
        }}
      />
    </div>
  );
}

function ContentResult({ result }: { result: unknown }) {
  const data = result as Record<string, unknown>;
  const blocks = (data?.content || data?.contents || []) as Record<string, unknown>[];
  const messages = data?.messages as
    { role: string; content: Record<string, unknown> }[] | undefined;
  function block(item: Record<string, unknown>, index: number) {
    if (typeof item.text === 'string') {
      let formatted = item.text;
      let isJson = false;
      try {
        formatted = json(JSON.parse(item.text));
        isJson = true;
      } catch {
        /* Plain text is an ordinary MCP content type. */
      }
      return (
        <div className="content-block" key={index}>
          <div className="content-block-label">
            <FileJson2 size={12} />
            <span>{isJson ? 'application/json' : String(item.mimeType || 'text/plain')}</span>
            {item.uri ? <span className="content-uri">{String(item.uri)}</span> : null}
            <span className="content-block-index">#{index + 1}</span>
          </div>
          {isJson ? <Code value={formatted} /> : <pre className="plain-content">{formatted}</pre>}
        </div>
      );
    }
    if (
      item.type === 'image' &&
      typeof item.data === 'string' &&
      ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(String(item.mimeType))
    )
      return (
        <div className="image-result" key={index}>
          <img src={`data:${item.mimeType};base64,${item.data}`} alt="MCP 工具返回的图片" />
        </div>
      );
    if (item.type === 'resource' && item.resource)
      return block(item.resource as Record<string, unknown>, index);
    return (
      <div className="content-block" key={index}>
        <Code value={json(item)} />
      </div>
    );
  }
  return (
    <div className="content-result">
      {data?.isError === true && (
        <div className="tool-error-banner">
          <XCircle size={14} />
          工具返回了执行错误
        </div>
      )}
      {messages?.map((entry, index) => (
        <div className="prompt-message" key={index}>
          <div className="prompt-role">
            <Radio size={12} />
            {entry.role}
          </div>
          {block(entry.content, index)}
        </div>
      ))}
      {blocks.map(block)}
      {!blocks.length && !messages?.length && (
        <Code value={json(data?.structuredContent || result)} />
      )}
      {data?.structuredContent && blocks.length > 0 ? (
        <details className="structured-result">
          <summary>
            <Braces size={13} />
            结构化输出 <ChevronDown size={12} />
          </summary>
          <Code value={json(data.structuredContent)} />
        </details>
      ) : null}
    </div>
  );
}

function ConnectionModal({
  config,
  onClose,
  onSave,
  onClearAuthorization,
}: {
  config: Config | null;
  onClose: () => void;
  onSave: (config: Config) => void;
  onClearAuthorization: (config: Config) => Promise<void>;
}) {
  const [draft, setDraft] = useState<Config>(
    config
      ? { ...config, transport: config.transport === 'demo' ? 'http' : config.transport }
      : { ...demoConfig, id: crypto.randomUUID(), name: '', transport: 'http', args: '[]' },
  );
  const [advanced, setAdvanced] = useState(config?.transport === 'sse');
  const [error, setError] = useState('');
  const [clearing, setClearing] = useState(false);
  const [headerRows, setHeaderRows] = useState<HeaderRow[]>(() =>
    parseHeaderRows(config?.headers ?? '{}'),
  );
  const [headerMode, setHeaderMode] = useState<'rows' | 'json'>('rows');
  function field<K extends keyof Config>(key: K, value: Config[K]) {
    setDraft((prev) => ({ ...prev, [key]: value }));
    setError('');
  }
  const authRow = headerRows.find((row) => row.name.trim().toLowerCase() === 'authorization');
  const authMatch = authRow?.value.match(/^([A-Za-z]+)\s+([\s\S]*)$/);
  const authScheme = authMatch ? authMatch[1] : authRow ? '自定义' : 'Bearer';
  const authToken = authMatch ? authMatch[2] : (authRow?.value ?? '');
  const otherRows = headerRows.filter((row) => row.name.trim().toLowerCase() !== 'authorization');

  function writeRows(next: HeaderRow[]) {
    setHeaderRows(next);
    field('headers', stringifyHeaderRows(next));
  }
  function setAuth(scheme: string, token: string) {
    const exists = headerRows.some((row) => row.name.trim().toLowerCase() === 'authorization');
    if (!token.trim() && exists) {
      writeRows(headerRows.filter((row) => row.name.trim().toLowerCase() !== 'authorization'));
      return;
    }
    const value = scheme === '自定义' ? token : `${scheme} ${token}`.replace(/\s+$/, '');
    writeRows(
      exists
        ? headerRows.map((row) =>
            row.name.trim().toLowerCase() === 'authorization' ? { ...row, value } : row,
          )
        : [...headerRows, { id: crypto.randomUUID(), name: 'Authorization', value }],
    );
  }
  function submit(event: React.FormEvent) {
    event.preventDefault();
    try {
      if (!draft.name.trim()) throw new Error('请填写服务名称');
      if (draft.transport === 'stdio') {
        if (!draft.command.trim()) throw new Error('请填写启动命令');
        const args = JSON.parse(draft.args);
        if (!Array.isArray(args) || !args.every((arg) => typeof arg === 'string'))
          throw new Error('启动参数必须是 JSON 字符串数组');
        const env = JSON.parse(draft.env);
        if (
          !env ||
          Array.isArray(env) ||
          typeof env !== 'object' ||
          !Object.values(env).every((value) => typeof value === 'string')
        )
          throw new Error('环境变量必须是 JSON 字符串键值对');
      } else {
        const url = new URL(draft.url);
        if (!['http:', 'https:'].includes(url.protocol))
          throw new Error('请输入 HTTP 或 HTTPS 地址');
        const headers = JSON.parse(draft.headers);
        if (
          !headers ||
          Array.isArray(headers) ||
          typeof headers !== 'object' ||
          !Object.values(headers).every((value) => typeof value === 'string')
        )
          throw new Error('请求头必须是 JSON 字符串键值对');
      }
      onSave({
        ...draft,
        authMode: draft.transport === 'stdio' ? 'manual' : draft.authMode,
        headers:
          draft.authMode === 'oauth' && draft.transport !== 'stdio'
            ? JSON.stringify(
                Object.fromEntries(
                  Object.entries(JSON.parse(draft.headers)).filter(
                    ([name]) => name.toLowerCase() !== 'authorization',
                  ),
                ),
              )
            : draft.headers,
        name: draft.name.trim(),
        command: draft.command.trim(),
        url: draft.url.trim(),
      });
    } catch (error) {
      setError(message(error));
    }
  }
  return (
    <Modal title={config ? '编辑服务连接' : '添加 MCP 服务'} onClose={onClose}>
      <form className="connection-form" onSubmit={submit}>
        <label htmlFor="connection-name">
          服务名称 <span className="required">*</span>
        </label>
        <input
          id="connection-name"
          value={draft.name}
          onChange={(event) => field('name', event.target.value)}
          placeholder="例如 My MCP Server"
        />
        {!publicMode && (
          <>
            <label>连接类型</label>
            <div className="transport-options">
              {(['http', 'stdio'] as const).map((transport) => {
                const selected =
                  transport === 'stdio' ? draft.transport === 'stdio' : draft.transport !== 'stdio';
                return (
                  <button
                    type="button"
                    key={transport}
                    className={selected ? 'active' : ''}
                    aria-pressed={selected}
                    onClick={() =>
                      field(
                        'transport',
                        transport === 'stdio'
                          ? 'stdio'
                          : draft.transport === 'sse'
                            ? 'sse'
                            : 'http',
                      )
                    }
                  >
                    {transport === 'stdio' ? <Terminal size={16} /> : <Workflow size={16} />}
                    <strong>{transport === 'http' ? '远程服务' : '本机命令'}</strong>
                    {selected && <Check size={12} />}
                  </button>
                );
              })}
            </div>
          </>
        )}
        {draft.transport === 'stdio' ? (
          <>
            <label htmlFor="connection-command">
              启动命令 <span className="required">*</span>
            </label>
            <input
              id="connection-command"
              value={draft.command}
              onChange={(event) => field('command', event.target.value)}
              placeholder="npx、node、python 或可执行文件路径"
            />
            <label htmlFor="connection-args">
              启动参数 <span className="label-hint">JSON 数组</span>
            </label>
            <textarea
              id="connection-args"
              value={draft.args}
              onChange={(event) => field('args', event.target.value)}
              placeholder={'["-y", "@modelcontextprotocol/server-filesystem", "C:/workspace"]'}
            />
            <p className="field-description">命令在本机执行。每个参数单独作为数组元素填写。</p>
          </>
        ) : (
          <>
            <label htmlFor="connection-url">
              服务地址 <span className="required">*</span>
            </label>
            <input
              id="connection-url"
              value={draft.url}
              onChange={(event) => field('url', event.target.value)}
              placeholder={
                draft.transport === 'http'
                  ? 'http://localhost:3000/mcp'
                  : 'http://localhost:3000/sse'
              }
            />
            <p className="field-description">
              {draft.transport === 'http'
                ? '推荐使用支持 Streamable HTTP 的 MCP 端点。'
                : '连接使用 HTTP + SSE 传输的 MCP 服务。'}
            </p>
            <label htmlFor="connection-auth-mode">认证方式</label>
            <select
              id="connection-auth-mode"
              value={draft.authMode || 'manual'}
              onChange={(event) => {
                field('authMode', event.target.value as 'manual' | 'oauth');
                if (event.target.value === 'oauth')
                  writeRows(
                    headerRows.filter((row) => row.name.trim().toLowerCase() !== 'authorization'),
                  );
              }}
            >
              <option value="manual">手动令牌 / 无认证</option>
              <option value="oauth">OAuth 2.1 授权登录</option>
            </select>
            {draft.authMode === 'oauth' ? (
              <>
                <label htmlFor="connection-client-id">
                  Client ID <span className="label-hint">可选</span>
                </label>
                <input
                  id="connection-client-id"
                  value={draft.oauth?.clientId || ''}
                  onChange={(event) =>
                    field('oauth', { ...draft.oauth, clientId: event.target.value })
                  }
                  placeholder="留空自动注册；也可填写预注册的公共客户端 ID"
                  autoComplete="off"
                />
                <label htmlFor="connection-oauth-scope">
                  Scope <span className="label-hint">可选，以空格分隔</span>
                </label>
                <input
                  id="connection-oauth-scope"
                  value={draft.oauth?.scope || ''}
                  onChange={(event) =>
                    field('oauth', { ...draft.oauth, scope: event.target.value })
                  }
                  placeholder="留空使用服务声明的权限"
                  autoComplete="off"
                />
                <p className="field-description">
                  回调地址：
                  <code className="oauth-callback-url">
                    {window.location.origin}/oauth/callback
                  </code>
                </p>
                <p className="field-description">
                  支持自动注册或预注册公共客户端，使用 PKCE。需要 Client Secret
                  的预注册应用暂不支持。
                </p>
                {config?.authMode === 'oauth' && (
                  <button
                    type="button"
                    className="text-button"
                    disabled={clearing}
                    onClick={async () => {
                      setClearing(true);
                      try {
                        await onClearAuthorization(config);
                      } catch (error) {
                        setError(message(error));
                      } finally {
                        setClearing(false);
                      }
                    }}
                  >
                    {clearing ? '正在清除…' : '清除已保存的授权'}
                  </button>
                )}
              </>
            ) : (
              <>
                <label>
                  认证令牌 <span className="label-hint">写入 Authorization</span>
                </label>
                <div className="auth-row">
                  <select
                    aria-label="令牌类型"
                    value={authScheme}
                    onChange={(event) => setAuth(event.target.value, authToken)}
                  >
                    {(['Bearer', 'Token', 'Basic', '自定义'] as const).map((scheme) => (
                      <option key={scheme} value={scheme}>
                        {scheme}
                      </option>
                    ))}
                  </select>
                  <input
                    aria-label="认证令牌"
                    value={authToken}
                    onChange={(event) => setAuth(authScheme, event.target.value)}
                    placeholder={
                      authScheme === '自定义'
                        ? 'Authorization 的完整值'
                        : '只粘贴令牌，不用再写 Bearer'
                    }
                    spellCheck={false}
                    autoComplete="off"
                  />
                </div>
              </>
            )}
          </>
        )}
        <button
          type="button"
          className="advanced-toggle"
          aria-expanded={advanced}
          aria-controls="connection-advanced"
          onClick={() => setAdvanced(!advanced)}
        >
          {advanced ? <ChevronDown size={13} /> : <ChevronRight size={13} />}高级配置
          {draft.transport === 'stdio'
            ? ' · 环境变量与工作目录'
            : draft.transport === 'sse'
              ? ' · SSE 与请求头'
              : ' · 传输方式与请求头'}
        </button>
        {advanced &&
          (draft.transport === 'stdio' ? (
            <div className="advanced-fields" id="connection-advanced">
              <label htmlFor="connection-cwd">工作目录</label>
              <input
                id="connection-cwd"
                value={draft.cwd}
                onChange={(event) => field('cwd', event.target.value)}
                placeholder="留空使用调试代理的工作目录"
              />
              <label htmlFor="connection-env">
                环境变量 <span className="label-hint">JSON</span>
              </label>
              <textarea
                id="connection-env"
                value={draft.env}
                onChange={(event) => field('env', event.target.value)}
                spellCheck={false}
              />
            </div>
          ) : (
            <div className="advanced-fields" id="connection-advanced">
              <label htmlFor="connection-transport">传输方式</label>
              <select
                id="connection-transport"
                value={draft.transport}
                onChange={(event) => field('transport', event.target.value as 'http' | 'sse')}
              >
                <option value="http">Streamable HTTP（推荐）</option>
                <option value="sse">SSE（旧版兼容）</option>
              </select>
              <p className="field-description">仅连接旧版服务时选择 SSE。</p>
              <label>其他请求头</label>
              {headerMode === 'rows' ? (
                <>
                  {otherRows.map((row) => (
                    <div className="header-row" key={row.id}>
                      <input
                        className="header-name"
                        aria-label="请求头名称"
                        value={row.name}
                        placeholder="X-API-Key"
                        spellCheck={false}
                        autoComplete="off"
                        onChange={(event) =>
                          writeRows(
                            headerRows.map((item) =>
                              item.id === row.id ? { ...item, name: event.target.value } : item,
                            ),
                          )
                        }
                      />
                      <input
                        className="header-value"
                        aria-label="请求头值"
                        value={row.value}
                        placeholder="值"
                        spellCheck={false}
                        autoComplete="off"
                        onChange={(event) =>
                          writeRows(
                            headerRows.map((item) =>
                              item.id === row.id ? { ...item, value: event.target.value } : item,
                            ),
                          )
                        }
                      />
                      <button
                        type="button"
                        className="header-remove"
                        aria-label={`删除请求头 ${row.name || '未命名'}`}
                        onClick={() => writeRows(headerRows.filter((item) => item.id !== row.id))}
                      >
                        <X size={13} />
                      </button>
                    </div>
                  ))}
                  <div className="header-tools">
                    <button
                      type="button"
                      className="text-button"
                      onClick={() =>
                        writeRows([...headerRows, { id: crypto.randomUUID(), name: '', value: '' }])
                      }
                    >
                      <Plus size={13} />
                      添加请求头
                    </button>
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => setHeaderMode('json')}
                    >
                      以 JSON 编辑
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <textarea
                    id="connection-headers"
                    aria-label="请求头 JSON"
                    value={draft.headers}
                    onChange={(event) => field('headers', event.target.value)}
                    onBlur={() => setHeaderRows(parseHeaderRows(draft.headers))}
                    placeholder={'{"Authorization": "Bearer ..."}'}
                    spellCheck={false}
                  />
                  <div className="header-tools">
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => {
                        setHeaderRows(parseHeaderRows(draft.headers));
                        setHeaderMode('rows');
                      }}
                    >
                      用表格编辑
                    </button>
                  </div>
                </>
              )}
            </div>
          ))}
        <div className="connection-privacy">
          <ShieldCheck size={14} />
          <span>
            {draft.authMode === 'oauth'
              ? 'OAuth 令牌仅保存在后端内存，绑定当前浏览器，服务重启或会话过期后需重新授权。'
              : '认证头与环境变量保存在本机，只在连接时发送给该服务。'}
          </span>
        </div>
        {error && (
          <div className="modal-error" role="alert">
            <XCircle size={14} />
            {error}
          </div>
        )}
        <div className="modal-buttons">
          <button type="button" className="secondary-button" onClick={onClose}>
            取消
          </button>
          <button className="primary-button" type="submit">
            {draft.authMode === 'oauth' && draft.transport !== 'stdio' ? (
              <Check size={14} />
            ) : (
              <Plug size={14} />
            )}
            {draft.authMode === 'oauth' && draft.transport !== 'stdio' ? '保存配置' : '保存并连接'}{' '}
            <ArrowRight size={14} />
          </button>
        </div>
      </form>
    </Modal>
  );
}

function endpointLabel(entry: Config) {
  if (entry.transport === 'demo') return '内置示例服务';
  if (entry.transport === 'stdio') return entry.command;
  try {
    return new URL(entry.url).host;
  } catch {
    return entry.url;
  }
}

type HeaderRow = { id: string; name: string; value: string };

function parseHeaderRows(json: string): HeaderRow[] {
  try {
    const parsed = JSON.parse(json);
    if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') return [];
    return Object.entries(parsed as Record<string, unknown>).map(([name, value]) => ({
      id: crypto.randomUUID(),
      name,
      value: String(value),
    }));
  } catch {
    return [];
  }
}

function stringifyHeaderRows(rows: HeaderRow[]): string {
  const out: Record<string, string> = {};
  for (const row of rows) if (row.name.trim()) out[row.name.trim()] = row.value;
  return JSON.stringify(out);
}
