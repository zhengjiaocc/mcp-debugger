declare global {
  interface Window {
    __MCP_CONFIG__?: { publicMode: boolean };
  }
}
export const publicMode = window.__MCP_CONFIG__?.publicMode === true;
