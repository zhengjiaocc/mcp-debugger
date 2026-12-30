import { useState } from 'react';
import { ArrowRight, ChevronRight, Download } from 'lucide-react';
import { Code, CopyButton, IconButton } from './components';
import { download, json } from './lib';
import type { Tool } from './types';

export function ToolDefinition({
  tool,
  notify,
  onBack,
}: {
  tool: Tool;
  notify: (text: string) => void;
  onBack: () => void;
}) {
  const [rawView, setRawView] = useState(false);
  const fields = ['description', 'inputSchema', 'outputSchema', 'annotations'];
  const other = Object.fromEntries(Object.entries(tool).filter(([key]) => !fields.includes(key)));
  const sections = [
    { key: 'description', title: 'Description', hint: '描述', value: tool.description },
    { key: 'inputSchema', title: 'Input Schema', hint: '输入结构', value: tool.inputSchema },
    { key: 'outputSchema', title: 'Output Schema', hint: '输出结构', value: tool.outputSchema },
    { key: 'annotations', title: 'Annotations', hint: '注解', value: tool.annotations },
    { key: 'other', title: 'Metadata', hint: '其他字段', value: other },
  ];
  const source = json(tool);
  return (
    <section className="tool-definition" aria-label="工具原始定义">
      <div className="definition-toolbar">
        <strong>工具定义</strong>
        <div className="definition-actions">
          <button
            type="button"
            className="definition-view-toggle"
            onClick={() => setRawView(!rawView)}
            aria-pressed={rawView}
          >
            {rawView ? '分节查看' : '完整 JSON'}
          </button>
          <CopyButton value={source} notify={notify} />
          <IconButton
            label="下载工具定义"
            onClick={() => download(tool, `${tool.name}-definition.json`)}
          >
            <Download size={14} />
          </IconButton>
        </div>
      </div>
      {rawView ? (
        <div className="definition-json">
          <Code value={source} />
        </div>
      ) : (
        <div className="definition-sections">
          {sections.map(({ key, title, hint, value }) => (
            <details className="definition-section" key={key} open={key === 'description'}>
              <summary>
                <ChevronRight size={13} />
                <strong>{title}</strong>
                <span>{hint}</span>
              </summary>
              <div className="definition-section-body">
                {value === undefined || value === '' ? (
                  <p className="definition-missing">服务未提供{hint}</p>
                ) : typeof value === 'string' ? (
                  <p className="definition-description">{value}</p>
                ) : (
                  <Code value={json(value)} />
                )}
              </div>
            </details>
          ))}
        </div>
      )}
      <div className="definition-footer">
        <button type="button" onClick={onBack}>
          返回表单 <ArrowRight size={12} />
        </button>
      </div>
    </section>
  );
}
