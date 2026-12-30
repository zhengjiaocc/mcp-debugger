import { randomBytes } from 'node:crypto';

export function createBrowserSessions({ secure = false, now = Date.now } = {}) {
  const owners = new Map();
  const ttl = 8 * 60 * 60 * 1000;
  const name = secure ? '__Host-mcp-debug' : 'mcp-debug-local';
  return {
    middleware(req, res, next) {
      const cookies = (req.headers.cookie || '').split(';').map((part) => part.trim());
      const id = cookies.find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1);
      let owner = owners.get(id);
      if (!owner || owner.expires <= now()) {
        if (owners.size >= 4096) {
          for (const [key, value] of owners) if (value.expires <= now()) owners.delete(key);
          if (owners.size >= 4096)
            return res.status(429).json({ error: '会话已达上限，请稍后再试' });
        }
        owner = { id: randomBytes(32).toString('base64url'), expires: now() + ttl };
        owners.set(owner.id, owner);
        res.setHeader(
          'Set-Cookie',
          `${name}=${owner.id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${ttl / 1000}${secure ? '; Secure' : ''}`,
        );
      }
      req.owner = owner;
      next();
    },
    cleanup() {
      for (const [key, value] of owners) if (value.expires <= now()) owners.delete(key);
    },
  };
}
