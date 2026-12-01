import type { OctokitLike } from '../types.js';

type Params = Record<string, any>; // any: tests read arbitrary request params
export type RouteHandler = (params: Params) => unknown;

export interface OctokitCall {
  route: string;
  params: Params;
}

/**
 * An Octokit stand-in that answers by route ("GET /repos/{owner}/..."). A
 * handler returns the response `data` or throws; unknown routes throw 404.
 * `paginate` returns the handler's array, like Octokit's helper.
 */
export function fakeOctokit(handlers: Record<string, RouteHandler> = {}) {
  const calls: OctokitCall[] = [];
  const answer = async (route: string, params: Params = {}) => {
    calls.push({ route, params });
    const handler = handlers[route];
    if (!handler) throw Object.assign(new Error(`no fake for ${route}`), { status: 404 });
    return handler(params);
  };
  const octokit: OctokitLike = {
    async request(route, params) {
      return { data: await answer(route, params) };
    },
    async paginate(route, params) {
      return (await answer(route, params)) as unknown[];
    },
  };
  const routes = () => calls.map((c) => c.route);
  return { octokit, calls, routes };
}

export const httpError = (status: number, message = `HTTP ${status}`) => Object.assign(new Error(message), { status });
