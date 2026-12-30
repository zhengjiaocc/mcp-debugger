import { randomBytes, createHash } from 'node:crypto';
import { auth } from '@modelcontextprotocol/sdk/client/auth.js';
import { createPublicFetch, validatePublicUrl } from './policy.mjs';

const PENDING_TTL = 10 * 60 * 1000;
const GRANT_TTL = 8 * 60 * 60 * 1000;
const random = () => randomBytes(32).toString('base64url');
const canonical = (value) => new URL(value).href.replace(/\/$/, '');

export function validateOAuthUrl(value, publicMode) {
  const url = publicMode ? validatePublicUrl(value) : new URL(value);
  if (
    url.username ||
    url.password ||
    url.hash ||
    (url.protocol !== 'https:' &&
      (url.protocol !== 'http:' ||
        publicMode ||
        !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
  )
    throw new Error('OAuth 必须使用 HTTPS（本地开发仅允许回环 HTTP）');
  return url;
}

export function createOAuthManager({ publicMode = false, now = Date.now } = {}) {
  const grants = new Map();
  const states = new Map();
  function fingerprint(config, origin) {
    return createHash('sha256')
      .update(
        JSON.stringify([
          new URL(config.url).href,
          config.transport,
          config.oauth?.clientId || '',
          config.oauth?.scope || '',
          origin,
        ]),
      )
      .digest('hex');
  }
  function destroy(grant) {
    grant.deleted = true;
    grants.delete(grant.id);
    if (grant.state) states.delete(grant.state);
    grant.tokenData = undefined;
    grant.clientData = undefined;
    grant.verifier = undefined;
    grant.authorizationUrl = undefined;
  }
  function ensure(grant) {
    if (grant.deleted || grant.expires <= now()) throw new Error('授权已失效，请重新连接');
  }
  function owned(id, owner) {
    const grant = grants.get(id);
    if (!grant || grant.owner !== owner.id || grant.expires <= now()) return undefined;
    return grant;
  }
  return {
    find(owner, config, origin) {
      const key = fingerprint(config, origin);
      return [...grants.values()].find(
        (item) => item.owner === owner.id && item.key === key && item.expires > now(),
      );
    },
    prepare(owner, config, origin) {
      config = { ...config, oauth: config.oauth ?? {} };
      if (publicMode && new URL(origin).protocol !== 'https:')
        throw new Error('请使用 HTTPS 打开调试器后再授权');
      if (!['http', 'sse'].includes(config.transport))
        throw new Error('OAuth 仅支持远程 HTTP / SSE');
      validateOAuthUrl(config.url, publicMode);
      if (
        typeof config.oauth !== 'object' ||
        !config.oauth ||
        (config.oauth.clientId !== undefined &&
          (typeof config.oauth.clientId !== 'string' || config.oauth.clientId.length > 1024)) ||
        (config.oauth.scope !== undefined &&
          (typeof config.oauth.scope !== 'string' || config.oauth.scope.length > 2048))
      )
        throw new Error('OAuth 配置无效');
      if (Object.keys(config.headers || {}).some((key) => key.toLowerCase() === 'authorization'))
        throw new Error('OAuth 模式不能同时设置 Authorization 请求头');
      const key = fingerprint(config, origin);
      let grant = [...grants.values()].find(
        (item) => item.owner === owner.id && item.key === key && item.expires > now(),
      );
      if (grant) return grant;
      if (
        grants.size >= 128 ||
        [...grants.values()].filter((item) => item.owner === owner.id).length >= 16
      )
        throw new Error('授权数量已达上限，请先清除不用的授权');
      grant = {
        id: random(),
        key,
        owner: owner.id,
        expires: Math.min(owner.expires, now() + GRANT_TTL),
        serverUrl: new URL(config.url).href,
        redirectUrl: `${origin}/oauth/callback`,
        status: 'idle',
      };
      const provider = {
        redirectUrl: grant.redirectUrl,
        ...(origin.startsWith('https:')
          ? { clientMetadataUrl: `${origin}/oauth/client-metadata.json` }
          : {}),
        clientMetadata: {
          client_name: 'MCP Debug',
          redirect_uris: [grant.redirectUrl],
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
          ...(config.oauth.scope ? { scope: config.oauth.scope } : {}),
        },
        state() {
          ensure(grant);
          if (grant.state) states.delete(grant.state);
          grant.state = random();
          grant.pendingExpires = now() + PENDING_TTL;
          states.set(grant.state, grant.id);
          return grant.state;
        },
        clientInformation() {
          ensure(grant);
          return grant.clientData;
        },
        saveClientInformation(value) {
          ensure(grant);
          grant.clientData = value;
        },
        tokens() {
          ensure(grant);
          return grant.tokenData;
        },
        saveTokens(value) {
          ensure(grant);
          grant.tokenData = value;
          grant.status = 'authorized';
          grant.authorizationUrl = undefined;
        },
        saveCodeVerifier(value) {
          ensure(grant);
          grant.verifier = value;
        },
        codeVerifier() {
          ensure(grant);
          if (!grant.verifier) throw new Error('PKCE 校验信息已失效');
          return grant.verifier;
        },
        redirectToAuthorization(value) {
          ensure(grant);
          const url = validateOAuthUrl(value, publicMode);
          // The SDK prefers challenge/metadata scopes; an explicit user selection wins.
          if (config.oauth.scope?.trim()) url.searchParams.set('scope', config.oauth.scope.trim());
          const endpoint = grant.discovery?.authorizationServerMetadata?.authorization_endpoint;
          if (
            endpoint &&
            (url.origin !== new URL(endpoint).origin || url.pathname !== new URL(endpoint).pathname)
          )
            throw new Error('授权端点不匹配');
          if (
            url.searchParams.get('state') !== grant.state ||
            url.searchParams.get('code_challenge_method') !== 'S256' ||
            url.searchParams.get('redirect_uri') !== grant.redirectUrl ||
            !url.searchParams.get('code_challenge')
          )
            throw new Error('授权请求缺少安全校验参数');
          grant.status = 'pending';
          grant.authorizationUrl = url.href;
        },
        saveDiscoveryState(value) {
          ensure(grant);
          validateOAuthUrl(value.authorizationServerUrl, publicMode);
          const metadata = value.authorizationServerMetadata;
          if (
            !metadata ||
            !metadata.issuer ||
            canonical(metadata.issuer) !== canonical(value.authorizationServerUrl)
          )
            throw new Error('授权服务 issuer 与发现地址不一致');
          for (const field of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint'])
            if (metadata[field]) validateOAuthUrl(metadata[field], publicMode);
          if (
            grant.discovery &&
            canonical(grant.discovery.authorizationServerUrl) !==
              canonical(value.authorizationServerUrl)
          )
            throw new Error('授权服务发生变化，请清除授权后重试');
          grant.discovery = value;
          if (config.oauth.clientId && !grant.clientData)
            grant.clientData = {
              client_id: config.oauth.clientId,
              issuer: value.authorizationServerUrl,
            };
        },
        discoveryState() {
          ensure(grant);
          return grant.discovery;
        },
        invalidateCredentials(scope) {
          ensure(grant);
          if (scope === 'all' || scope === 'tokens') grant.tokenData = undefined;
          if (scope === 'all' || scope === 'client') grant.clientData = undefined;
          if (scope === 'all' || scope === 'verifier') grant.verifier = undefined;
          if (scope === 'all' || scope === 'discovery') grant.discovery = undefined;
        },
      };
      grant.provider = provider;
      grants.set(grant.id, grant);
      return grant;
    },
    owned,
    pending(grant) {
      return grant.status === 'pending' && grant.pendingExpires > now() && grant.authorizationUrl
        ? {
            authRequired: true,
            authorizationId: grant.id,
            authorizationUrl: grant.authorizationUrl,
          }
        : undefined;
    },
    async callback(owner, query, origin) {
      if (typeof query.state !== 'string') throw new Error('授权回调缺少 state');
      const grant = owned(states.get(query.state), owner);
      if (
        !grant ||
        grant.state !== query.state ||
        grant.status !== 'pending' ||
        grant.pendingExpires <= now() ||
        grant.redirectUrl !== `${origin}/oauth/callback`
      )
        throw new Error('授权回调无效、已过期或不属于当前浏览器');
      // Consume before any asynchronous work; the same code/state cannot be replayed.
      states.delete(grant.state);
      grant.state = undefined;
      grant.authorizationUrl = undefined;
      grant.status = 'exchanging';
      const network = publicMode ? createPublicFetch() : undefined;
      try {
        if (query.error) throw new Error('授权被取消或服务商拒绝授权');
        if (typeof query.code !== 'string' || !query.code || query.code.length > 4096)
          throw new Error('授权回调缺少有效 code');
        if (
          (grant.discovery.authorizationServerMetadata
            .authorization_response_iss_parameter_supported &&
            !query.iss) ||
          (query.iss !== undefined &&
            (typeof query.iss !== 'string' ||
              canonical(query.iss) !== canonical(grant.discovery.authorizationServerUrl)))
        )
          throw new Error('授权回调 issuer 不匹配');
        const result = await auth(grant.provider, {
          serverUrl: grant.serverUrl,
          authorizationCode: query.code,
          fetchFn: (input, init = {}) => {
            validateOAuthUrl(
              typeof input === 'string' || input instanceof URL ? input : input.url,
              publicMode,
            );
            return (network?.fetch || fetch)(input, {
              ...init,
              redirect: 'error',
              signal: AbortSignal.timeout(20000),
            });
          },
        });
        if (result !== 'AUTHORIZED' || !grant.tokenData) throw new Error('未能完成授权');
        grant.verifier = undefined;
        return grant;
      } catch {
        grant.status = 'failed';
        grant.tokenData = undefined;
        grant.verifier = undefined;
        throw new Error('授权未完成，请返回调试器清除授权后重试，并检查客户端注册及回调地址');
      } finally {
        await network?.close();
      }
    },
    remove(id, owner) {
      const grant = owned(id, owner);
      if (grant) destroy(grant);
      return grant;
    },
    cleanup() {
      const expired = [];
      for (const grant of grants.values()) {
        if (
          grant.expires <= now() ||
          (['idle', 'pending', 'failed'].includes(grant.status) &&
            grant.pendingExpires &&
            grant.pendingExpires <= now())
        ) {
          expired.push(grant.id);
          destroy(grant);
        }
      }
      return expired;
    },
  };
}
