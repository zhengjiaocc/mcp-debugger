import dns from 'node:dns';
import ipaddr from 'ipaddr.js';
import { Agent, fetch } from 'undici';

export function isPublicAddress(address) {
  try {
    return ipaddr.process(address.replace(/^\[|\]$/g, '')).range() === 'unicast';
  } catch {
    return false;
  }
}

export function validatePublicUrl(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new Error('仅允许不含账号密码的 HTTP / HTTPS MCP 地址');
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (ipaddr.isValid(hostname) && !isPublicAddress(hostname))
    throw new Error('公开模式不允许访问回环、内网、链路本地或保留地址');
  if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local'))
    throw new Error('公开模式不允许访问本地服务');
  return url;
}

// Validate DNS on the socket connection itself to avoid a check-then-connect DNS race.
export function publicLookup(hostname, options, callback) {
  dns.lookup(hostname, { all: true, verbatim: true }, (error, addresses) => {
    if (error) return callback(error);
    if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address)))
      return callback(new Error('公开模式不允许连接解析到内网或保留地址的服务'));
    const requestedFamily = typeof options === 'object' ? options.family : options;
    const candidates = requestedFamily
      ? addresses.filter((a) => a.family === requestedFamily)
      : addresses;
    if (!candidates.length) return callback(new Error('服务域名没有匹配的公网 IP'));
    if (typeof options === 'object' && options.all) return callback(null, candidates);
    callback(null, candidates[0].address, candidates[0].family);
  });
}

export function createPublicFetch() {
  const dispatcher = new Agent({
    connect: { lookup: publicLookup, timeout: 10000 },
    maxResponseSize: 8 * 1024 * 1024,
  });
  return {
    fetch: async (input, init = {}) => {
      const url = validatePublicUrl(
        typeof input === 'string' || input instanceof URL ? input : input.url,
      );
      // MCP endpoints must be explicit. A redirect must never forward credentials to another host.
      const response = await fetch(url, { ...init, dispatcher, redirect: 'manual' });
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel();
        throw new Error('MCP 地址发生重定向，请直接填写最终 MCP 端点');
      }
      return response;
    },
    close: () => dispatcher.destroy(),
  };
}
