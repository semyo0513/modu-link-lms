// 해시 라우터: #/path/param
const routes = [];
let notFound = null;

export function route(pattern, handler) {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ re, keys, handler });
}
export function fallback(handler) { notFound = handler; }

export function current() { return (location.hash || '#/').slice(1) || '/'; }
export function go(path) {
  if (current() === path) resolve();
  else location.hash = '#' + path;
}

export function resolve() {
  const path = current();
  for (const r of routes) {
    const m = path.match(r.re);
    if (m) {
      const params = {};
      r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
      return r.handler(params, path);
    }
  }
  if (notFound) return notFound(path);
}

export function start() {
  window.addEventListener('hashchange', resolve);
  resolve();
}
