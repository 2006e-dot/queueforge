import type { Request, Response } from 'express';
import { Types, type ProjectRecord } from '@queueforge/shared/db';

export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export function objectId(value: unknown) {
  if (typeof value !== 'string' || !/^[a-f\d]{24}$/i.test(value)) throw new HttpError(400, 'Invalid resource ID');
  return new Types.ObjectId(value);
}

export const userId = (response: Response) => response.locals.userId as Types.ObjectId;
export const project = (response: Response) => response.locals.project as ProjectRecord & { _id: Types.ObjectId };

export function bearer(request: Request) {
  return request.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
}

export function escapeSearch(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
