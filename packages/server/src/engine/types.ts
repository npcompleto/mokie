import type { TrafficSource } from '@mokie/shared';

/** Framework-agnostic incoming request. */
export type IncomingReq = {
  method: string;
  /** path + query string, as received */
  url: string;
  headers: Record<string, string | string[] | undefined>;
  /** headers exactly as received (case, order, duplicates): [name, value, ...] */
  rawHeaders?: string[];
  rawBody: Buffer;
  remoteAddress?: string;
  protocol?: 'http' | 'https';
  /** e.g. "1.1", for the raw view of the request */
  httpVersion?: string;
  /** filled by forward(): every request sent to a backend for this request, as it went over the wire */
  exchanges?: CapturedExchange[];
};

/** A request to a backend and its response, bytes as sent and received (not masked, not truncated). */
export type CapturedExchange = {
  url: string;
  /** start line + headers exactly as written by Node ("POST /x HTTP/1.1\r\nHost: …\r\n\r\n") */
  requestHead: string;
  requestBody: Buffer;
  responseHead?: string;
  responseBody?: Buffer;
  error?: string;
};

/** Parsed request exposed to conditions, templates and scripts. */
export type MokieRequest = {
  method: string;
  url: string;
  path: string;
  query: Record<string, string | string[]>;
  headers: Record<string, string>;
  cookies: Record<string, string>;
  /** parsed body: JSON value, form object, or raw text */
  body: unknown;
  rawBody: string;
  params: Record<string, string>;
  /** base URL as seen by the client, e.g. http://localhost:8080 */
  baseUrl: string;
};

export type OutgoingRes = {
  status: number;
  headers: Record<string, string | string[]>;
  body: Buffer;
  source: TrafficSource;
  mockId?: number | null;
  backendId?: number | null;
  note?: string;
  /** proxied responses: reason phrase and headers exactly as the backend sent them (sent as is to the client) */
  statusMessage?: string;
  rawHeaders?: string[];
  /** add a Date header when sending `rawHeaders` (responses built by Mokie; proxied ones keep the backend's) */
  sendDate?: boolean;
  /** decoded body for logging, when different from `body` (e.g. gzip) */
  logBody?: Buffer;
};
